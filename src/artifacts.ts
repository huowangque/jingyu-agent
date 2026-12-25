import type { AgentTrace, Message, Row, Stored } from './types'
import {
  buildSyntheticEditDiff,
  countDiffLines,
  formatTraceOutput,
} from './traceFormat'

export type FileEditRecord = {
  id: string
  traceId: string
  tool: 'fs_write' | 'fs_edit' | 'ssh_write_file'
  action: 'created' | 'overwritten' | 'edited' | 'remote_write'
  diff: string
  content?: string
  added: number
  removed: number
  replacements?: number
  status: AgentTrace['status']
  messageId: string
  at: number
}

export type FileArtifact = {
  id: string
  path: string
  name: string
  dir: string
  ext: string
  remoteHost?: string
  action: 'created' | 'overwritten' | 'edited' | 'remote_write'
  addedLines: number
  removedLines: number
  editCount: number
  latestContent?: string
  edits: FileEditRecord[]
  status: AgentTrace['status']
  lastMessageId: string
  lastAt: number
}

export type CommandArtifact = {
  id: string
  tool: 'python_exec' | 'shell_exec' | 'ssh_exec'
  code: string
  preview: string
  meta: string[]
  output: string
  exitCode?: number
  status: AgentTrace['status']
  durationMs?: number
  messageId: string
  at: number
}

export type DocArtifact = {
  id: string
  docId?: string
  name: string
  text: string
  source: 'doc_save' | 'job_report'
  shared?: boolean
  messageId: string
  at: number
}

export type SnippetArtifact = {
  id: string
  language: string
  title: string
  code: string
  lines: number
  messageId: string
  at: number
}

export type ArtifactCounts = {
  total: number
  files: number
  commands: number
  docs: number
  snippets: number
  addedLines: number
  removedLines: number
}

export type ConversationArtifacts = {
  files: FileArtifact[]
  commands: CommandArtifact[]
  docs: DocArtifact[]
  snippets: SnippetArtifact[]
  counts: ArtifactCounts
}

export type PreviewKind =
  | 'html'
  | 'svg'
  | 'image'
  | 'pdf'
  | 'video'
  | 'audio'
  | 'markdown'
  | 'csv'
  | 'json'
  | 'docx'
  | 'text'

const PREVIEW_EXT_MAP: Record<string, PreviewKind> = {
  '.html': 'html',
  '.htm': 'html',
  '.svg': 'svg',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.ico': 'image',
  '.pdf': 'pdf',
  '.mp4': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.m4a': 'audio',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.csv': 'csv',
  '.tsv': 'csv',
  '.json': 'json',
  '.docx': 'docx',
}

const PREVIEW_PRIORITY: Record<PreviewKind, number> = {
  html: 0,
  svg: 1,
  image: 2,
  pdf: 3,
  video: 4,
  audio: 5,
  docx: 6,
  markdown: 7,
  csv: 8,
  json: 9,
  text: 10,
}

const RICH_MENTION_EXTS =
  'html|htm|svg|png|jpe?g|gif|webp|pdf|docx|mp4|webm|mp3|wav|csv|tsv|md|markdown'
const BACKTICK_PATH_RE = new RegExp(
  '`((?:[A-Za-z]:[\\\\/]|\\/)[^`\\r\\n]+?\\.(?:' + RICH_MENTION_EXTS + '))`',
  'gi',
)

export function classifyPreviewKind(extOrPath: string): PreviewKind {
  const clean = extOrPath.trim().toLowerCase()
  const dot = clean.lastIndexOf('.')
  const ext = clean.startsWith('.') && dot === 0 ? clean : dot >= 0 ? clean.slice(dot) : ''
  return PREVIEW_EXT_MAP[ext] ?? 'text'
}

export function isRichPreviewKind(kind: PreviewKind): boolean {
  return kind !== 'text'
}

export function prefersPreviewByDefault(kind: PreviewKind): boolean {
  return (
    kind === 'html' ||
    kind === 'svg' ||
    kind === 'image' ||
    kind === 'pdf' ||
    kind === 'video' ||
    kind === 'audio' ||
    kind === 'markdown' ||
    kind === 'docx'
  )
}

export function sortDeliverableFiles(files: readonly FileArtifact[]): FileArtifact[] {
  return [...files].sort((a, b) => {
    const pa = PREVIEW_PRIORITY[classifyPreviewKind(a.ext || a.name)]
    const pb = PREVIEW_PRIORITY[classifyPreviewKind(b.ext || b.name)]
    if (pa !== pb) return pa - pb
    return b.lastAt - a.lastAt
  })
}

export function parseDelimitedTable(
  text: string,
  delimiter: ',' | '\t',
  maxRows = 500,
): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  const src = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      if (row.some((c) => c.length > 0)) rows.push(row)
      row = []
      cell = ''
      if (rows.length >= maxRows) return rows
    } else {
      cell += ch
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    if (row.some((c) => c.length > 0)) rows.push(row)
  }
  return rows
}

const FILE_TOOLS = new Set(['fs_write', 'fs_edit', 'ssh_write_file'])
const CMD_TOOLS = new Set(['python_exec', 'shell_exec', 'ssh_exec'])
const FENCE_RE = /^```([^\n`]*)\n([\s\S]*?)^```[ \t]*$/gm

function normalizePath(raw: string): string {
  return raw.replace(/\\/g, '/').trim()
}

function splitPath(raw: string): { name: string; dir: string; ext: string } {
  const norm = normalizePath(raw).replace(/\/+$/, '')
  const idx = norm.lastIndexOf('/')
  const name = idx >= 0 ? norm.slice(idx + 1) : norm
  const dir = idx > 0 ? norm.slice(0, idx) : idx === 0 ? '/' : ''
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : ''
  return { name: name || norm || '未命名文件', dir, ext }
}

function parseJsonObject(raw?: string): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const val: unknown = JSON.parse(raw)
    if (!val || typeof val !== 'object' || Array.isArray(val)) return null
    return val as Record<string, unknown>
  } catch {
    return null
  }
}

function canonicalFileKey(path: string, remoteHost?: string): string {
  const norm = normalizePath(path)
  if (remoteHost) return `ssh:${remoteHost}::${norm}`
  return /^[a-zA-Z]:\//.test(norm) ? norm.toLowerCase() : norm
}

function toAddedDiff(content: string, name: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const header = [`--- /dev/null`, `+++ b/${name}`, `@@ -0,0 +1,${lines.length} @@`]
  return [...header, ...lines.map((l) => `+${l}`)].join('\n')
}

function collectCommandMeta(args?: Record<string, unknown>): string[] {
  if (!args) return []
  const meta: string[] = []
  for (const [k, v] of Object.entries(args)) {
    if (k === 'code' || k === 'command' || v === undefined || v === null) continue
    const text = String(v).trim()
    if (!text) continue
    if (k === 'host_id') meta.push(`主机: ${text}`)
    else if (k === 'cwd') meta.push(`目录: ${text}`)
    else if (k === 'timeout') meta.push(`超时: ${text}s`)
    else meta.push(`${k}: ${text}`)
  }
  return meta
}

function extractSnippetTitle(lang: string, code: string, index: number): string {
  const first =
    code
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) || ''
  const label = lang ? lang.toUpperCase() : 'CODE'
  if (!first) return `${label} 片段 #${index}`
  const short = first.length > 36 ? first.slice(0, 36) + '…' : first
  return `${label} · ${short}`
}

export function extractConversationArtifacts(
  messages: readonly Message[],
  documents?: readonly Row<'document'>[],
): ConversationArtifacts {
  const seenMessages = new Set<string>()
  const fileMap = new Map<string, FileArtifact>()
  const commands: CommandArtifact[] = []
  const docs: DocArtifact[] = []
  const docSeen = new Set<string>()
  const snippets: SnippetArtifact[] = []
  const docIndex = new Map<string, Row<'document'>>()

  for (const d of documents ?? []) {
    if (d.data?.active !== false) docIndex.set(d.id, d)
  }

  let snippetCounter = 0

  for (const m of messages) {
    if (!m || !m.id || seenMessages.has(m.id)) continue
    seenMessages.add(m.id)
    const msgAt = typeof m.at === 'number' ? m.at : 0

    for (const tr of m.traces ?? []) {
      const args = tr.args
      const parsedOut = parseJsonObject(tr.output)

      if (FILE_TOOLS.has(tr.name)) {
        const rawPath = String(parsedOut?.path || args?.path || '').trim()
        if (!rawPath) continue
        const remoteHost =
          tr.name === 'ssh_write_file' ? String(args?.host_id || '').trim() || 'ssh' : undefined
        const key = canonicalFileKey(rawPath, remoteHost)
        const parts = splitPath(rawPath)
        const content =
          (tr.name === 'fs_write' || tr.name === 'ssh_write_file') &&
          typeof args?.content === 'string'
            ? args.content.replace(/\r\n/g, '\n')
            : undefined

        let action: FileEditRecord['action'] = 'edited'
        if (tr.name === 'ssh_write_file') action = 'remote_write'
        else if (tr.name === 'fs_write') {
          action = parsedOut?.created === true ? 'created' : parsedOut?.created === false ? 'overwritten' : 'overwritten'
        }

        let diff = typeof parsedOut?.diff === 'string' ? parsedOut.diff.replace(/\r\n/g, '\n') : ''
        if (!diff) {
          if (
            tr.name === 'fs_edit' &&
            typeof args?.target === 'string' &&
            typeof args?.replacement === 'string'
          ) {
            diff = buildSyntheticEditDiff(args.target, args.replacement, rawPath)
          } else if (content !== undefined) {
            diff = toAddedDiff(content, parts.name)
          }
        }

        const counts = diff ? countDiffLines(diff) : { added: 0, removed: 0 }
        const added = typeof parsedOut?.added === 'number' ? parsedOut.added : counts.added
        const removed = typeof parsedOut?.removed === 'number' ? parsedOut.removed : counts.removed
        const replacements =
          typeof parsedOut?.replacements === 'number' ? parsedOut.replacements : undefined

        const edit: FileEditRecord = {
          id: `${tr.id}`,
          traceId: tr.id,
          tool: tr.name as FileEditRecord['tool'],
          action,
          diff,
          content,
          added,
          removed,
          replacements,
          status: tr.status,
          messageId: m.id,
          at: msgAt,
        }

        const existing = fileMap.get(key)
        if (!existing) {
          fileMap.set(key, {
            id: `file:${key}`,
            path: rawPath,
            name: parts.name,
            dir: parts.dir,
            ext: parts.ext,
            remoteHost,
            action,
            addedLines: added,
            removedLines: removed,
            editCount: 1,
            latestContent: content,
            edits: [edit],
            status: tr.status,
            lastMessageId: m.id,
            lastAt: msgAt,
          })
        } else {
          existing.path = rawPath
          existing.edits.push(edit)
          existing.editCount += 1
          existing.addedLines += added
          existing.removedLines += removed
          if (content !== undefined) existing.latestContent = content
          if (existing.action !== 'created' && action === 'created') existing.action = 'created'
          existing.status = tr.status
          existing.lastMessageId = m.id
          existing.lastAt = msgAt
        }
        continue
      }

      if (CMD_TOOLS.has(tr.name)) {
        const rawCode =
          tr.name === 'python_exec'
            ? typeof args?.code === 'string'
              ? args.code
              : ''
            : typeof args?.command === 'string'
              ? args.command
              : ''
        const code = rawCode.replace(/\r\n/g, '\n')
        const firstLine =
          code
            .split('\n')
            .map((l) => l.trim())
            .find(Boolean) || tr.name
        const preview = firstLine.length > 56 ? firstLine.slice(0, 56) + '…' : firstLine
        commands.push({
          id: `cmd:${tr.id}`,
          tool: tr.name as CommandArtifact['tool'],
          code,
          preview,
          meta: collectCommandMeta(args),
          output: formatTraceOutput(tr.name, tr.output),
          exitCode: typeof parsedOut?.exitCode === 'number' ? parsedOut.exitCode : undefined,
          status: tr.status,
          durationMs: tr.durationMs,
          messageId: m.id,
          at: msgAt,
        })
        continue
      }

      if (tr.name === 'doc_save') {
        const docObj = parsedOut?.document as Record<string, unknown> | undefined
        const docId = typeof docObj?.id === 'string' ? docObj.id : ''
        const dedupKey = docId ? `doc:${docId}` : `trace:${tr.id}`
        if (docSeen.has(dedupKey)) continue
        const stored = docId ? docIndex.get(docId) : undefined
        const name = String(stored?.data.name || docObj?.name || args?.name || '未命名文档')
        const text = String(stored?.data.text || args?.text || '')
        if (!name && !text) continue
        docSeen.add(dedupKey)
        docs.push({
          id: `doc:${docId || tr.id}`,
          docId: docId || undefined,
          name,
          text,
          source: 'doc_save',
          shared: Boolean(args?.shared),
          messageId: m.id,
          at: msgAt,
        })
      }
    }

    if (m.job?.document) {
      const docId = m.job.document
      const dedupKey = `doc:${docId}`
      if (!docSeen.has(dedupKey)) {
        const stored = docIndex.get(docId)
        if (stored) {
          docSeen.add(dedupKey)
          docs.push({
            id: dedupKey,
            docId,
            name: stored.data.name,
            text: stored.data.text,
            source: 'job_report',
            messageId: m.id,
            at: msgAt,
          })
        }
      }
    }

    if (m.role === 'assistant' && m.text) {
      const normalized = m.text.replace(/\r\n/g, '\n')
      FENCE_RE.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = FENCE_RE.exec(normalized)) !== null) {
        const language = (match[1] || '').trim().split(/\s+/)[0] || 'text'
        const code = match[2].replace(/\n$/, '')
        const nonEmptyLines = code.split('\n').filter((l) => l.trim().length > 0).length
        if (nonEmptyLines < 3) continue
        snippetCounter += 1
        snippets.push({
          id: `snip:${m.id}:${snippetCounter}`,
          language,
          title: extractSnippetTitle(language, code, snippetCounter),
          code,
          lines: code.split('\n').length,
          messageId: m.id,
          at: msgAt,
        })
      }

      // Detect backtick-wrapped local rich deliverable paths produced via shell/python scripts.
      BACKTICK_PATH_RE.lastIndex = 0
      let pathMatch: RegExpExecArray | null
      while ((pathMatch = BACKTICK_PATH_RE.exec(normalized)) !== null) {
        const rawPath = pathMatch[1].trim()
        const key = canonicalFileKey(rawPath)
        if (fileMap.has(key)) continue
        const parts = splitPath(rawPath)
        fileMap.set(key, {
          id: `file:${key}`,
          path: rawPath,
          name: parts.name,
          dir: parts.dir,
          ext: parts.ext,
          action: 'created',
          addedLines: 0,
          removedLines: 0,
          editCount: 0,
          edits: [],
          status: 'done',
          lastMessageId: m.id,
          lastAt: msgAt,
        })
      }
    }
  }

  const files = Array.from(fileMap.values())
  const addedLines = files.reduce((sum, f) => sum + f.addedLines, 0)
  const removedLines = files.reduce((sum, f) => sum + f.removedLines, 0)
  return {
    files,
    commands,
    docs,
    snippets,
    counts: {
      total: files.length + commands.length + docs.length + snippets.length,
      files: files.length,
      commands: commands.length,
      docs: docs.length,
      snippets: snippets.length,
      addedLines,
      removedLines,
    },
  }
}

export function extractGroupArtifacts(
  rounds: readonly Row<'round'>[],
  allRows: readonly Stored[],
  documents?: readonly Row<'document'>[],
): ConversationArtifacts {
  const threadIds = new Set<string>()
  const pseudoMessages: Message[] = []

  for (const r of rounds) {
    for (const task of r.data.tasks ?? []) {
      if (task.threadId) threadIds.add(task.threadId)
    }
    for (let i = 0; i < r.data.posts.length; i += 1) {
      const p = r.data.posts[i]
      if (!p.text) continue
      pseudoMessages.push({
        id: `round:${r.id}:post:${i}`,
        role: 'assistant',
        text: p.text,
        at: p.at || r.data.started,
      })
    }
  }

  const turnMessages: Message[] = []
  if (threadIds.size > 0) {
    const matchedTurns = allRows
      .filter((row): row is Row<'turn'> => row.kind === 'turn' && row.data !== null)
      .filter((row) => threadIds.has(row.data.threadId ?? ''))
      .sort((a, b) => (a.at || 0) - (b.at || 0))
    for (const t of matchedTurns) {
      for (const m of t.data.messages) turnMessages.push(m)
    }
  }

  return extractConversationArtifacts([...turnMessages, ...pseudoMessages], documents)
}
