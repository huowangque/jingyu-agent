export type FormattedTraceArgs = {
  label: string
  code: string
  meta: string[]
  isDiff?: boolean
  summary?: string
}

export type FormattedApprovalCommand = {
  code: string
  meta: string[]
}

export type DiffLineKind = 'add' | 'del' | 'hunk' | 'meta' | 'ctx'

export type ParsedDiffLine = {
  kind: DiffLineKind
  text: string
}

export type TraceHeaderSummary = {
  target: string
  added?: number
  removed?: number
  badge?: string
}

const COMMAND_TOOLS = new Set(['python_exec', 'shell_exec', 'ssh_exec'])
const FILE_OUTPUT_TOOLS = new Set(['fs_write', 'fs_edit', 'ssh_write_file', 'doc_save'])

function pathBaseName(raw: string): string {
  const norm = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = norm.lastIndexOf('/')
  return idx >= 0 ? norm.slice(idx + 1) : norm
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

function tryParseJson(output?: string): Record<string, unknown> | null {
  if (!output) return null
  try {
    const parsed: unknown = JSON.parse(output)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

export function buildSyntheticEditDiff(target: string, replacement: string, filePath?: string): string {
  const label = filePath ? pathBaseName(filePath) : 'file'
  const oldLines = normalizeText(target).split('\n')
  const newLines = normalizeText(replacement).split('\n')
  const header = [
    `--- a/${label}`,
    `+++ b/${label}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
  ]
  const body: string[] = []
  for (const line of oldLines) body.push(`-${line}`)
  for (const line of newLines) body.push(`+${line}`)
  return [...header, ...body].join('\n')
}

export function countDiffLines(diff: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of normalizeText(diff).split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1
  }
  return { added, removed }
}

export function parseDiffLines(text: string): ParsedDiffLine[] {
  return normalizeText(text)
    .split('\n')
    .map((line) => {
      if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('diff --git ')) {
        return { kind: 'meta' as const, text: line }
      }
      if (line.startsWith('@@')) return { kind: 'hunk' as const, text: line }
      if (line.startsWith('+')) return { kind: 'add' as const, text: line }
      if (line.startsWith('-')) return { kind: 'del' as const, text: line }
      return { kind: 'ctx' as const, text: line }
    })
}

export function isUnifiedDiffText(text: string): boolean {
  if (!text) return false
  const norm = normalizeText(text)
  return /^---\s+\S+/m.test(norm) && /^\+\+\+\s+\S+/m.test(norm) && /^@@\s+-\d+/m.test(norm)
}

export function summarizeTraceHeader(
  name: string,
  args?: Record<string, unknown>,
  output?: string,
): TraceHeaderSummary {
  const parsed = tryParseJson(output)
  if (name === 'fs_write' || name === 'fs_edit') {
    const rawPath = String(parsed?.path || args?.path || '').trim()
    const target = rawPath ? pathBaseName(rawPath) : ''
    let added = typeof parsed?.added === 'number' ? parsed.added : undefined
    let removed = typeof parsed?.removed === 'number' ? parsed.removed : undefined
    if (added === undefined || removed === undefined) {
      if (name === 'fs_edit' && typeof args?.target === 'string' && typeof args?.replacement === 'string') {
        const counts = countDiffLines(buildSyntheticEditDiff(args.target, args.replacement, rawPath))
        added = counts.added
        removed = counts.removed
      } else if (name === 'fs_write' && typeof args?.content === 'string') {
        added = normalizeText(args.content).split('\n').length
        removed = 0
      }
    }
    const badge = name === 'fs_write' ? (parsed?.created === true ? '新建' : parsed?.created === false ? '覆写' : '写入') : '修改'
    return { target, added, removed, badge }
  }
  if (name === 'ssh_write_file') {
    const host = String(args?.host_id || '').trim()
    const rawPath = String(args?.path || '').trim()
    const target = rawPath ? `${host ? host + ':' : ''}${pathBaseName(rawPath)}` : host
    const added = typeof args?.content === 'string' ? normalizeText(args.content).split('\n').length : undefined
    return { target, added, removed: 0, badge: '远程写入' }
  }
  if (name === 'fs_read') {
    const rawPath = String(parsed?.path || args?.path || '').trim()
    return { target: rawPath ? pathBaseName(rawPath) : '' }
  }
  if (name === 'doc_save') {
    const docObj = parsed?.document as Record<string, unknown> | undefined
    const title = String(docObj?.name || args?.name || '').trim()
    return { target: title, badge: '归档' }
  }
  if (COMMAND_TOOLS.has(name)) {
    const raw =
      name === 'python_exec'
        ? String(args?.code || '')
        : String(args?.command || '')
    const first = normalizeText(raw)
      .split('\n')
      .map((s) => s.trim())
      .find(Boolean) || ''
    const target = first.length > 48 ? first.slice(0, 48) + '…' : first
    const badge = typeof parsed?.exitCode === 'number' ? `exit ${parsed.exitCode}` : undefined
    return { target, badge }
  }
  return { target: '' }
}

function collectMeta(
  args: Record<string, unknown> | undefined,
  skipKeys: readonly string[],
): string[] {
  if (!args) return []
  const skip = new Set(skipKeys)
  const meta: string[] = []
  for (const [k, v] of Object.entries(args)) {
    if (skip.has(k) || v === undefined || v === null) continue
    const text = String(v).trim()
    if (!text) continue
    if (k === 'host_id') meta.push(`主机: ${text}`)
    else if (k === 'cwd') meta.push(`目录: ${text}`)
    else if (k === 'timeout') meta.push(`超时: ${text}s`)
    else if (k === 'path') meta.push(`路径: ${text}`)
    else meta.push(`${k}: ${text}`)
  }
  return meta
}

export function formatTraceArgs(
  name: string,
  args?: Record<string, unknown>,
): FormattedTraceArgs | null {
  if (!args || Object.keys(args).length === 0) return null
  if (name === 'python_exec' && typeof args.code === 'string') {
    return {
      label: 'Python 指令',
      code: normalizeText(args.code),
      meta: collectMeta(args, ['code']),
    }
  }
  if ((name === 'shell_exec' || name === 'ssh_exec') && typeof args.command === 'string') {
    return {
      label: name === 'ssh_exec' ? 'SSH 指令' : 'Shell 指令',
      code: normalizeText(args.command),
      meta: collectMeta(args, ['command']),
    }
  }
  if (name === 'fs_write' && typeof args.content === 'string') {
    const code = normalizeText(args.content)
    const lines = code ? code.split('\n').length : 0
    const path = typeof args.path === 'string' ? args.path.trim() : ''
    return {
      label: '写入文件',
      code,
      meta: [path, `${lines} 行`].filter(Boolean),
    }
  }
  if (name === 'fs_edit' && typeof args.target === 'string' && typeof args.replacement === 'string') {
    const path = typeof args.path === 'string' ? args.path.trim() : ''
    return {
      label: '代码改动',
      code: buildSyntheticEditDiff(args.target, args.replacement, path),
      meta: path ? [path] : [],
      isDiff: true,
    }
  }
  if (name === 'ssh_write_file' && typeof args.content === 'string') {
    return {
      label: '写入远程文件',
      code: normalizeText(args.content),
      meta: collectMeta(args, ['content']),
    }
  }
  if (name === 'doc_save' && typeof args.text === 'string') {
    const title = typeof args.name === 'string' ? args.name.trim() : ''
    return {
      label: '归档文档',
      code: normalizeText(args.text),
      meta: [title ? `标题: ${title}` : '', args.shared ? '跨项目共享' : '当前项目'].filter(Boolean),
    }
  }
  return {
    label: '参数',
    code: JSON.stringify(args, null, 2),
    meta: [],
  }
}

export function formatTraceOutput(name: string, output?: string): string {
  if (!output) return ''
  if (FILE_OUTPUT_TOOLS.has(name)) {
    const obj = tryParseJson(output)
    if (obj && obj.ok) {
      if (name === 'doc_save') {
        const doc = obj.document as Record<string, unknown> | undefined
        const docName = String(doc?.name || '').trim()
        return docName ? `[已归档 · ${docName}]` : '[已归档]'
      }
      if (name === 'fs_write' || name === 'fs_edit') {
        const parts: string[] = []
        if (name === 'fs_write') {
          parts.push(obj.created === true ? '新建' : obj.created === false ? '覆写' : '写入')
        } else if (typeof obj.replacements === 'number') {
          parts.push(`替换 ${obj.replacements} 处`)
        }
        if (typeof obj.added === 'number' || typeof obj.removed === 'number') {
          parts.push(`+${Number(obj.added || 0)} -${Number(obj.removed || 0)}`)
        }
        if (typeof obj.path === 'string' && obj.path.trim()) parts.push(obj.path.trim())
        const header = `[${parts.join(' · ')}]`
        const diff = typeof obj.diff === 'string' ? normalizeText(obj.diff).trimEnd() : ''
        return diff ? `${header}\n${diff}` : header
      }
    }
    return output
  }
  if (!COMMAND_TOOLS.has(name)) return output
  const obj = tryParseJson(output)
  if (!obj) return output
  const hasExecKey =
    'stdout' in obj || 'stderr' in obj || 'exitCode' in obj || 'timedOut' in obj
  if (!hasExecKey) return output

  const headerParts: string[] = []
  if (typeof obj.exitCode === 'number') headerParts.push(`exitCode: ${obj.exitCode}`)
  if (obj.timedOut) headerParts.push('timedOut')
  if (typeof obj.cwd === 'string' && obj.cwd.trim()) headerParts.push(`cwd: ${obj.cwd.trim()}`)

  const stdout = typeof obj.stdout === 'string' ? normalizeText(obj.stdout) : ''
  const stderr = typeof obj.stderr === 'string' ? normalizeText(obj.stderr) : ''

  const sections: string[] = []
  if (headerParts.length > 0) sections.push(`[${headerParts.join(' · ')}]`)
  if (stdout.trimEnd()) sections.push(stdout.trimEnd())
  if (stderr.trim()) sections.push(`[stderr]\n${stderr.trimEnd()}`)
  return sections.length > 0 ? sections.join('\n') : '(无输出)'
}

export function formatApprovalCommand(apr: {
  tool: string
  summary: string
  args?: Record<string, unknown>
}): FormattedApprovalCommand | null {
  if (apr.tool === 'python_exec') {
    const raw = typeof apr.args?.code === 'string' && apr.args.code.trim() ? apr.args.code : apr.summary
    return { code: normalizeText(raw), meta: collectMeta(apr.args, ['code']) }
  }
  if (apr.tool === 'shell_exec') {
    const raw =
      typeof apr.args?.command === 'string' && apr.args.command.trim() ? apr.args.command : apr.summary
    return { code: normalizeText(raw), meta: collectMeta(apr.args, ['command']) }
  }
  if (apr.tool === 'ssh_exec') {
    const fallback = typeof apr.args?.command === 'string' ? apr.args.command : ''
    const raw = apr.summary || fallback
    return { code: normalizeText(raw), meta: collectMeta(apr.args, ['command', 'host_id']) }
  }
  return null
}
