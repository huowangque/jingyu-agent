import { z } from 'zod'
import {
  schemas,
  suggestionSchema,
  type AgentTrace,
  type ApprovalRequest,
  type Message,
  type PauseDecision,
  type PauseRequest,
  type Stored,
  type Edit,
  type Status,
  type Suggestion,
} from './types.ts'
import type { makePrompt } from './assistant.ts'
import type { ContextUsageEvent } from './contextUsage.ts'

export class RequestError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
  }
}
const tokenKey = 'oc-session'
let auth = ''
let previewAuth = ''
let tabKey = ''
export function getTabKey() {
  return !!tabKey
}
export function setTabKey(s: string) {
  tabKey = s
}
export function setPreviewToken(token: string) {
  previewAuth = token || ''
}
export function setAuth(token: string) {
  auth = token
  if (!token) previewAuth = ''
  try {
    if (token) sessionStorage.setItem(tokenKey, token)
    else sessionStorage.removeItem(tokenKey)
  } catch {}
}
export function initialAuth() {
  const fragment = new URLSearchParams(location.hash.slice(1))
  const token = fragment.get('desktop')
  if (token) {
    setAuth(token)
    history.replaceState(null, '', location.pathname)
  } else {
    try {
      auth = sessionStorage.getItem(tokenKey) || ''
    } catch {}
  }
  return !!auth
}
export async function request(
  path: string,
  body?: unknown,
  options?: { signal?: AbortSignal; headers?: Record<string, string>; stream?: boolean },
) {
  const headers: Record<string, string> = { 'X-OmniCore-Protocol': '2', ...options?.headers }
  if (auth) headers['Authorization'] = 'Bearer ' + auth
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (options?.stream && tabKey) headers['X-LLM-Key'] = tabKey
  let res: Response
  try {
    res = await fetch('/api/' + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: options?.signal ?? AbortSignal.timeout(30000),
      cache: 'no-store',
      redirect: 'error',
    })
  } catch (e) {
    if (options?.signal?.aborted) throw e
    throw new RequestError('连接中断，请检查网络或服务是否运行。', 0)
  }
  if (!res.ok) {
    const message = await res.json().catch(() => ({}))
    throw new RequestError(message.error || '请求暂时无法完成，请重试。', res.status)
  }
  return res
}
export async function call<T>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  const res = await request(path, body, { headers })
  if (!res.headers.get('Content-Type')?.includes('application/json'))
    throw new RequestError('登录状态已过期，请重新打开灵核。', 401)
  return await res.json()
}
export const agentCommand = <T>(body: unknown, remote = false) =>
  call<T>(
    'agent/command' + (remote ? '?remote=1' : ''),
    body,
    !remote && tabKey ? { 'X-LLM-Key': tabKey } : undefined,
  )
export const desktop = (action: string, scope = '', extra?: Record<string, unknown>) =>
  call<{ ok?: boolean; channel?: string }>('desktop', { action, scope, ...extra })
export const sendSystemNotification = (title: string, body: string, silent = false) =>
  desktop('notify', '', { title, body, silent })
export type VoiceControlEvent = {
  action: 'open' | 'stop'
  mode?: string
  autoListen?: boolean
  scope?: string
  threadId?: string
  assistantName?: string
  reason?: string
  initialCommand?: string
  close?: boolean
}
export type StreamHandlers = {
  onText: (s: string) => void
  onThinking?: (s: string, step?: number) => void
  onToolCall?: (t: AgentTrace) => void
  onToolResult?: (t: AgentTrace) => void
  onApproval?: (a: ApprovalRequest) => void
  onRun?: (info: { sessionId: string }) => void
  onPause?: (p: PauseRequest) => void
  onPauseResolved?: (info: { decision: PauseDecision; feedback?: string }) => void
  onDoneControl?: (info: { controlAction?: string; controlFeedback?: string }) => void
  onUsage?: (u: ContextUsageEvent) => void
  onVoiceControl?: (evt: VoiceControlEvent) => void
  onThreadCreated?: (t: {
    id: string
    title: string
    summary?: string
    reason?: string
    scope?: string
    ownerName?: string
    records?: Stored[]
  }) => void
}
export const resolveApproval = (
  id: string,
  decision: 'approve' | 'approve_session' | 'reject',
  note = '',
) => call<{ ok: boolean }>('agent/approval', { id, decision, note })
export const requestPause = (sessionId: string, reason = '用户主动暂停') =>
  call<{ ok: boolean; active: boolean }>('agent/pause', { sessionId, reason })
export const resumePause = (id: string, decision: PauseDecision, feedback = '') =>
  call<{ ok: boolean }>('agent/pause/resume', { id, decision, feedback })
export const rollbackFileOp = (snapshotId: string) =>
  agentCommand<{ ok: boolean; snapshotId: string; path: string; name: string; rolledBack: boolean; existed: boolean }>({
    action: 'rollback_file',
    fileOp: { snapshotId },
  })
export const redoFileOp = (snapshotId: string) =>
  agentCommand<{ ok: boolean; snapshotId: string; path: string; name: string; rolledBack: boolean; existed: boolean }>({
    action: 'redo_file',
    fileOp: { snapshotId },
  })
export const providerOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'providers', providerOp: op })
export const agentConfigOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'agent_config', configOp: op })
export const skillOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'skills', skillOp: op })
export const sshOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'ssh', sshOp: op })
export const ragOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'rag', ragOp: op })
export const voiceOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'voice', voiceOp: op })
export const desktopOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'desktop', desktopOp: op })
export const pluginOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'plugins', pluginOp: op })
export const archiveOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'archive_delete', archiveOp: op })
export const codegraphOp = <T>(op: Record<string, unknown>) =>
  agentCommand<T>({ action: 'codegraph', codegraphOp: op })
export type WorkspaceFileResult = {
  ok: boolean
  path: string
  name: string
  ext: string
  size: number
  lines: number
  modifiedAt: number
  content: string
  truncated: boolean
  isBinary?: boolean
  previewUrl?: string
  previewKind?: string
}
export const workspaceFileOp = (path: string) =>
  agentCommand<WorkspaceFileResult>({ action: 'workspace_file', fileOp: { path } })
export const revealFileOp = (path: string) =>
  agentCommand<{ ok: boolean }>({ action: 'reveal_file', fileOp: { path } })
export const openFileOp = (path: string) =>
  agentCommand<{ ok: boolean }>({ action: 'open_file', fileOp: { path } })
export function withAuthQuery(url: string): string {
  const scoped = previewAuth || auth
  if (!url || !scoped) return url
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}token=${encodeURIComponent(scoped)}`
}
export function liveWsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const base = `${proto}//${location.host}/ws/live`
  return auth ? `${base}?token=${encodeURIComponent(auth)}` : base
}

export type DiscussionLiveDraft = {
  member: string
  name?: string
  avatar?: string
  phase: 'opinion' | 'response' | 'summary' | 'report'
  text: string
  turn?: number
  limit?: number
}
export type DiscussionStreamEvent =
  | { type: 'snapshot'; record: Stored; draft?: DiscussionLiveDraft | null; threadRecords?: Stored[] }
  | {
      type: 'speaker_start'
      member: string
      name?: string
      avatar?: string
      phase: 'opinion' | 'response' | 'summary' | 'report'
      turn?: number
      limit?: number
    }
  | {
      type: 'delta'
      member: string
      phase: 'opinion' | 'response' | 'summary' | 'report'
      text: string
    }
  | { type: 'post_done'; record: Stored }
  | { type: 'task_update'; record: Stored; threadRecords?: Stored[] }
  | { type: 'done'; record: Stored; threadRecords?: Stored[] }
  | { type: 'error'; error: string }
  | { type: 'ping' }

export type ThreadLiveState = {
  scope: string
  threadId: string
  groupId: string
  roundId: string
  taskId: string
  turnId: string
  taskTitle: string
  groupName: string
  questionId: string
  msg: Message
  activeThinkingStep: number | null
  status: string
  pendingApproval: ApprovalRequest | null
}

export type ThreadLiveEvent =
  | { type: 'snapshot'; active: boolean; state?: ThreadLiveState | null; records?: Stored[] }
  | { type: 'thinking'; text: string; step?: number }
  | { type: 'text'; text: string }
  | { type: 'tool_call'; trace: AgentTrace }
  | { type: 'tool_result'; trace: AgentTrace }
  | { type: 'approval'; approval: ApprovalRequest }
  | { type: 'done'; status?: string; records?: Stored[] }
  | { type: 'error'; error: string }
  | { type: 'ping' }

export async function streamThreadLive(
  threadId: string,
  signal: AbortSignal,
  onEvent: (ev: ThreadLiveEvent) => void,
): Promise<void> {
  const headers = tabKey ? { 'X-LLM-Key': tabKey } : undefined
  const res = await request(
    'agent/command',
    { action: 'thread-live-stream', threadId },
    { signal, stream: true, headers },
  )
  if (!res.body || !res.headers.get('Content-Type')?.startsWith('application/x-ndjson'))
    throw new Error('实时会话流格式不正确，请检查连接。')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += value
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      if (buf.length > 4000000) throw new Error('实时会话流数据过长，请重试。')
      for (const l of lines) {
        if (!l.trim()) continue
        const obj = JSON.parse(l) as ThreadLiveEvent
        if (obj.type === 'error') throw new Error(obj.error || '实时会话流出错')
        onEvent(obj)
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function streamDiscussion(
  group: string,
  round: string,
  signal: AbortSignal,
  onEvent: (ev: DiscussionStreamEvent) => void,
): Promise<void> {
  const headers = tabKey ? { 'X-LLM-Key': tabKey } : undefined
  const res = await request(
    'agent/command',
    { action: 'discussion-stream', discussion: { group, round } },
    { signal, stream: true, headers },
  )
  if (!res.body || !res.headers.get('Content-Type')?.startsWith('application/x-ndjson'))
    throw new Error('群聊流格式不正确，请检查连接。')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += value
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      if (buf.length > 2000000) throw new Error('群聊流数据过长，请重试。')
      for (const l of lines) {
        if (!l.trim()) continue
        const obj = JSON.parse(l) as DiscussionStreamEvent
        if (obj.type === 'error') throw new Error(obj.error || '群聊流出错')
        onEvent(obj)
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function streamReply(
  data: ReturnType<typeof makePrompt>,
  signal: AbortSignal,
  handlers: ((s: string) => void) | StreamHandlers,
): Promise<Suggestion[]> {
  const cb: StreamHandlers = typeof handlers === 'function' ? { onText: handlers } : handlers
  const res = await request('chat', data, { signal, stream: true })
  if (!res.body || !res.headers.get('Content-Type')?.startsWith('application/x-ndjson'))
    throw new Error('回复格式不正确，请检查连接。')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += value
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      if (buf.length > 2000000) throw new Error('回复过长，请重试。')
      for (const l of lines) {
        if (!l.trim()) continue
        const obj = JSON.parse(l)
        if (typeof obj.error === 'string') throw new Error(obj.error)
        if (typeof obj.thinking === 'string')
          cb.onThinking?.(obj.thinking, typeof obj.step === 'number' ? obj.step : undefined)
        if (obj.tool_call) cb.onToolCall?.(obj.tool_call as AgentTrace)
        if (obj.tool_result) cb.onToolResult?.(obj.tool_result as AgentTrace)
        if (obj.run) cb.onRun?.(obj.run as { sessionId: string })
        if (obj.pause) cb.onPause?.(obj.pause as PauseRequest)
        if (obj.pauseResolved) cb.onPauseResolved?.(obj.pauseResolved as { decision: PauseDecision; feedback?: string })
        if (obj.approval) cb.onApproval?.(obj.approval as ApprovalRequest)
        if (obj.usage) cb.onUsage?.(obj.usage as ContextUsageEvent)
        if (obj.voiceControl) cb.onVoiceControl?.(obj.voiceControl as VoiceControlEvent)
        if (obj.threadCreated) cb.onThreadCreated?.(obj.threadCreated)
        if (typeof obj.text === 'string') cb.onText(obj.text)
        if (obj.done) {
          cb.onDoneControl?.({
            controlAction: typeof obj.controlAction === 'string' ? obj.controlAction : undefined,
            controlFeedback: typeof obj.controlFeedback === 'string' ? obj.controlFeedback : undefined,
          })
          return z
            .array(suggestionSchema)
            .max(20)
            .parse(obj.suggestions ?? [])
        }
      }
    }
    throw new Error('连接中断，已保留收到的内容。')
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export type UpdateCheckResult = {
  ok: boolean
  status: 'up_to_date' | 'ahead' | 'update_available' | 'error'
  hasUpdate: boolean
  currentVersion: string
  latestVersion?: string
  source?: 'release' | 'commit'
  branch?: string
  localCommit?: string
  localDate?: string
  remoteCommit?: string
  remoteDate?: string
  releaseName?: string
  releaseNotes?: string
  publishedAt?: string
  releaseUrl?: string
  repo?: string
  repoUrl?: string
  isGitRepo?: boolean
  message?: string
  error?: string
}
export const checkForUpdates = () => call<UpdateCheckResult>('system/update-check')

export type Delta = { items: Stored[]; cursor: number; reset?: boolean; more?: boolean }
export const fetchState = (after: number) =>
  call<{ status: Status; delta: Delta }>('state?after=' + after, undefined, {
    'X-OmniCore-Zone': Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  })
export const submit = (edits: Edit[]) => call<{ items: Stored[] }>('state', { edits })

export function decodeRow(row: Stored) {
  if (
    !row ||
    (row.scope !== undefined && typeof row.scope !== 'string') ||
    !Object.hasOwn(schemas, row.kind) ||
    !/^[-\w]{1,90}$/.test(row.id)
  )
    return null
  if (row.data === null) return row
  const parsed = schemas[row.kind].safeParse(row.data)
  return parsed.success ? { ...row, data: parsed.data } : null
}
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    /* HTTP on a LAN may lack clipboard permission. */
  }
  const field = document.createElement('textarea')
  field.value = text
  field.style.position = 'fixed'
  field.style.top = '-1000px'
  const container = document.querySelector('dialog[open]') ?? document.body
  container.append(field)
  field.select()
  const ok = document.execCommand('copy')
  field.remove()
  if (!ok) throw new Error('复制失败，请手动选择文字。')
}
export function download(name: string, content: string, mime = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 15000)
}
