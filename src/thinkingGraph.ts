import type { AgentTrace, Message } from './types'
import { buildReactTimeline } from './thinkingTimeline'
import {
  formatTraceArgs,
  formatTraceOutput,
  isUnifiedDiffText,
  summarizeTraceHeader,
} from './traceFormat'

export type ThinkingViewPref = 'auto' | 'flow' | 'mindmap' | 'text'
export type ThinkingViewMode = 'flow' | 'mindmap' | 'text'

export const THINKING_VIEW_KEY = 'oc:thinking-view'

const VALID_VIEWS = new Set<string>(['auto', 'flow', 'mindmap', 'text'])
const viewListeners = new Set<(pref: ThinkingViewPref) => void>()

export function loadThinkingView(): ThinkingViewPref {
  try {
    const raw = localStorage.getItem(THINKING_VIEW_KEY) || 'auto'
    return VALID_VIEWS.has(raw) ? (raw as ThinkingViewPref) : 'auto'
  } catch {
    return 'auto'
  }
}

export function saveThinkingView(pref: ThinkingViewPref): ThinkingViewPref {
  const safe: ThinkingViewPref = VALID_VIEWS.has(pref) ? pref : 'auto'
  try {
    localStorage.setItem(THINKING_VIEW_KEY, safe)
  } catch {}
  for (const fn of viewListeners) fn(safe)
  return safe
}

export function subscribeThinkingView(fn: (pref: ThinkingViewPref) => void): () => void {
  viewListeners.add(fn)
  return () => {
    viewListeners.delete(fn)
  }
}

export function resolveThinkingView(pref: ThinkingViewPref, hasTools: boolean): ThinkingViewMode {
  if (pref !== 'auto') return pref
  return hasTools ? 'flow' : 'mindmap'
}

export type ThoughtPoint = {
  id: string
  title: string
  summary: string
  detail: string
  phase?: string
}

export type ProcessNodeKind = 'goal' | 'thought' | 'subthought' | 'tool' | 'result'
export type ProcessNodeStatus = 'idle' | 'active' | 'waiting' | 'done' | 'error' | 'denied'

export type ProcessNode = {
  id: string
  kind: ProcessNodeKind
  title: string
  subtitle?: string
  summary?: string
  detail: string
  detailIsDiff?: boolean
  step?: number
  status: ProcessNodeStatus
  badge?: string
  added?: number
  removed?: number
  durationMs?: number
  toolName?: string
  artifactId?: string
  branchId?: string
  branchIndex?: number
  collapsible?: boolean
  collapsed?: boolean
  hiddenCount?: number
  x: number
  y: number
  w: number
  h: number
}

export type ProcessEdge = {
  id: string
  from: string
  to: string
  path: string
  active?: boolean
  status?: ProcessNodeStatus
  kind: 'flow' | 'mind'
  branchIndex?: number
}

export type ProcessLayout = {
  mode: 'flow' | 'mindmap'
  nodes: ProcessNode[]
  edges: ProcessEdge[]
  width: number
  height: number
  stats: {
    steps: number
    tools: number
    branches: number
    totalDurationMs: number
    isSummarized?: boolean
    rawRoundCount?: number
  }
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const mins = Math.floor(ms / 60_000)
  const secs = Math.round((ms % 60_000) / 1000)
  return secs === 60 ? `${mins + 1}m 0s` : `${mins}m ${secs}s`
}

const ARTIFACT_TOOLS = new Set([
  'fs_write',
  'fs_edit',
  'ssh_write_file',
  'python_exec',
  'shell_exec',
  'ssh_exec',
  'doc_save',
])

export function resolveTraceArtifactId(t: AgentTrace): string {
  if (!ARTIFACT_TOOLS.has(t.name)) return ''
  if (t.name === 'fs_write' || t.name === 'fs_edit' || t.name === 'ssh_write_file') {
    let rawPath = ''
    if (t.output) {
      try {
        const parsed = JSON.parse(t.output) as Record<string, unknown>
        if (typeof parsed.path === 'string') rawPath = parsed.path.trim()
      } catch {}
    }
    if (!rawPath && typeof t.args?.path === 'string') rawPath = t.args.path.trim()
    if (!rawPath) return ''
    const norm = rawPath.replace(/\\/g, '/')
    if (t.name === 'ssh_write_file') {
      const host = String(t.args?.host_id || '').trim() || 'ssh'
      return `file:ssh:${host}::${norm}`
    }
    return `file:${/^[a-zA-Z]:\//.test(norm) ? norm.toLowerCase() : norm}`
  }
  if (t.name === 'python_exec' || t.name === 'shell_exec' || t.name === 'ssh_exec') {
    return `cmd:${t.id}`
  }
  if (t.name === 'doc_save') {
    try {
      const parsed = t.output ? (JSON.parse(t.output) as Record<string, unknown>) : null
      const doc = parsed?.document as Record<string, unknown> | undefined
      if (typeof doc?.id === 'string' && doc.id) return `doc:${doc.id}`
    } catch {}
    return `doc:${t.id}`
  }
  return ''
}

function clipText(raw: string, max: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return clean.slice(0, max - 1).trimEnd() + '…'
}

const FILLER_PREFIX_RE = /^(?:好的[，,。:\s]*|首先[，,:\s]*|接下来[，,:\s]*|然后[，,:\s]*|现在[，,:\s]*|另外[，,:\s]*|此外[，,:\s]*|下面[，,:\s]*|接着[，,:\s]*|我们需要|我们先|让我先|我需要|可以|先)/u
const MARKDOWN_LIST_RE = /^(?:#{1,6}\s+|[-*•]\s+|\d+[.、)）]\s*|[（(]\d+[)）]\s*|(?:step|步骤)\s*\d+[:：.\s-]*)/i

function cleanTitle(raw: string): string {
  let s = raw
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(MARKDOWN_LIST_RE, '')
    .trim()
  s = s.replace(FILLER_PREFIX_RE, '').trim()
  const colonIdx = s.search(/[：:]/)
  if (colonIdx > 1 && colonIdx <= 20) s = s.slice(0, colonIdx).trim()
  const punctIdx = s.search(/[，,。；;！？?!]/)
  if (punctIdx > 3 && punctIdx <= 24) s = s.slice(0, punctIdx).trim()
  return clipText(s || raw.trim(), 24)
}

function cleanSummary(raw: string): string {
  const s = raw
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(MARKDOWN_LIST_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  return clipText(s, 74)
}

export function extractThoughtPoints(text: string, maxPoints = 6): ThoughtPoint[] {
  const normalized = (text || '').replace(/\r\n/g, '\n').trim()
  if (!normalized) return []

  const lines = normalized.split('\n')
  const blocks: string[] = []
  let current: string[] = []

  const flush = () => {
    const joined = current.join('\n').trim()
    if (joined) blocks.push(joined)
    current = []
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      flush()
      continue
    }
    const isHeading = /^#{1,6}\s+/.test(line) || /^\*\*[^*]{2,28}\*\*[：:]?/.test(line)
    const isBullet = /^(?:[-*•]\s+|\d+[.、)）]\s*|[（(]\d+[)）]\s*|(?:step|步骤)\s*\d+[:：.\s-]+)/i.test(line)
    if ((isHeading || isBullet) && current.length > 0) {
      flush()
    }
    current.push(rawLine)
  }
  flush()

  // Split a single dense paragraph by Chinese or English sentence boundaries.
  let segments = blocks
  if (segments.length === 1 && segments[0].length > 56) {
    const parts = segments[0]
      .split(/(?<=[。；;！？!?])\s*|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6)
    if (parts.length >= 2) segments = parts
  }

  // Merge tiny trailing fragments into the preceding segment.
  const merged: string[] = []
  for (const seg of segments) {
    const cleanLen = seg.replace(/\s+/g, '').length
    if (merged.length > 0 && cleanLen < 8) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}\n${seg}`
    } else {
      merged.push(seg)
    }
  }

  // Collapse overflow segments evenly into maxPoints to keep visual cards readable.
  const capped: string[] = []
  if (merged.length <= maxPoints) {
    capped.push(...merged)
  } else {
    const groupSize = Math.ceil(merged.length / maxPoints)
    for (let i = 0; i < merged.length; i += groupSize) {
      capped.push(merged.slice(i, i + groupSize).join('\n'))
    }
  }

  return capped.map((detail, idx) => {
    const firstLine = detail.split('\n').map((l) => l.trim()).find(Boolean) || detail
    return {
      id: `pt_${idx + 1}`,
      title: cleanTitle(firstLine),
      summary: cleanSummary(detail),
      detail,
    }
  })
}

export function inferStepPhase(
  step: number,
  totalSteps: number,
  traces: readonly AgentTrace[],
  thinking?: string,
): string {
  const names = traces.map((t) => t.name)
  if (names.some((n) => n === 'fs_write' || n === 'fs_edit' || n === 'ssh_write_file')) return '代码实现'
  if (names.some((n) => n === 'python_exec' || n === 'shell_exec' || n === 'ssh_exec')) return '运行验证'
  if (names.some((n) => n.startsWith('desktop'))) return '桌面操控'
  if (names.some((n) => n === 'doc_save')) return '文档归档'
  if (
    names.some(
      (n) =>
        n === 'fs_read' ||
        n === 'fs_search' ||
        n === 'fs_list' ||
        n.startsWith('codegraph') ||
        n.includes('search') ||
        n.includes('rag'),
    )
  ) {
    return '检索分析'
  }
  if (thinking && /验证|测试|校验|核对|收敛|误差/.test(thinking)) return '分析校验'
  if (step === 1) return '问题拆解'
  if (step === totalSteps && totalSteps > 1) return '综合推导'
  return '推理规划'
}

function cubicPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(28, Math.abs(x2 - x1) * 0.5)
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
}

function mapTraceStatus(status: AgentTrace['status']): ProcessNodeStatus {
  if (status === 'running') return 'active'
  if (status === 'waiting') return 'waiting'
  if (status === 'error') return 'error'
  if (status === 'denied') return 'denied'
  return 'done'
}

function buildToolNodeDetail(t: AgentTrace): { detail: string; isDiff: boolean } {
  const args = formatTraceArgs(t.name, t.args)
  const out = formatTraceOutput(t.name, t.output)
  if (out && isUnifiedDiffText(out)) {
    return { detail: out, isDiff: true }
  }
  if (args?.isDiff) {
    return { detail: out ? `${args.code}\n\n${out}` : args.code, isDiff: true }
  }
  const parts: string[] = []
  if (args) {
    const meta = args.meta.length > 0 ? ` (${args.meta.join(' · ')})` : ''
    parts.push(`[${args.label}${meta}]\n${args.code}`)
  }
  if (out) parts.push(`[输出]\n${out}`)
  return { detail: parts.join('\n\n') || '(无详情)', isDiff: false }
}

function summarizeGoal(promptText?: string): { title: string; summary: string; detail: string } {
  const clean = (promptText || '').trim()
  if (!clean) {
    return {
      title: '当前任务目标',
      summary: '根据用户请求进行规划与推理',
      detail: '未提供原始用户消息摘要。',
    }
  }
  return {
    title: '任务目标',
    summary: clipText(clean, 58),
    detail: clean,
  }
}

function summarizeResult(
  m: Pick<Message, 'text' | 'error' | 'stopped'>,
  loading?: boolean,
  artifactCount = 0,
): { title: string; summary: string; detail: string; status: ProcessNodeStatus; badge?: string } {
  if (m.error) {
    return {
      title: '执行异常',
      summary: clipText(m.error, 60),
      detail: m.error,
      status: 'error',
      badge: '错误',
    }
  }
  if (m.stopped) {
    return {
      title: '已停止生成',
      summary: m.text ? clipText(m.text, 56) : '任务在完成前被手动停止',
      detail: m.text || '任务已停止生成。',
      status: 'denied',
      badge: '已停止',
    }
  }
  if (loading && !m.text) {
    return {
      title: '最终答复',
      summary: '正在整理结果并生成回复…',
      detail: '等待当前轮次思考与工具调用完成。',
      status: 'active',
      badge: '生成中',
    }
  }
  const plain = (m.text || '').replace(/```[\s\S]*?```/g, '[代码块]').trim()
  return {
    title: '产出与结论',
    summary: plain ? clipText(plain, 62) : '已完成执行',
    detail: m.text || '已完成当前步骤。',
    status: loading ? 'active' : 'done',
    badge: artifactCount > 0 ? `${artifactCount} 项产出` : undefined,
  }
}

type TimelineRound = ReturnType<typeof buildReactTimeline>[number]

type PhaseSpec = {
  id: string
  intent: string
  title: string
  stepRange: string
  badge: string
  subtitle: string
  summary: string
  detail: string
  groups: TimelineRound[]
  traces: AgentTrace[]
  errorCount: number
  durationMs: number
  status: ProcessNodeStatus
}

function classifyRoundIntent(group: TimelineRound): string {
  const counts = new Map<string, number>()
  const bump = (label: string, n = 1) => counts.set(label, (counts.get(label) ?? 0) + n)
  for (const t of group.traces) {
    if (t.name === 'fs_list' || t.name === 'fs_search' || t.name === 'fs_read' || t.name.startsWith('codegraph_')) {
      bump('探索与读取', 2)
    } else if (t.name === 'fs_write') {
      bump('生成与编写', 2)
    } else if (t.name === 'fs_edit' || t.name === 'ssh_write_file') {
      bump('修改与迭代', 2)
    } else if (t.name.startsWith('browser_')) {
      bump('验证与测试', 3)
    } else if (t.name === 'doc_save') {
      bump('整理与输出', 3)
    } else if (t.name === 'shell_exec' || t.name === 'python_exec' || t.name === 'ssh_exec') {
      const cmd = String(t.args?.command || t.args?.code || '').toLowerCase()
      if (/verify|test|pytest|playwright|check|audit|fps|assert/.test(cmd)) bump('验证与测试', 2)
      else bump('执行与调试', 2)
    }
  }
  if (!counts.size) {
    const txt = (group.thinking || '').toLowerCase()
    if (/验证|测试|检查|核对|screenshot|playwright/.test(txt)) return '验证与测试'
    if (/读取|查看|定位|搜索|目录/.test(txt)) return '探索与读取'
    if (/创建|编写|写入|生成/.test(txt)) return '生成与编写'
    if (/修复|调整|修改|优化|打磨/.test(txt)) return '修改与迭代'
    if (/总结|整理|汇报|完成/.test(txt)) return '整理与输出'
    return '分析与规划'
  }
  let best = '执行与调试'
  let bestScore = -1
  for (const [k, v] of counts) {
    if (v > bestScore) {
      best = k
      bestScore = v
    }
  }
  return best
}

function summarizeToolCounts(traces: AgentTrace[]): string {
  if (!traces.length) return '纯推理分析'
  const tally = new Map<string, number>()
  for (const t of traces) tally.set(t.name, (tally.get(t.name) ?? 0) + 1)
  return [...tally.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, n]) => (n > 1 ? `${name}×${n}` : name))
    .join(' · ')
}

function groupTimelineIntoPhases(timeline: TimelineRound[]): PhaseSpec[] {
  const runs: { intent: string; groups: TimelineRound[] }[] = []
  for (const g of timeline) {
    const intent = classifyRoundIntent(g)
    const prev = runs[runs.length - 1]
    if (prev && prev.intent === intent) prev.groups.push(g)
    else runs.push({ intent, groups: [g] })
  }

  // Merge smallest adjacent runs until we have at most 6 phases.
  while (runs.length > 6) {
    let minIdx = 0
    let minSize = Infinity
    for (let i = 0; i < runs.length - 1; i += 1) {
      const size = runs[i].groups.length + runs[i + 1].groups.length
      if (size < minSize) {
        minSize = size
        minIdx = i
      }
    }
    const left = runs[minIdx]
    const right = runs[minIdx + 1]
    const mergedGroups = [...left.groups, ...right.groups]
    const mergedIntent = left.groups.length >= right.groups.length ? left.intent : right.intent
    runs.splice(minIdx, 2, { intent: mergedIntent, groups: mergedGroups })
  }

  // Split dominant runs when a long session collapsed into fewer than 4 phases.
  while (runs.length < 4 && timeline.length >= 6) {
    let maxIdx = 0
    let maxLen = 0
    for (let i = 0; i < runs.length; i += 1) {
      if (runs[i].groups.length > maxLen) {
        maxLen = runs[i].groups.length
        maxIdx = i
      }
    }
    if (maxLen < 2) break
    const target = runs[maxIdx]
    const mid = Math.ceil(target.groups.length / 2)
    runs.splice(
      maxIdx,
      1,
      { intent: target.intent, groups: target.groups.slice(0, mid) },
      { intent: target.intent, groups: target.groups.slice(mid) },
    )
  }

  return runs.map((run, idx) => {
    const traces = run.groups.flatMap((g) => g.traces)
    const firstStep = run.groups[0].step
    const lastStep = run.groups[run.groups.length - 1].step
    const stepRange = firstStep === lastStep ? `第 ${firstStep} 轮` : `第 ${firstStep}–${lastStep} 轮`
    const errorCount = traces.filter((t) => t.status === 'error' || t.status === 'denied').length
    const durationMs = traces.reduce((s, t) => s + (typeof t.durationMs === 'number' ? t.durationMs : 0), 0)
    const firstThought = run.groups.find((g) => g.thinking)?.thinking || ''
    const summaryPts = firstThought ? extractThoughtPoints(firstThought, 2) : []
    const summary =
      summaryPts.length > 0
        ? clipText(summaryPts.map((p) => p.title).join(' · '), 64)
        : firstThought
          ? clipText(firstThought, 64)
          : `完成 ${run.groups.length} 轮操作`
    const detailParts = run.groups.map((g) => {
      const toolStr = g.traces.length ? `工具：${summarizeToolCounts(g.traces)}` : ''
      const errStr = g.traces.some((t) => t.status === 'error' || t.status === 'denied') ? '（含报错）' : ''
      const th = g.thinking ? clipText(g.thinking, 220) : ''
      return [`【第 ${g.step} 轮${errStr}】`, toolStr, th].filter(Boolean).join('\n')
    })
    return {
      id: `phase_${idx + 1}`,
      intent: run.intent,
      title: `阶段 ${idx + 1} · ${run.intent}`,
      stepRange,
      badge: errorCount > 0 ? `${errorCount} 项报错` : stepRange,
      subtitle: summarizeToolCounts(traces),
      summary,
      detail: detailParts.join('\n\n'),
      groups: run.groups,
      traces,
      errorCount,
      durationMs,
      status: errorCount > 0 ? 'error' : 'done',
    }
  })
}

function rowWrapPath(
  from: ProcessNode,
  to: ProcessNode,
  rowBottomY: number,
  nextRowTopY: number,
): string {
  const sx = from.x + from.w
  const sy = from.y + from.h / 2
  const tx = to.x
  const ty = to.y + to.h / 2
  const midY = (rowBottomY + nextRowTopY) / 2
  const outX = sx + 20
  const inX = Math.max(8, tx - 20)
  return `M ${sx} ${sy} L ${outX} ${sy} L ${outX} ${midY} L ${inX} ${midY} L ${inX} ${ty} L ${tx} ${ty}`
}

function assignMultiRowColumns(
  columns: ProcessNode[][],
  rawEdges: { from: string; to: string; active?: boolean; status?: ProcessNodeStatus }[],
  maxColsPerRow: number,
  padX: number,
  padY: number,
  colGap: number,
  rowGap: number,
  bandGap: number,
): { nodes: ProcessNode[]; edges: ProcessEdge[]; width: number; height: number } {
  const nodes: ProcessNode[] = []
  const nodeById = new Map<string, ProcessNode>()
  const nodeRow = new Map<string, number>()
  const rowBounds: { top: number; bottom: number }[] = []

  let curY = padY
  let maxRowW = 400
  const totalRows = Math.ceil(columns.length / maxColsPerRow)

  for (let r = 0; r < totalRows; r += 1) {
    const slice = columns.slice(r * maxColsPerRow, (r + 1) * maxColsPerRow)
    const colHeights = slice.map(
      (col) => col.reduce((sum, n) => sum + n.h, 0) + Math.max(0, col.length - 1) * rowGap,
    )
    const bandH = Math.max(96, ...colHeights)
    rowBounds.push({ top: curY, bottom: curY + bandH })

    let curX = padX
    for (let cIdx = 0; cIdx < slice.length; cIdx += 1) {
      const col = slice[cIdx]
      const colW = Math.max(...col.map((n) => n.w))
      let y = curY + (bandH - colHeights[cIdx]) / 2
      for (const n of col) {
        n.x = curX
        n.y = y
        n.w = colW
        nodes.push(n)
        nodeById.set(n.id, n)
        nodeRow.set(n.id, r)
        y += n.h + rowGap
      }
      curX += colW + colGap
    }
    maxRowW = Math.max(maxRowW, curX - colGap + padX)
    curY += bandH + bandGap
  }

  const edges: ProcessEdge[] = rawEdges.flatMap((e) => {
    const from = nodeById.get(e.from)
    const to = nodeById.get(e.to)
    if (!from || !to) return []
    const fr = nodeRow.get(e.from) ?? 0
    const tr = nodeRow.get(e.to) ?? 0
    const path =
      fr === tr
        ? cubicPath(from.x + from.w, from.y + from.h / 2, to.x, to.y + to.h / 2)
        : rowWrapPath(from, to, rowBounds[fr].bottom, rowBounds[tr].top)
    return [
      {
        id: `${e.from}->${e.to}`,
        from: e.from,
        to: e.to,
        path,
        active: e.active,
        status: e.status,
        kind: 'flow' as const,
      },
    ]
  })

  return {
    nodes,
    edges,
    width: maxRowW,
    height: Math.max(120, curY - bandGap + padY),
  }
}

export function buildFlowchartLayout(opts: {
  message: Pick<Message, 'thinking' | 'thinkingSteps' | 'traces' | 'text' | 'error' | 'stopped'>
  promptText?: string
  loading?: boolean
  activeThinkingStep?: number | null
  detailLevel?: 'summary' | 'full'
}): ProcessLayout {
  const {
    message,
    promptText,
    loading = false,
    activeThinkingStep = null,
    detailLevel = 'summary',
  } = opts
  const timeline = buildReactTimeline(message)
  const allTraces = message.traces ?? []
  const hasTools = allTraces.length > 0
  const useSummary = timeline.length > 6 && detailLevel !== 'full'
  const padX = 24
  const padY = 22
  const colGap = 40
  const rowGap = 16

  const columns: ProcessNode[][] = []
  const rawEdges: { from: string; to: string; active?: boolean; status?: ProcessNodeStatus }[] = []

  const goal = summarizeGoal(promptText)
  const goalNode: ProcessNode = {
    id: 'goal',
    kind: 'goal',
    title: goal.title,
    summary: goal.summary,
    detail: goal.detail,
    status: 'done',
    x: 0,
    y: 0,
    w: 184,
    h: 92,
  }
  columns.push([goalNode])
  let tailIds = [goalNode.id]
  let totalDurationMs = allTraces.reduce(
    (s, t) => s + (typeof t.durationMs === 'number' ? t.durationMs : 0),
    0,
  )
  const uniqueArtifacts = new Set<string>()
  for (const t of allTraces) {
    const aid = resolveTraceArtifactId(t)
    if (aid) uniqueArtifacts.add(aid)
  }

  if (useSummary) {
    const phases = groupTimelineIntoPhases(timeline)
    for (const ph of phases) {
      const hasActiveStep =
        loading && activeThinkingStep !== null && ph.groups.some((g) => g.step === activeThinkingStep)
      const pNode: ProcessNode = {
        id: ph.id,
        kind: ph.intent === '验证与测试' || ph.intent === '执行与调试' ? 'tool' : 'thought',
        title: ph.title,
        subtitle: ph.subtitle,
        summary: ph.summary,
        detail: ph.detail,
        status: hasActiveStep ? 'active' : ph.status,
        badge: hasActiveStep ? '执行中' : ph.badge,
        durationMs: ph.durationMs > 0 ? ph.durationMs : undefined,
        x: 0,
        y: 0,
        w: 208,
        h: 108,
      }
      columns.push([pNode])
      for (const prevId of tailIds) {
        rawEdges.push({ from: prevId, to: pNode.id, active: hasActiveStep, status: pNode.status })
      }
      tailIds = [pNode.id]
    }
  } else if (hasTools) {
    const totalSteps = timeline.length
    totalDurationMs = 0
    uniqueArtifacts.clear()
    for (const group of timeline) {
      const phase = inferStepPhase(group.step, totalSteps, group.traces, group.thinking)
      const isStepThinking = loading && activeThinkingStep === group.step
      const pts = group.thinking ? extractThoughtPoints(group.thinking, 3) : []
      const thoughtId = `thought_s${group.step}`
      const thoughtSummary =
        pts.length > 0
          ? pts.map((p) => p.title).join(' · ')
          : group.thinking
            ? clipText(group.thinking, 62)
            : `执行 ${group.traces.length} 项工具调用`

      const thoughtNode: ProcessNode = {
        id: thoughtId,
        kind: 'thought',
        title: `第 ${group.step} 轮 · ${phase}`,
        summary: clipText(thoughtSummary, 68),
        detail: group.thinking || `本轮直接调度工具：${group.traces.map((t) => t.name).join('、')}`,
        step: group.step,
        status: isStepThinking ? 'active' : 'done',
        badge: isStepThinking ? '思考中' : pts.length > 0 ? `${pts.length} 要点` : undefined,
        x: 0,
        y: 0,
        w: 196,
        h: 92,
      }
      columns.push([thoughtNode])
      for (const prevId of tailIds) {
        rawEdges.push({ from: prevId, to: thoughtId, active: isStepThinking })
      }

      if (group.traces.length > 0) {
        const toolNodes: ProcessNode[] = group.traces.map((t) => {
          if (typeof t.durationMs === 'number') totalDurationMs += t.durationMs
          const head = summarizeTraceHeader(t.name, t.args, t.output)
          const artId = resolveTraceArtifactId(t)
          if (artId) uniqueArtifacts.add(artId)
          const built = buildToolNodeDetail(t)
          const st = mapTraceStatus(t.status)
          return {
            id: `tool_${t.id}`,
            kind: 'tool',
            title: t.name,
            subtitle: head.target || undefined,
            detail: built.detail,
            detailIsDiff: built.isDiff,
            step: group.step,
            status: st,
            badge: head.badge,
            added: head.added,
            removed: head.removed,
            durationMs: t.durationMs,
            toolName: t.name,
            artifactId: artId || undefined,
            x: 0,
            y: 0,
            w: 198,
            h: head.target ? 86 : 70,
          }
        })
        columns.push(toolNodes)
        for (const tn of toolNodes) {
          rawEdges.push({
            from: thoughtId,
            to: tn.id,
            active: tn.status === 'active',
            status: tn.status,
          })
        }
        tailIds = toolNodes.map((n) => n.id)
      } else {
        tailIds = [thoughtId]
      }
    }
  } else {
    const combinedThinking = timeline.map((g) => g.thinking || '').filter(Boolean).join('\n\n')
    const pts = extractThoughtPoints(combinedThinking, 6)
    const stages =
      pts.length > 0
        ? pts
        : [{ id: 'pt_1', title: '推理分析', summary: clipText(combinedThinking || '正在分析问题', 62), detail: combinedThinking || '正在分析问题' }]
    stages.forEach((pt, idx) => {
      const id = `stage_${idx + 1}`
      const isActive = loading && idx === stages.length - 1
      const node: ProcessNode = {
        id,
        kind: 'thought',
        title: `${idx + 1}. ${pt.title}`,
        summary: pt.summary,
        detail: pt.detail,
        step: idx + 1,
        status: isActive ? 'active' : 'done',
        badge: isActive ? '思考中' : `步骤 ${idx + 1}`,
        x: 0,
        y: 0,
        w: 194,
        h: 92,
      }
      columns.push([node])
      for (const prevId of tailIds) {
        rawEdges.push({ from: prevId, to: id, active: isActive })
      }
      tailIds = [id]
    })
  }

  const result = summarizeResult(message, loading, uniqueArtifacts.size)
  const resultNode: ProcessNode = {
    id: 'result',
    kind: 'result',
    title: result.title,
    summary: result.summary,
    detail: result.detail,
    status: result.status,
    badge: result.badge,
    x: 0,
    y: 0,
    w: 192,
    h: 96,
  }
  columns.push([resultNode])
  for (const prevId of tailIds) {
    rawEdges.push({ from: prevId, to: resultNode.id, active: result.status === 'active' })
  }

  const shouldWrap = useSummary ? columns.length > 4 : columns.length > 6
  const placed = shouldWrap
    ? assignMultiRowColumns(
        columns,
        rawEdges,
        useSummary ? 4 : 6,
        padX,
        padY,
        colGap,
        rowGap,
        42,
      )
    : assignMultiRowColumns(columns, rawEdges, columns.length, padX, padY, colGap, rowGap, 0)

  return {
    mode: 'flow',
    nodes: placed.nodes,
    edges: placed.edges,
    width: placed.width,
    height: placed.height,
    stats: {
      steps: timeline.filter((g) => !!g.thinking).length || timeline.length,
      tools: allTraces.length,
      branches: timeline.length,
      totalDurationMs,
      isSummarized: useSummary,
      rawRoundCount: timeline.length,
    },
  }
}

type MindBranchSpec = {
  id: string
  kind: ProcessNodeKind
  title: string
  summary?: string
  detail: string
  status: ProcessNodeStatus
  badge?: string
  step?: number
  leaves: Omit<ProcessNode, 'x' | 'y' | 'w' | 'h'>[]
}

export function buildMindMapLayout(opts: {
  message: Pick<Message, 'thinking' | 'thinkingSteps' | 'traces' | 'text' | 'error' | 'stopped'>
  promptText?: string
  loading?: boolean
  activeThinkingStep?: number | null
  collapsedBranches?: ReadonlySet<string>
  detailLevel?: 'summary' | 'full'
  defaultCollapsed?: boolean
}): ProcessLayout {
  const {
    message,
    promptText,
    loading = false,
    activeThinkingStep = null,
    collapsedBranches,
    detailLevel = 'summary',
    defaultCollapsed = false,
  } = opts
  const timeline = buildReactTimeline(message)
  const allTraces = message.traces ?? []
  const useSummary = timeline.length > 6 && detailLevel !== 'full'
  const padX = 24
  const padY = 24
  const rootW = 196
  const branchW = 216
  const leafW = 228
  const levelGap = 54
  const leafGap = 16
  const branchGap = 24

  const branches: MindBranchSpec[] = []
  let totalDurationMs = 0
  const outputMap = new Map<string, Omit<ProcessNode, 'x' | 'y' | 'w' | 'h'>>()

  const collectOutputLeaf = (t: AgentTrace) => {
    const artId = resolveTraceArtifactId(t)
    if (
      !artId ||
      (t.name !== 'fs_write' && t.name !== 'fs_edit' && t.name !== 'ssh_write_file' && t.name !== 'doc_save')
    ) {
      return
    }
    const head = summarizeTraceHeader(t.name, t.args, t.output)
    const built = buildToolNodeDetail(t)
    const st = mapTraceStatus(t.status)
    const prev = outputMap.get(artId)
    if (!prev) {
      outputMap.set(artId, {
        id: `m_out_${t.id}`,
        kind: 'result',
        title: head.target || t.name,
        subtitle: head.badge,
        detail: built.detail,
        detailIsDiff: built.isDiff,
        status: st,
        added: head.added,
        removed: head.removed,
        artifactId: artId,
      })
    } else {
      prev.added = (prev.added ?? 0) + (head.added ?? 0)
      prev.removed = (prev.removed ?? 0) + (head.removed ?? 0)
      prev.detail = built.detail
      prev.detailIsDiff = built.isDiff
      if (st === 'error') prev.status = 'error'
    }
  }

  if (useSummary) {
    const phases = groupTimelineIntoPhases(timeline)
    for (const ph of phases) {
      totalDurationMs += ph.durationMs
      for (const t of ph.traces) collectOutputLeaf(t)
      // Group repeated tool calls by (toolName, target) inside each phase branch.
      const leafGroups = new Map<
        string,
        {
          toolName: string
          target: string
          count: number
          added: number
          removed: number
          durationMs: number
          hasError: boolean
          lastTrace: AgentTrace
        }
      >()
      for (const t of ph.traces) {
        const head = summarizeTraceHeader(t.name, t.args, t.output)
        const key = `${t.name}::${head.target || ''}`
        const g = leafGroups.get(key)
        if (!g) {
          leafGroups.set(key, {
            toolName: t.name,
            target: head.target || '',
            count: 1,
            added: head.added ?? 0,
            removed: head.removed ?? 0,
            durationMs: typeof t.durationMs === 'number' ? t.durationMs : 0,
            hasError: t.status === 'error' || t.status === 'denied',
            lastTrace: t,
          })
        } else {
          g.count += 1
          g.added += head.added ?? 0
          g.removed += head.removed ?? 0
          g.durationMs += typeof t.durationMs === 'number' ? t.durationMs : 0
          g.hasError = g.hasError || t.status === 'error' || t.status === 'denied'
          g.lastTrace = t
        }
      }
      const leaves: Omit<ProcessNode, 'x' | 'y' | 'w' | 'h'>[] = [...leafGroups.values()]
        .slice(0, 8)
        .map((lg, i) => {
          const built = buildToolNodeDetail(lg.lastTrace)
          const artId = resolveTraceArtifactId(lg.lastTrace)
          return {
            id: `${ph.id}_leaf_${i}`,
            kind: 'tool',
            title: lg.count > 1 ? `${lg.toolName} ×${lg.count}` : lg.toolName,
            subtitle: lg.target || undefined,
            detail: built.detail,
            detailIsDiff: built.isDiff,
            status: lg.hasError ? 'error' : 'done',
            badge: lg.hasError ? '含报错' : undefined,
            added: lg.added > 0 || lg.removed > 0 ? lg.added : undefined,
            removed: lg.added > 0 || lg.removed > 0 ? lg.removed : undefined,
            durationMs: lg.durationMs > 0 ? lg.durationMs : undefined,
            toolName: lg.toolName,
            artifactId: artId || undefined,
          }
        })
      const hasActiveStep =
        loading && activeThinkingStep !== null && ph.groups.some((g) => g.step === activeThinkingStep)
      branches.push({
        id: ph.id,
        kind: ph.intent === '验证与测试' || ph.intent === '执行与调试' ? 'tool' : 'thought',
        title: ph.title,
        summary: `${ph.stepRange} · ${ph.subtitle}`,
        detail: ph.detail,
        status: hasActiveStep ? 'active' : ph.status,
        badge: hasActiveStep ? '执行中' : ph.badge,
        leaves,
      })
    }
  } else if (timeline.length > 1 || allTraces.length > 0) {
    for (const group of timeline) {
      const phase = inferStepPhase(group.step, timeline.length, group.traces, group.thinking)
      const isActive = loading && activeThinkingStep === group.step
      const pts = group.thinking ? extractThoughtPoints(group.thinking, 3) : []
      const leaves: Omit<ProcessNode, 'x' | 'y' | 'w' | 'h'>[] = pts.map((pt, i) => ({
        id: `m_pt_${group.step}_${i}`,
        kind: 'subthought',
        title: pt.title,
        summary: pt.summary,
        detail: pt.detail,
        step: group.step,
        status: isActive && i === pts.length - 1 ? 'active' : 'done',
      }))

      for (const t of group.traces) {
        if (typeof t.durationMs === 'number') totalDurationMs += t.durationMs
        const head = summarizeTraceHeader(t.name, t.args, t.output)
        const artId = resolveTraceArtifactId(t)
        const built = buildToolNodeDetail(t)
        const st = mapTraceStatus(t.status)
        leaves.push({
          id: `m_tool_${t.id}`,
          kind: 'tool',
          title: t.name,
          subtitle: head.target || undefined,
          detail: built.detail,
          detailIsDiff: built.isDiff,
          step: group.step,
          status: st,
          badge: head.badge,
          added: head.added,
          removed: head.removed,
          durationMs: t.durationMs,
          toolName: t.name,
          artifactId: artId || undefined,
        })
        collectOutputLeaf(t)
      }

      branches.push({
        id: `branch_s${group.step}`,
        kind: 'thought',
        title: `第 ${group.step} 轮 · ${phase}`,
        summary:
          pts.length > 0
            ? clipText(pts.map((p) => p.title).join(' · '), 64)
            : group.thinking
              ? clipText(group.thinking, 64)
              : `调度 ${group.traces.length} 项工具`,
        detail: group.thinking || `本轮调用：${group.traces.map((t) => t.name).join('、')}`,
        status: isActive ? 'active' : 'done',
        badge: isActive ? '思考中' : undefined,
        step: group.step,
        leaves,
      })
    }
  } else {
    const raw = timeline.map((g) => g.thinking || '').filter(Boolean).join('\n\n')
    const pts = extractThoughtPoints(raw, 6)
    const effective =
      pts.length > 0
        ? pts
        : [{ id: 'pt_1', title: '核心分析', summary: clipText(raw || '正在思考…', 62), detail: raw || '正在思考…' }]
    effective.forEach((pt, idx) => {
      const subParts = pt.detail
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 4)
        .slice(1, 4)
      const leaves: Omit<ProcessNode, 'x' | 'y' | 'w' | 'h'>[] = subParts.map((sub, sIdx) => ({
        id: `m_sub_${idx}_${sIdx}`,
        kind: 'subthought',
        title: cleanTitle(sub),
        summary: cleanSummary(sub),
        detail: sub,
        status: 'done',
      }))
      branches.push({
        id: `branch_p${idx + 1}`,
        kind: 'thought',
        title: pt.title,
        summary: pt.summary,
        detail: pt.detail,
        status: loading && idx === effective.length - 1 ? 'active' : 'done',
        step: idx + 1,
        leaves,
      })
    })
  }

  const outputLeaves = [...outputMap.values()]
  const res = summarizeResult(message, loading, outputLeaves.length)
  branches.push({
    id: 'branch_result',
    kind: 'result',
    title: res.title,
    summary: res.summary,
    detail: res.detail,
    status: res.status,
    badge: res.badge,
    leaves: outputLeaves,
  })

  const nodes: ProcessNode[] = []
  const edges: ProcessEdge[] = []

  const isBranchCollapsed = (b: MindBranchSpec) => {
    if (b.leaves.length === 0) return false
    if (collapsedBranches !== undefined) return collapsedBranches.has(b.id)
    return defaultCollapsed
  }

  const branchNodeH = (b: MindBranchSpec) => (b.summary ? 88 : 66)
  const leafNodeH = (l: Omit<ProcessNode, 'x' | 'y' | 'w' | 'h'>) => {
    const hasFoot =
      (typeof l.added === 'number' && typeof l.removed === 'number') ||
      typeof l.durationMs === 'number'
    if (l.kind === 'tool') return hasFoot ? 84 : l.subtitle ? 72 : 58
    if (l.kind === 'result') return hasFoot ? 86 : l.subtitle ? 70 : 58
    return l.summary ? 74 : 56
  }

  const subtreeHeights = branches.map((b) => {
    if (isBranchCollapsed(b) || b.leaves.length === 0) return branchNodeH(b)
    const leavesTotal =
      b.leaves.reduce((sum, l) => sum + leafNodeH(l), 0) + Math.max(0, b.leaves.length - 1) * leafGap
    return Math.max(branchNodeH(b), leavesTotal)
  })

  const totalTreeH =
    subtreeHeights.reduce((sum, h) => sum + h, 0) + Math.max(0, branches.length - 1) * branchGap
  const goal = summarizeGoal(promptText)
  const rootH = 92
  const canvasContentH = Math.max(rootH, totalTreeH)

  const rootNode: ProcessNode = {
    id: 'goal',
    kind: 'goal',
    title: goal.title,
    summary: goal.summary,
    detail: goal.detail,
    status: 'done',
    x: padX,
    y: padY + (canvasContentH - rootH) / 2,
    w: rootW,
    h: rootH,
  }
  nodes.push(rootNode)

  const branchX = padX + rootW + levelGap
  const leafX = branchX + branchW + levelGap
  let hasAnyLeaf = false
  let curY = padY + (canvasContentH - totalTreeH) / 2

  branches.forEach((b, bIdx) => {
    const subH = subtreeHeights[bIdx]
    const bH = branchNodeH(b)
    const collapsed = isBranchCollapsed(b)
    const bY = curY + (subH - bH) / 2
    const paletteIdx = bIdx % 4

    const branchNode: ProcessNode = {
      id: b.id,
      kind: b.kind,
      title: b.title,
      summary: b.summary,
      detail: b.detail,
      status: b.status,
      badge: b.badge,
      step: b.step,
      branchId: b.id,
      branchIndex: paletteIdx,
      collapsible: b.leaves.length > 0,
      collapsed,
      hiddenCount: collapsed ? b.leaves.length : 0,
      x: branchX,
      y: bY,
      w: branchW,
      h: bH,
    }
    nodes.push(branchNode)
    edges.push({
      id: `${rootNode.id}->${b.id}`,
      from: rootNode.id,
      to: b.id,
      path: cubicPath(rootNode.x + rootNode.w, rootNode.y + rootNode.h / 2, branchNode.x, branchNode.y + bH / 2),
      active: b.status === 'active',
      status: b.status,
      kind: 'mind',
      branchIndex: paletteIdx,
    })

    if (!collapsed && b.leaves.length > 0) {
      hasAnyLeaf = true
      const leavesTotal =
        b.leaves.reduce((sum, l) => sum + leafNodeH(l), 0) + Math.max(0, b.leaves.length - 1) * leafGap
      let lY = curY + (subH - leavesTotal) / 2
      for (const l of b.leaves) {
        const lH = leafNodeH(l)
        const leafNode: ProcessNode = {
          ...l,
          branchIndex: paletteIdx,
          x: leafX,
          y: lY,
          w: leafW,
          h: lH,
        }
        nodes.push(leafNode)
        edges.push({
          id: `${b.id}->${l.id}`,
          from: b.id,
          to: l.id,
          path: cubicPath(branchNode.x + branchNode.w, branchNode.y + bH / 2, leafNode.x, leafNode.y + lH / 2),
          active: l.status === 'active',
          status: l.status,
          kind: 'mind',
          branchIndex: paletteIdx,
        })
        lY += lH + leafGap
      }
    }

    curY += subH + branchGap
  })

  return {
    mode: 'mindmap',
    nodes,
    edges,
    width: hasAnyLeaf ? leafX + leafW + padX : branchX + branchW + padX,
    height: canvasContentH + padY * 2,
    stats: {
      steps: timeline.filter((g) => !!g.thinking).length || timeline.length,
      tools: allTraces.length,
      branches: branches.length,
      totalDurationMs,
      isSummarized: useSummary,
      rawRoundCount: timeline.length,
    },
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function exportProcessSvg(layout: ProcessLayout, dark = false): string {
  const bg = dark ? '#0f0f0e' : '#ffffff'
  const cardBg = dark ? '#181817' : '#ffffff'
  const goalBg = dark ? '#1c2430' : '#f1f5f9'
  const resultBg = dark ? '#18261f' : '#eff7f2'
  const border = dark ? '#343430' : '#e0e0dc'
  const textMain = dark ? '#ededeb' : '#171716'
  const textMuted = dark ? '#9e9e99' : '#5c5c58'
  const errColor = dark ? '#e07070' : '#b83a3a'
  const palette = dark
    ? ['#7da6d8', '#6bb8bd', '#d4a85c', '#b294c2']
    : ['#355c8a', '#2e6f73', '#8a6835', '#6d5678']
  const resultAccent = dark ? '#5cc98a' : '#1f7a4c'

  const edgesXml = layout.edges
    .map((e) => {
      const stroke =
        e.status === 'error'
          ? errColor
          : e.kind === 'mind' && typeof e.branchIndex === 'number'
            ? palette[e.branchIndex % palette.length]
            : dark
              ? '#6e6e6a'
              : '#8c8c87'
      return `<path d="${escapeXml(e.path)}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round"/>`
    })
    .join('\n')

  const nodesXml = layout.nodes
    .map((n) => {
      const fill = n.kind === 'goal' ? goalBg : n.kind === 'result' ? resultBg : cardBg
      const accent =
        n.status === 'error'
          ? errColor
          : n.kind === 'result'
            ? resultAccent
            : n.kind === 'goal'
              ? palette[0]
              : n.kind === 'tool'
                ? palette[1]
                : typeof n.branchIndex === 'number'
                  ? palette[n.branchIndex % palette.length]
                  : border
      const title = escapeXml(clipText(n.title, 26))
      const sub = escapeXml(clipText(n.subtitle || n.summary || '', 30))
      return `<g transform="translate(${n.x}, ${n.y})">
  <rect width="${n.w}" height="${n.h}" rx="14" fill="${fill}" stroke="${accent}" stroke-width="1.4"/>
  <text x="14" y="28" fill="${textMain}" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="13" font-weight="600">${title}</text>
  ${sub ? `<text x="14" y="50" fill="${textMuted}" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="11.5">${sub}</text>` : ''}
</g>`
    })
    .join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(layout.width)}" height="${Math.ceil(layout.height)}" viewBox="0 0 ${Math.ceil(layout.width)} ${Math.ceil(layout.height)}">
  <rect width="100%" height="100%" fill="${bg}"/>
  ${edgesXml}
  ${nodesXml}
</svg>`
}
