import type { ConnectionInfo, Review, ToolCall } from './mcp'
import type { DomesticQuery, Launch } from './services'
import type { Account, Draft } from './Inbox'
import { useCallback, useEffect, useRef, useState } from 'react'
import { agentCommand } from './api'
import type { Attachment, Effort, Model, Toast } from './types'

export type Grant = 'mail' | 'browser' | 'agenda' | 'memory' | 'library' | 'web' | 'folder'
export type Mode =
  | 'mcp'
  | 'domestic'
  | 'mail'
  | 'browse'
  | 'brief'
  | 'review'
  | 'digest'
  | 'research'
  | 'custom'
  | 'organize'
  | 'reminder'
export interface Work {
  mcp?: { id: string; revision: string; manual?: ToolCall }
  readSpace?: string
  domestic?: DomesticQuery
  inChat?: boolean
  mailAccounts?: string[]
  mailQuery?: string
  unreadMail?: boolean
  startUrl?: string
  readOnly?: boolean
  goal: string
  mode: Mode
  auto: boolean
  archive: boolean
  follow: boolean
  builtin: boolean
  model: Model
  effort: Effort
  access: Record<Grant, boolean>
  zone: string
  files?: Attachment[]
}
export interface Routine {
  id: string
  work: Work
  cadence: 'watch' | 'once' | 'daily' | 'weekdays' | 'weekly'
  time: string
  weekday: number
  date?: string
  enabled: boolean
  next: number
  last: number
}
export interface JobSummary {
  activity?: string
  scope?: string
  inChat?: boolean
  browsing?: boolean
  handoff?: boolean
  id: string
  goal: string
  mode: Mode
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped' | 'waiting'
  started: number
  updated: number
  info: string
  error?: string
  unread: boolean
  schedule?: string
  count: number
}
export interface Output {
  name: string
  format: 'markdown' | 'text' | 'csv'
  content: string
}
export interface Change {
  checkTime?: boolean
  action: 'remember' | 'add_task' | 'complete_task' | 'reschedule' | 'move'
  text: string
  date?: string
  time?: string
  from?: string
  to?: string
}
export interface Job extends JobSummary {
  vendorReceipts?: {
    service: string
    name: string
    label: string
    sent: Record<string, unknown>
    received: string
    at: number
  }[]
  inFlight?: boolean
  drafts?: Draft[]
  work: Work
  panel?: number
  page?: import('./Browser').BrowserPage
  result: string
  plan: string[]
  events: { title: string; detail: string; at: number; tool: string; bad?: boolean }[]
  outputs: Output[]
  sources: { title: string; url: string }[]
  pending?: { id: string; question: string; changes?: Change[]; remote?: Review }
  rounds: number
  driver: 'deepseek' | 'local' | ''
  moved?: Change[]
  receipts?: { id: string; kind: 'task' | 'document'; date?: string; time?: string; label: string }[]
}
export interface Board {
  connections?: ConnectionInfo[]
  accounts: Account[]
  jobs: JobSummary[]
  routines: Routine[]
  folder: boolean
  key: boolean
}
export interface StartOption {
  service?: Launch
  inChat?: boolean
  panel?: number
  revision?: string
  mode: Mode
  mailAccounts?: string[]
  mailQuery?: string
  unreadMail?: boolean
  startUrl?: string
  goal?: string
  files?: Attachment[]
  routine?: Routine
  schedule?: boolean
  trigger?: Partial<Pick<Routine, 'cadence' | 'time' | 'date' | 'weekday'>>
  preset?: Work
}
export const jobStatus = {
  queued: '排队中',
  running: '执行中',
  waiting: '等待确认',
  failed: '未完成',
  done: '已完成',
  stopped: '已停止',
}
export const skills: Record<Mode, { name: string; goal: string; description: string }> = {
  mcp: { name: '接入服务', goal: '', description: '调用一个已授权的服务' },
  domestic: { name: '国内服务', goal: '', description: '公开信息和出行服务' },
  mail: {
    name: '整理收件箱',
    goal: '查看最近的来信，按优先级整理成简报，标出需要回复和跟进的事项。重要来信请起草回复，先交给我检查。',
    description: '整理邮件和起草回复',
  },
  browse: {
    name: '浏览网页',
    goal: '打开指定网页，逐屏阅读主要内容并整理一份带来源的报告。',
    description: '打开网页并读取内容',
  },
  reminder: { name: '定期提醒', goal: '', description: '定期生成带提醒的待办' },
  brief: {
    name: '今日简报',
    goal: '梳理今天的日程和待办，找出时间冲突与逾期事项，给我一份按优先级排列的行动清单。',
    description: '查看安排与优先级',
  },
  research: { name: '深度调研', goal: '', description: '多方检索并交叉核对' },
  digest: {
    name: '整理资料',
    goal: '阅读资料，整理关键结论和行动项，生成一份报告，列出需要跟进的事项。',
    description: '提取要点和待办',
  },
  custom: { name: '交付任务', goal: '', description: '从目标到执行' },
  review: {
    name: '每周复盘',
    goal: '回顾最近七天完成的工作、未完成的承诺和接下来的安排，生成复盘与下周建议。',
    description: '回看进度，计划下周',
  },
  organize: {
    name: '整理文件夹',
    goal: '盘点当前工作文件夹，生成分类清单，等我确认后将文件按类型归档。',
    description: '预览并按类型归档',
  },
}
export const isActive = (j: JobSummary) => j.status === 'queued' || j.status === 'running'
const emptyBoard: Board = { accounts: [], jobs: [], routines: [], folder: false, key: false }
export function useAgent(
  ready: boolean,
  paired: boolean,
  toast: Toast,
  onChange: () => void,
  scope: string,
) {
  const [remote, setRemote] = useState(false)
  const [snapshot, setBoard] = useState<Board>(emptyBoard)
  const owner = useRef(scope)
  const board = owner.current === scope ? snapshot : emptyBoard
  const [job, setJob] = useState<Job | null>(null)
  const [current, setCurrent] = useState('')
  const [fault, setFault] = useState('')
  const [form, setForm] = useState<StartOption | null>(null)
  const [output, setOutput] = useState<Output | null>(null)
  const [tab, setTab] = useState<'jobs' | 'routines'>('jobs')
  const [pending, setPending] = useState(false)
  const [starting, setStarting] = useState<string | null>(null)
  const revision = useRef(0)
  const busy = useRef(false)
  const wasPaired = useRef(false)
  const seq = useRef(0)
  const live = useRef<{ id: string; waitStep: string } | null>(null)
  const switched = useCallback((next: boolean) => {
    revision.current++
    live.current = null
    setBoard(emptyBoard)
    setCurrent('')
    setJob(null)
    setRemote(next)
    setFault('')
  }, [])
  useEffect(() => {
    if (paired && !wasPaired.current && localStorage.getItem('xj:engine') !== 'device') switched(true)
    if (!paired && remote) switched(false)
    wasPaired.current = paired
  }, [paired, remote, switched])
  useEffect(() => {
    if (scope === owner.current) return
    owner.current = scope
    switched(remote)
  }, [scope, remote, switched])
  const choose = (remote: boolean) => {
    switched(remote)
    localStorage.setItem('xj:engine', remote ? 'remote' : 'device')
  }
  const refresh = useCallback(
    async (id = current, followChanges = false) => {
      if (!ready) return
      // Only follow a step reported by this host. A manual refresh, a job
      // detail view or a host without live steps always gets an immediate read.
      const watch = followChanges && !id ? live.current : null
      const mark = ++seq.current
      const tick = revision.current
      try {
        const [b, j] = await Promise.all([
          agentCommand<Board>({ action: 'board', scope, ...watch }, remote),
          id ? agentCommand<Job>({ action: 'detail', scope, id }, remote) : Promise.resolve(null),
        ])
        if (tick !== revision.current || seq.current !== mark) return
        const running = b.jobs.find((row) => row.status === 'running' && (row.scope ?? '') === scope)
        live.current = running?.activity ? { id: running.id, waitStep: running.activity } : null
        if (j && b.jobs.find((x) => x.id === id)) b.jobs.find((x) => x.id === id)!.unread = false
        setJob((old) => (JSON.stringify(old) === JSON.stringify(j) ? old : j))
        setBoard((old) => (JSON.stringify(old) === JSON.stringify(b) ? old : b))
        setFault('')
      } catch (e) {
        if (tick === revision.current && seq.current === mark) {
          live.current = null
          setFault(e instanceof Error ? e.message : '加载任务失败')
        }
      }
    },
    [ready, current, remote, scope],
  )
  const active = board.jobs.some(isActive) || (!!job && isActive(job))
  const watching = !!job?.browsing && isActive(job)
  useEffect(() => {
    if (!ready) return
    let ended = false,
      timer: number | undefined
    const update = () => {
      if (!document.hidden) void refresh()
    }
    const poll = async (first = false) => {
      if (first || !document.hidden) await refresh(current, !first && active)
      const waitForChange = active && !current && live.current && !document.hidden
      const delay = waitForChange ? 150 : watching ? 460 : active ? 850 : 15000
      if (!ended) timer = window.setTimeout(() => void poll(), delay)
    }
    void poll(true)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      ended = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [ready, refresh, current, active, watching])
  const open = (id: string, first?: Job) => {
    if (id !== current) {
      seq.current++
      setJob(first?.id === id && (first.scope ?? '') === scope ? first : null)
      setCurrent(id)
    } else if (id) void refresh(id)
  }
  const execute = async <T>(
    cmd: Record<string, unknown>,
    success?: (value: T) => void | Promise<void>,
  ) => {
    if (busy.current) return false
    busy.current = true
    setPending(true)
    if (cmd.action === 'start') setStarting(scope)
    try {
      const mark = revision.current
      const result = await agentCommand<T>({ ...cmd, scope }, remote)
      if (mark !== revision.current) return false
      await success?.(result)
      if (cmd.action === 'answer' || cmd.action === 'undo-delivery') {
        onChange()
      }
      if (!['start', 'routine-run', 'retry', 'delete'].includes(String(cmd.action))) await refresh()
      return true
    } catch (e) {
      toast(e instanceof Error ? e.message : '操作失败')
      return false
    } finally {
      busy.current = false
      setPending(false)
      setStarting(null)
    }
  }
  return {
    scope,
    board,
    job,
    form,
    setForm,
    remote,
    choose,
    output,
    setOutput,
    tab,
    setTab,
    open,
    refresh,
    execute,
    active,
    starting: starting === scope,
    pending,
    fault,
    current,
  }
}
