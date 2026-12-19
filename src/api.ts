import { z } from 'zod'
import {
  schemas,
  suggestionSchema,
  type Stored,
  type Edit,
  type Status,
  type Suggestion,
} from './types.ts'
import type { makePrompt } from './assistant.ts'

export class RequestError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
  }
}
const tokenKey = 'xj-session'
let auth = ''
let tabKey = ''
export function getTabKey() {
  return !!tabKey
}
export function setTabKey(s: string) {
  tabKey = s
}
export function setAuth(token: string) {
  auth = token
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
  const headers: Record<string, string> = { 'X-Xiaojing-Protocol': '2', ...options?.headers }
  if (auth) headers['Authorization'] = 'Bearer ' + auth
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (options?.stream && tabKey) headers['X-DeepSeek-Key'] = tabKey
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
    throw new RequestError('登录状态已过期，请重新打开鲸屿。', 401)
  return await res.json()
}
export const agentCommand = <T>(body: unknown, remote = false) =>
  call<T>(
    'agent/command' + (remote ? '?remote=1' : ''),
    body,
    !remote && tabKey ? { 'X-DeepSeek-Key': tabKey } : undefined,
  )
export const desktop = (action: string, scope = '') => call('desktop', { action, scope })
export async function streamReply(
  data: ReturnType<typeof makePrompt>,
  signal: AbortSignal,
  onText: (s: string) => void,
): Promise<Suggestion[]> {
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
      if (buf.length > 1000000) throw new Error('回复过长，请重试。')
      for (const l of lines) {
        if (!l.trim()) continue
        const obj = JSON.parse(l)
        if (typeof obj.error === 'string') throw new Error(obj.error)
        if (typeof obj.text === 'string') onText(obj.text)
        if (obj.done)
          return z
            .array(suggestionSchema)
            .max(20)
            .parse(obj.suggestions ?? [])
      }
    }
    throw new Error('连接中断，已保留收到的内容。')
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export type Delta = { items: Stored[]; cursor: number; reset?: boolean; more?: boolean }
export const fetchState = (after: number) =>
  call<{ status: Status; delta: Delta }>('state?after=' + after, undefined, {
    'X-Xiaojing-Zone': Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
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
