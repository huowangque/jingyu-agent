import { directiveText, documentsForProject, projectMember, readRequest, SHARED_LIBRARY, sharedUpdate } from './company'
import type { AgentTrace, ApprovalRequest, Citation, PauseDecision, PauseRequest } from './types'
import { credentialText, mcpWork, selectedConnection, connectionRequest, serviceSetupHint } from './mcp'
import { requestService, launchOption, executeService } from './services'
import { directWork } from './initiative'
import { checkIn, preferredName, passName } from './checkin'
import {
  createContext,
  useContext,
  useState,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
} from 'react'
import { conversation, exchangeToSave, updateMessages } from './conversation'
import { appendThinkingStep } from './thinkingTimeline'
import { useWorkspace } from './workspace'
import { standingStyle, explicitMemory, learnFromUser, workingContext, recallContext } from './mind'
import { goalRequest, softwareRequest, type SoftwareRequest } from './intent'
import { useAgent, type Job, type StartOption } from './engine'
import {
  rows,
  clip,
  blankTask,
  blankMemory,
  uid,
  modelName,
  newRecord,
  remove,
  type Toast,
  type Message,
  type Row,
  type Stored,
  type Suggestion,
  type Modal,
  type Memory,
  type Edit,
  type Attachment,
  type Route,
  type Task,
  type SettingsTab,
  type ExecMode,
} from './types'
import {
  agentCommand,
  archiveOp,
  call,
  desktopOp,
  streamReply,
  streamThreadLive,
  resolveApproval,
  requestPause,
  resumePause,
  rollbackFileOp,
  redoFileOp,
  copyText,
  sendSystemNotification,
  pluginOp,
  voiceOp,
  type ThreadLiveState,
  type VoiceControlEvent,
} from './api'
import { localReply, makePrompt } from './assistant'
import { clock, dateKey } from './time'
import { isImageAttachment, readAttachment } from './files'
import { computeContextUsage, contextBudgetForWindow, resolveProviderContextLimit, type ThreadUsageRecord } from './contextUsage'
import { deliverTaskNotification, loadPrefs, savePrefs, type AppPrefs } from './prefs'
import {
  loadPausePolicy,
  savePausePolicy,
  subscribePausePolicy,
  type PausePolicy,
} from './pauseControl'

const THREAD_USAGE_KEY = 'oc:thread-usage'

function loadThreadUsage(): Record<string, ThreadUsageRecord> {
  try {
    const raw = JSON.parse(localStorage.getItem(THREAD_USAGE_KEY) || '{}')
    if (!raw || typeof raw !== 'object') return {}
    const out: Record<string, ThreadUsageRecord> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (
        v &&
        typeof v === 'object' &&
        typeof (v as ThreadUsageRecord).contextTokens === 'number' &&
        (v as ThreadUsageRecord).contextTokens > 0 &&
        typeof (v as ThreadUsageRecord).lastMessageId === 'string' &&
        (v as ThreadUsageRecord).lastMessageId
      ) {
        out[k] = v as ThreadUsageRecord
      }
    }
    return out
  } catch {
    return {}
  }
}

function persistThreadUsage(map: Record<string, ThreadUsageRecord>): Record<string, ThreadUsageRecord> {
  const keys = Object.keys(map)
  const trimmed =
    keys.length > 80 ? Object.fromEntries(keys.slice(-80).map((k) => [k, map[k]])) : map
  try {
    localStorage.setItem(THREAD_USAGE_KEY, JSON.stringify(trimmed))
  } catch {}
  return trimmed
}

export type OperationHudState = {
  kind: 'desktop' | 'voice'
  phase: 'active' | 'waiting' | 'listening'
  title: string
  detail: string
  steps: number
}

const DESKTOP_ACTION_LABELS: Record<string, string> = {
  open: '打开应用',
  open_file: '打开文件',
  move: '移动指针',
  click: '点击屏幕',
  double_click: '双击屏幕',
  right_click: '右键点击',
  drag: '拖拽操作',
  scroll: '滚动页面',
  press: '按键组合',
  type: '输入文字',
  wait: '等待画面',
  copy_region: '复制区域',
  numbers_show: '标注控件编号',
  numbers_click: '按编号点击',
}

function describeDesktopTrace(tc: AgentTrace): string {
  if (tc.name === 'desktop_observe') return '正在截屏观察桌面画面…'
  const rawSteps = (tc.args as { steps?: { action?: string; text?: string }[] } | undefined)?.steps
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return '正在执行桌面操作…'
  const summary = rawSteps
    .slice(0, 3)
    .map((s) => {
      const label = DESKTOP_ACTION_LABELS[String(s?.action || '')] || String(s?.action || '操作')
      const txt = typeof s?.text === 'string' && s.text.trim() ? `「${s.text.trim().slice(0, 14)}」` : ''
      return label + txt
    })
    .join(' → ')
  return `正在执行：${summary}${rawSteps.length > 3 ? ` 等 ${rawSteps.length} 步` : ''}`
}

export type QueuedMessage = {
  id: string
  scope: string
  threadId: string
  text: string
  files: Attachment[]
  at: number
}

export type PluginEntry = {
  id: string
  name: string
  version: string
  description: string
  enabled: boolean
  allowProactiveVoice?: boolean
  allowProactiveDesktop?: boolean
  preferNativeCli?: boolean
  nativeCliAvailable?: boolean
  alwaysApply?: boolean
  voiceStyle?: 'balanced' | 'strict' | 'casual'
  tools: string[]
  whoHears?: string
  voiceMode?: string
  desktopSupported?: boolean
}

function encodePcm16WavBase64(chunks: Int16Array[], rate: number): string {
  let total = 0
  for (const ch of chunks) total += ch.length
  const buf = new ArrayBuffer(44 + total * 2)
  const view = new DataView(buf)
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + total * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, total * 2, true)
  let off = 44
  for (const ch of chunks) {
    for (let i = 0; i < ch.length; i++) {
      view.setInt16(off, ch[i], true)
      off += 2
    }
  }
  const bytes = new Uint8Array(buf)
  let bin = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(bin)
}

export function useController() {
  const [notice, setNotice] = useState<{ text: string; undo?: () => void; label?: string } | null>(null)
  const timer = useRef(0)
  const toast: Toast = useCallback((text, undo, label = '撤销') => {
    clearTimeout(timer.current)
    setNotice({ text, undo, label })
    timer.current = window.setTimeout(() => setNotice(null), undo ? 6500 : 3700)
  }, [])
  const w = useWorkspace(toast)
  const [software, setSoftware] = useState<SoftwareRequest | null>(null)
  const [inboxFirst, setInboxFirst] = useState(false)
  const [screen, setRoute] = useState<Route>(w.room ? 'group' : 'chat')
  const [anchor, setAnchor] = useState<{ message: string } | null>(null)
  const [modal, setModal] = useState<Modal>(null)
  const [menu, setMenu] = useState('')
  const [slim, setSlim] = useState(() => {
    try {
      return localStorage.getItem('oc:sidebar') !== 'expanded'
    } catch {
      return true
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('oc:sidebar', slim ? 'icons' : 'expanded')
    } catch {}
  }, [slim])
  const [mobile, setMobile] = useState(false)
  const [now, setNow] = useState(new Date())
  const [draft, setDraft] = useState('')
  const [citation, setCitation] = useState<Citation | null>(null)
  const drafts = useRef(new Map<string, { text: string; files: Attachment[] }>())
  const meetingDrafts = useRef(new Map<string, string>())
  const [files, setFiles] = useState<Attachment[]>([])
  const [readScope, setReadScope] = useState<string | null>(null)
  const reading = readScope === w.scope
  const [replyStep, setReplyStep] = useState('')
  const [draftReply, setDraftReply] = useState<{
    question: string
    msg: Message
    activeThinkingStep?: number | null
  } | null>(null)
  const [threadUsage, setThreadUsage] = useState<Record<string, ThreadUsageRecord>>(loadThreadUsage)
  const [threadModels, setThreadModels] = useState<Record<string, { provider: string; model: string }>>({})
  const threadModelsRef = useRef<Record<string, { provider: string; model: string }>>({})
  const updateThreadUsage = useCallback(
    (fn: (prev: Record<string, ThreadUsageRecord>) => Record<string, ThreadUsageRecord>) => {
      setThreadUsage((prev) => persistThreadUsage(fn(prev)))
    },
    [],
  )
  const [unreadThreads, setUnreadThreads] = useState<string[]>([])
  const [expandSignal, setExpandSignal] = useState<{
    projectId: string
    scope: string
    at: number
  } | null>(null)
  const pendingNavRef = useRef<{ scope: string; threadId: string } | null>(null)
  const [prefs, setPrefs] = useState<AppPrefs>(loadPrefs)
  const updatePrefs = useCallback((patch: Partial<AppPrefs>) => {
    setPrefs(savePrefs(patch))
  }, [])
  const [pausePolicy, setPausePolicy] = useState<PausePolicy>(loadPausePolicy)
  useEffect(() => subscribePausePolicy(setPausePolicy), [])
  const updatePausePolicy = useCallback((patch: Partial<PausePolicy>) => {
    setPausePolicy(savePausePolicy(patch))
  }, [])
  const activeSessionIdRef = useRef('')
  const abortSaveRef = useRef(false)
  const [pauseRequested, setPauseRequested] = useState(false)
  const [pendingPause, setPendingPause] = useState<PauseRequest | null>(null)
  const [rolledBackSnapshots, setRolledBackSnapshots] = useState<Record<string, boolean>>({})
  const nativeNotify = useCallback(
    (title: string, body: string, silent: boolean) =>
      sendSystemNotification(title, body, silent)
        .then((r) => !!r.ok)
        .catch(() => false),
    [],
  )
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessage[]>([])
  const queuedRef = useRef<QueuedMessage[]>([])
  const steerPendingRef = useRef<{ scope: string; threadId: string; text: string; files: Attachment[] } | null>(null)
  const stoppedManuallyRef = useRef(false)
  const [autoSend, setAutoSend] = useState<{ scope: string; threadId: string; text: string; files: Attachment[] } | null>(null)
  const prevJobsRef = useRef<Map<string, string> | null>(null)
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null)
  const [bgThreadLive, setBgThreadLive] = useState<ThreadLiveState | null>(null)
  const handleApproval = useCallback(
    async (decision: 'approve' | 'approve_session' | 'reject', note = '', overrideId?: string) => {
      const targetId = overrideId ?? pendingApproval?.id
      if (!targetId) return
      try {
        await resolveApproval(targetId, decision, note)
        setPendingApproval((cur) => (cur?.id === targetId ? null : cur))
        setBgThreadLive((cur) =>
          cur && cur.pendingApproval?.id === targetId
            ? { ...cur, status: 'running', pendingApproval: null }
            : cur,
        )
      } catch (e) {
        toast(e instanceof Error ? e.message : '提交审批失败')
      }
    },
    [pendingApproval, toast],
  )
  const [recording, setRecording] = useState(false)
  const [voiceId, setVoiceId] = useState('')
  const [voiceBarOpen, setVoiceBarOpen] = useState(false)
  const [voiceLaunchSignal, setVoiceLaunchSignal] = useState<(VoiceControlEvent & { seq: number }) | null>(null)
  const [desktopHud, setDesktopHud] = useState<OperationHudState | null>(null)
  const [voiceHud, setVoiceHud] = useState<OperationHudState | null>(null)
  const desktopStepRef = useRef(0)
  const operationHud = desktopHud ?? voiceHud
  const [plugins, setPlugins] = useState<PluginEntry[]>([])
  const [sessionPlugins, setSessionPlugins] = useState<Record<string, Record<string, boolean>>>({})
  const [dragging, setDragging] = useState(false)
  const [agendaDay, setAgendaDay] = useState(dateKey())
  const [memTab, setMemTab] = useState<'memories' | 'documents'>('memories')
  const [artifactsOpen, setArtifactsOpen] = useState(false)
  const [artifactFocusId, setArtifactFocusId] = useState('')
  const [artifactFocusReq, setArtifactFocusReq] = useState<{
    id: string
    preview?: boolean
    fullscreen?: boolean
  } | null>(null)
  const openArtifacts = useCallback(
    (id?: string, opts?: { preview?: boolean; fullscreen?: boolean }) => {
      if (id) {
        setArtifactFocusId(id)
        setArtifactFocusReq({ id, preview: opts?.preview, fullscreen: opts?.fullscreen })
      }
      setArtifactsOpen(true)
    },
    [],
  )
  const closeArtifacts = useCallback(() => setArtifactsOpen(false), [])
  const toggleArtifacts = useCallback(() => setArtifactsOpen((v) => !v), [])
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const session = useRef<AbortController | null>(null)
  const voiceCancel = useRef<((discard?: boolean) => void) | null>(null)
  const voicePendingStop = useRef(false)
  const ag = useAgent(
    w.screen === 'ready',
    !!w.status?.sync.address,
    toast,
    () => void w.refresh(),
    w.scope,
  )
  // A transition can create an archive, a reminder or a new chat receipt.
  // Pull the delta promptly without re-fetching every time a progress counter changes.
  const chatJobs = ag.board.jobs
    .filter((j) => j.inChat)
    .map((j) => j.id + '/' + j.status + '/' + !!j.handoff)
    .sort()
    .join(',')
  const previousJobs = useRef('')
  useEffect(() => {
    if (!chatJobs && !previousJobs.current) return
    previousJobs.current = chatJobs
    let active = true
    void (async () => {
      if (ag.remote)
        try {
          await call('sync', {})
        } catch {
          return
        }
      if (active) void w.refresh()
    })()
    return () => {
      active = false
    }
  }, [chatJobs, ag.remote, w.refresh])
  const profile = w.profile
  const refreshPlugins = useCallback(async () => {
    try {
      const res = await pluginOp<{ plugins?: PluginEntry[] }>({ op: 'list' })
      setPlugins(res.plugins || [])
    } catch {}
  }, [])
  useEffect(() => {
    if (w.screen !== 'ready') return
    void refreshPlugins()
  }, [w.screen, refreshPlugins])
  const isPluginEnabled = useCallback(
    (pluginId: string) => {
      const globalMeta = plugins.find((p) => p.id === pluginId)
      if (globalMeta && !globalMeta.enabled) return false
      const sessMap = sessionPlugins[draftKey(w.scope, w.threadId)]
      if (sessMap && pluginId in sessMap) return !!sessMap[pluginId]
      const profMap = profile.plugins
      if (profMap && pluginId in profMap) return !!profMap[pluginId]
      return true
    },
    [plugins, sessionPlugins, w.scope, w.threadId, profile.plugins],
  )
  const toggleSessionPlugin = useCallback(
    (pluginId: string) => {
      const globalMeta = plugins.find((p) => p.id === pluginId)
      if (globalMeta && !globalMeta.enabled) {
        toast('该插件已在全局关闭，请先在「设置 → 插件与语音」开启', () => settings('voice'), '去开启')
        return
      }
      const key = draftKey(w.scope, w.threadId)
      const nextVal = !isPluginEnabled(pluginId)
      setSessionPlugins((prev) => ({
        ...prev,
        [key]: { ...(prev[key] ?? {}), [pluginId]: nextVal },
      }))
      toast(nextVal ? `已为当前会话开启「${globalMeta?.name ?? pluginId}」` : `已为当前会话关闭「${globalMeta?.name ?? pluginId}」`)
    },
    [plugins, w.scope, w.threadId, isPluginEnabled, toast],
  )
  const openVoicePlugin = useCallback(
    (opts?: Partial<VoiceControlEvent>) => {
      const globalMeta = plugins.find((p) => p.id === 'desktop-voice')
      if (globalMeta && !globalMeta.enabled) {
        toast('请先在「设置 → 插件与语音」启用电脑操作与实时语音插件', () => settings('voice'), '去设置')
        return
      }
      setVoiceBarOpen(true)
      setVoiceLaunchSignal({
        action: 'open',
        autoListen: opts?.autoListen ?? false,
        mode: opts?.mode,
        scope: opts?.scope ?? w.scope,
        threadId: opts?.threadId ?? w.threadId,
        assistantName: opts?.assistantName ?? profile.name,
        reason: opts?.reason,
        initialCommand: opts?.initialCommand,
        seq: Date.now() + Math.floor(Math.random() * 1000),
      })
    },
    [plugins, w.scope, w.threadId, profile.name, toast],
  )
  const { chat, owners } = useMemo(
    () => conversation(w.turns, w.legacy, w.history, w.threadId),
    [w.turns, w.legacy, w.history, w.threadId],
  )
  const route: Route = screen === 'group' && !w.group ? 'chat' : screen
  const [dismissed, setDismissed] = useState('')
  const note = useMemo(
    () => checkIn(now, profile, w.tasks, ag.board.jobs, chat.messages.at(-1)),
    [now, profile, w.tasks, ag.board.jobs, chat.messages],
  )
  const greetingNote = note && note.key !== dismissed && !draftReply ? note : null
  const dismissNote = () => setDismissed(note?.key ?? '')
  const focus = useCallback(() => window.requestAnimationFrame(() => area.current?.focus()), [])
  const settings = (tab: SettingsTab = 'model', service?: string) => {
    setMenu('')
    setMobile(false)
    setModal({ type: 'settings', tab, service })
  }
  const show = (screen: Route) => {
    setMenu('')
    setMobile(false)
    setModal(null)
    setRoute(screen)
    setSoftware(null)
    setInboxFirst(false)
    ag.setForm(null)
    ag.setOutput(null)
    setVisit('')
    if (screen !== 'job' && screen !== 'browser') ag.open('')
    setAnchor(null)
  }
  const openInbox = () => {
    show('apps')
    setInboxFirst(true)
  }
  const openSoftware = (request: SoftwareRequest = {}) => {
    show('apps')
    setSoftware(request)
  }
  const company = (
    sub: 'assistant' | 'group' | 'project' | 'list' | 'shared' | 'common' | 'archive' = 'list',
    edit?: string,
    projectId?: string,
    groupKind?: 'project' | 'collective',
  ) => {
    setMenu('')
    setMobile(false)
    setModal({ type: 'company', sub, edit, projectId, groupKind })
  }
  const draftKey = (scope: string, tid: string) => scope + '::' + tid
  const openAssistantThread = (targetScope: string, tid: string) => {
    if (session.current || reading) {
      toast('请等当前回复完成或先停止生成')
      return false
    }
    drafts.current.set(draftKey(w.scope, w.threadId), { text: draft, files })
    const restore = drafts.current.get(draftKey(targetScope, tid))
    setDraft(restore?.text || '')
    setFiles(restore?.files || [])
    if (tid) setUnreadThreads((prev) => prev.filter((id) => id !== tid))
    w.chooseThreadFor(targetScope, tid)
    if (targetScope !== w.scope) {
      if (ag.pending) {
        toast('请等当前操作完成后切换助理')
        return false
      }
      w.chooseMember(targetScope)
      voiceCancel.current?.(true)
      setVoiceId('')
      if ('speechSynthesis' in window) speechSynthesis.cancel()
      setNotice(null)
      setDragging(false)
    } else if (w.room) {
      w.chooseGroup('')
    }
    setDismissed('')
    setCitation(null)
    setAnchor(null)
    if (route !== 'chat') show('chat')
    focus()
    return true
  }
  const switchThread = (tid: string) => openAssistantThread(w.scope, tid)
  const openGroupTaskThread = async (targetScope: string, tid: string, questionId?: string) => {
    if (!w.inspect(tid)) await w.refresh()
    const ownerMember = w.activePeople.find((p) => p.id === targetScope)
    setExpandSignal({
      projectId: ownerMember?.profile.projectId ?? '',
      scope: targetScope,
      at: Date.now(),
    })
    const opened = openAssistantThread(targetScope, tid)
    if (
      opened &&
      questionId &&
      !(bgThreadLive && bgThreadLive.threadId === tid && bgThreadLive.questionId === questionId)
    ) {
      setAnchor({ message: questionId })
    }
    return opened
  }
  const stopGroupTask = async (groupId: string, roundId: string, taskId: string) => {
    try {
      await agentCommand(
        { action: 'discussion-stop-tasks', discussion: { group: groupId, round: roundId, taskId } },
        ag.remote,
      )
      toast('已发送停止任务指令')
      void w.refresh()
    } catch (e) {
      toast(e instanceof Error ? e.message : '停止任务失败')
    }
  }
  const createThread = async (title: string, summary = '', targetScope = w.scope) => {
    if (session.current || reading) {
      toast('请等当前回复完成或先停止生成')
      return ''
    }
    const clean = title.trim().slice(0, 80)
    if (!clean) return ''
    const ts = Date.now()
    const tid = uid('thread')
    const ok = await w.rawCommit({
      id: tid,
      kind: 'thread',
      scope: targetScope,
      expected: '',
      data: {
        title: clean,
        summary: summary.trim().slice(0, 400),
        status: 'active',
        origin: 'user',
        created: ts,
        updated: ts,
      },
    })
    if (ok) {
      openAssistantThread(targetScope, tid)
      toast('已开启新对话「' + clean + '」')
      return tid
    }
    return ''
  }
  const restoreThread = async (tid: string, targetScope = w.scope, openAfter = false) => {
    const rec = rows(w.all, 'thread').find((r) => r.id === tid && (r.scope ?? '') === targetScope)
    if (!rec) return false
    const owner = w.people.find((p) => p.id === targetScope)
    if (owner?.profile.archived) {
      toast('所属助理「' + owner.profile.name + '」已归档，请先恢复该助理')
      return false
    }
    const ok = await w.rawCommit({
      id: tid,
      kind: 'thread',
      scope: targetScope,
      expected: rec.version,
      data: { ...rec.data, status: 'active', updated: Date.now() },
    })
    if (ok) {
      if (openAfter) {
        setModal(null)
        openAssistantThread(targetScope, tid)
      }
      toast('已恢复会话「' + rec.data.title + '」')
      return true
    }
    return false
  }
  const archiveThread = async (tid: string, targetScope = w.scope) => {
    if ((session.current || reading) && targetScope === w.scope && w.threadId === tid) {
      toast('请等当前回复完成或先停止生成')
      return
    }
    const rec = rows(w.all, 'thread').find((r) => r.id === tid && (r.scope ?? '') === targetScope)
    if (!rec) return
    const ok = await w.rawCommit({
      id: tid,
      kind: 'thread',
      scope: targetScope,
      expected: rec.version,
      data: { ...rec.data, status: 'archived', updated: Date.now() },
    })
    if (ok) {
      if (targetScope === w.scope && w.threadId === tid) w.chooseThread('')
      setUnreadThreads((prev) => prev.filter((id) => id !== tid))
      toast('已归档会话「' + rec.data.title + '」', () => void restoreThread(tid, targetScope), '撤销')
    }
  }
  const archiveMainThread = async (targetScope = w.scope) => {
    if ((session.current || reading) && targetScope === w.scope && w.threadId === '') {
      toast('请等当前回复完成或先停止生成')
      return false
    }
    const mainTurns = projectMember(w.all, targetScope)
      .turns.filter((tr) => !(tr.data.threadId ?? ''))
      .sort((a, b) => a.at - b.at)
    if (!mainTurns.length) {
      toast('当前助理会话暂无可归档的消息')
      return false
    }
    const firstMsg = mainTurns[0].data.messages[0]?.text || ''
    const lastTurnMsgs = mainTurns[mainTurns.length - 1].data.messages
    const lastMsg = lastTurnMsgs[lastTurnMsgs.length - 1]?.text || firstMsg
    const title = clip(firstMsg.replace(/\s+/g, ' ').trim(), 24) || '助理会话归档'
    const summary = clip(lastMsg.replace(/\s+/g, ' ').trim(), 160)
    const tid = uid('thread')
    const ts = Date.now()
    const edits: Edit[] = [
      {
        id: tid,
        kind: 'thread',
        scope: targetScope,
        expected: '',
        data: { title, summary, status: 'archived', origin: 'user', created: mainTurns[0].at || ts, updated: ts },
      },
      ...mainTurns.map((tr) => ({
        id: tr.id,
        kind: 'turn' as const,
        scope: targetScope,
        expected: tr.version,
        data: { ...tr.data, threadId: tid },
      })),
    ]
    const ok = await w.rawCommit(...edits)
    if (ok) {
      drafts.current.delete(draftKey(targetScope, ''))
      updateThreadUsage((prev) => {
        const key = draftKey(targetScope, '')
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
      if (targetScope === w.scope && w.threadId === '') {
        setDraft('')
        setFiles([])
      }
      toast('已将当前助理会话归档至「' + title + '」', () => company('archive'), '查看归档')
      return true
    }
    return false
  }
  const deleteArchivedThread = (
    tid: string,
    targetScope = w.scope,
    opts?: { returnToArchive?: boolean },
  ) => {
    const rec = rows(w.all, 'thread').find((r) => r.id === tid && (r.scope ?? '') === targetScope)
    if (!rec || rec.data.status !== 'archived') return
    setModal({
      type: 'confirm',
      danger: true,
      title: '彻底删除已归档会话',
      body: '确定彻底删除会话「' + rec.data.title + '」及其全部消息记录吗？此操作不可撤销。',
      ok: '彻底删除',
      onCancel: opts?.returnToArchive ? () => company('archive') : undefined,
      run: () => {
        void (async () => {
          try {
            const res = await archiveOp<{ ok: boolean; items: Stored[] }>({
              target: 'thread',
              scope: targetScope,
              threadId: tid,
            })
            if (Array.isArray(res.items)) w.receiveMany(res.items)
            setUnreadThreads((prev) => prev.filter((id) => id !== tid))
            drafts.current.delete(draftKey(targetScope, tid))
            updateThreadUsage((prev) => {
              const key = draftKey(targetScope, tid)
              if (!(key in prev)) return prev
              const next = { ...prev }
              delete next[key]
              return next
            })
            toast('已彻底删除会话「' + rec.data.title + '」')
            if (opts?.returnToArchive) company('archive')
          } catch (e) {
            toast(e instanceof Error ? e.message : '彻底删除会话失败')
            if (opts?.returnToArchive) company('archive')
          }
        })()
      },
    })
  }
  const restoreAssistant = async (targetScope: string, switchTo = false) => {
    const person = w.people.find((p) => p.id === targetScope && p.profile.archived)
    if (!person) return false
    const ok = await w.rawCommit({
      id: 'profile_' + targetScope,
      kind: 'profile',
      scope: targetScope,
      expected: person.version,
      data: { ...person.profile, archived: false },
    })
    if (ok) {
      if (switchTo) switchDesk(targetScope)
      toast('已恢复助理「' + person.profile.name + '」')
      return true
    }
    return false
  }
  const archiveAssistant = (targetScope: string, opts?: { onDone?: () => void }) => {
    if (!targetScope) {
      toast('默认主助理不可归档')
      return
    }
    if ((session.current || reading || ag.pending) && targetScope === w.scope) {
      toast('请等当前操作完成后再归档助理')
      return
    }
    const person = w.people.find((p) => p.id === targetScope && !p.profile.archived)
    if (!person) return
    const room = w.openGroups.find((r) => r.data.members.includes(targetScope))
    if (room) {
      toast('请先在「' + room.data.name + '」中移除这位助理，或先归档该群')
      return
    }
    setModal({
      type: 'confirm',
      title: '归档助理「' + person.profile.name + '」',
      body: '归档后该助理将从侧栏隐藏，定时任务暂停；其会话、记忆和资料会保留在归档中心，可随时恢复或彻底删除。',
      ok: '归档',
      run: () => {
        void (async () => {
          const ok = await w.rawCommit({
            id: 'profile_' + targetScope,
            kind: 'profile',
            scope: targetScope,
            expected: person.version,
            data: { ...person.profile, archived: true },
          })
          if (ok) {
            if (targetScope === w.scope) switchDesk('')
            toast('已归档助理「' + person.profile.name + '」', () => void restoreAssistant(targetScope), '撤销')
            opts?.onDone?.()
          }
        })()
      },
    })
  }
  const deleteArchivedAssistant = (targetScope: string, opts?: { returnToArchive?: boolean }) => {
    if (!targetScope) {
      toast('默认主助理不可删除')
      return
    }
    const person = w.people.find((p) => p.id === targetScope && p.profile.archived)
    if (!person) return
    const room = w.openGroups.find((r) => r.data.members.includes(targetScope))
    if (room) {
      toast('请先在「' + room.data.name + '」中移除这位助理，或先归档该群')
      return
    }
    setModal({
      type: 'confirm',
      danger: true,
      title: '彻底删除已归档助理',
      body: '确定彻底删除助理「' + person.profile.name + '」吗？将永久清除其全部会话、记忆、灵魂、待办、私有文档、定时任务与执行快照，此操作不可撤销。',
      ok: '彻底删除',
      onCancel: opts?.returnToArchive ? () => company('archive') : undefined,
      run: () => {
        void (async () => {
          try {
            const res = await archiveOp<{ ok: boolean; items: Stored[] }>({
              target: 'assistant',
              scope: targetScope,
            })
            if (Array.isArray(res.items)) w.receiveMany(res.items)
            void ag.refresh('')
            toast('已彻底删除助理「' + person.profile.name + '」')
            if (opts?.returnToArchive) company('archive')
          } catch (e) {
            toast(e instanceof Error ? e.message : '彻底删除助理失败')
            if (opts?.returnToArchive) company('archive')
          }
        })()
      },
    })
  }
  const restoreGroup = async (groupId: string, switchTo = false) => {
    const room = w.groups.find((g) => g.id === groupId && g.data.archived)
    if (!room) return false
    if (w.openGroups.some((g) => g.id !== groupId && g.data.name === room.data.name)) {
      toast('已存在同名活跃群聊「' + room.data.name + '」，请先改名后再恢复')
      company('group', groupId)
      return false
    }
    const activeMembers = room.data.members.filter((id) => w.activePeople.some((p) => p.id === id))
    const scopedMembers =
      room.data.kind === 'project'
        ? activeMembers.filter(
            (id) =>
              (w.activePeople.find((p) => p.id === id)?.profile.projectId ?? '') ===
              (room.data.projectId ?? ''),
          )
        : activeMembers
    if (scopedMembers.length < 2) {
      toast('原群活跃成员不足 2 位，请在编辑中调整成员后恢复')
      company('group', groupId)
      return false
    }
    const latest = w.inspect(groupId)
    const ok = await w.rawCommit({
      id: groupId,
      kind: 'group',
      scope: groupId,
      expected: latest?.version ?? room.version,
      data: { ...room.data, members: scopedMembers, archived: false },
    })
    if (ok) {
      if (switchTo) switchDesk(groupId, true)
      toast('已恢复群聊「' + room.data.name + '」')
      return true
    }
    return false
  }
  const archiveGroup = (groupId: string, opts?: { onDone?: () => void }) => {
    const room = w.groups.find((g) => g.id === groupId && !g.data.archived)
    if (!room) return
    if (w.status?.activeTaskThreads?.some((t) => t.groupId === groupId)) {
      toast('该群聊仍有执行中的任务，请先停止后再归档')
      return
    }
    setModal({
      type: 'confirm',
      title: '归档群聊「' + room.data.name + '」',
      body: '归档后该群聊将从侧栏隐藏，讨论记录会保留在归档中心，可随时恢复或彻底删除。',
      ok: '归档',
      run: () => {
        void (async () => {
          const latest = w.inspect(groupId)
          const base =
            latest && latest.kind === 'group' && latest.data
              ? (latest.data as typeof room.data)
              : room.data
          const ok = await w.rawCommit({
            id: groupId,
            kind: 'group',
            scope: groupId,
            expected: latest?.version ?? room.version,
            data: { ...base, archived: true },
          })
          if (ok) {
            meetingDrafts.current.delete(groupId)
            if (w.room === groupId) {
              w.chooseGroup('')
              if (route === 'group') show('chat')
              focus()
            }
            toast('已归档群聊「' + room.data.name + '」', () => void restoreGroup(groupId), '撤销')
            opts?.onDone?.()
          }
        })()
      },
    })
  }
  const deleteArchivedGroup = (groupId: string, opts?: { returnToArchive?: boolean }) => {
    const room = w.groups.find((g) => g.id === groupId && g.data.archived)
    if (!room) return
    setModal({
      type: 'confirm',
      danger: true,
      title: '彻底删除已归档群聊',
      body: '确定彻底删除群聊「' + room.data.name + '」及其全部讨论记录吗？此操作不可撤销。',
      ok: '彻底删除',
      onCancel: opts?.returnToArchive ? () => company('archive') : undefined,
      run: () => {
        void (async () => {
          try {
            const res = await archiveOp<{ ok: boolean; items: Stored[] }>({
              target: 'group',
              groupId,
            })
            if (Array.isArray(res.items)) w.receiveMany(res.items)
            meetingDrafts.current.delete(groupId)
            if (w.room === groupId) w.chooseGroup('')
            toast('已彻底删除群聊「' + room.data.name + '」')
            if (opts?.returnToArchive) company('archive')
          } catch (e) {
            toast(e instanceof Error ? e.message : '彻底删除群聊失败')
            if (opts?.returnToArchive) company('archive')
          }
        })()
      },
    })
  }
  const curThreadKey = draftKey(w.scope, w.threadId)
  const curThreadRec = w.threadId ? w.threads.find((t) => t.id === w.threadId) : undefined
  const activeModelId =
    threadModels[curThreadKey]?.model ||
    curThreadRec?.data.model ||
    profile.model ||
    w.status?.activeModel ||
    ''
  const activeProviderId =
    threadModels[curThreadKey]?.provider ||
    curThreadRec?.data.provider ||
    profile.provider ||
    w.status?.activeProvider ||
    ''
  const switchConversationModel = async (pid: string, model: string) => {
    const cleanPid = pid.trim()
    const cleanModel = model.trim()
    if (!cleanPid || !cleanModel) return false
    const key = draftKey(w.scope, w.threadId)
    threadModelsRef.current = { ...threadModelsRef.current, [key]: { provider: cleanPid, model: cleanModel } }
    setThreadModels(threadModelsRef.current)
    let ok = false
    if (w.threadId) {
      const rec = w.threads.find((t) => t.id === w.threadId)
      if (rec) {
        const latest = w.inspect(rec.id)
        const base =
          latest && latest.kind === 'thread' && latest.data
            ? (latest.data as typeof rec.data)
            : rec.data
        ok = await w.rawCommit({
          id: rec.id,
          kind: 'thread',
          scope: w.scope,
          expected: latest?.version ?? rec.version,
          data: { ...base, provider: cleanPid, model: cleanModel },
        })
      }
    } else {
      ok = await w.saveProfile({ provider: cleanPid, model: cleanModel })
    }
    if (ok) {
      toast('已切换模型：' + cleanModel + '（保留当前对话上下文）')
    } else {
      const next = { ...threadModelsRef.current }
      delete next[key]
      threadModelsRef.current = next
      setThreadModels(next)
    }
    return ok
  }
  const setExecMode = async (mode: ExecMode) => {
    const ok = await w.saveProfile({ execMode: mode, agent: mode !== 'ask' })
    if (ok) {
      const label =
        mode === 'plan'
          ? '先规划（只读）'
          : mode === 'yolo'
            ? '全自动（免审批）'
            : mode === 'ask'
              ? '仅问答'
              : '自主执行'
      toast('已切换为「' + label + '」模式')
    }
    return ok
  }
  const switchDesk = (id: string, group = false) => {
    if (session.current || reading || ag.pending) {
      toast('请等当前回复完成或先停止生成')
      return false
    }
    if (!group) {
      drafts.current.set(w.scope, { text: draft, files })
      const restore = drafts.current.get(id)
      setDraft(restore?.text || '')
      setFiles(restore?.files || [])
      w.chooseMember(id)
    } else w.chooseGroup(id)
    voiceCancel.current?.(true)
    setVoiceId('')
    if ('speechSynthesis' in window) speechSynthesis.cancel()
    setNotice(null)
    setDismissed('')
    setCitation(null)
    setDragging(false)
    show(group ? 'group' : 'chat')
    focus()
    return true
  }
  const talk = () => {
    if (w.room) w.chooseGroup('')
    show('chat')
    focus()
  }
  const cite = (hint?: { scope?: string; kind?: Citation['kind'] }) => {
    setMenu('')
    setModal({ type: 'cite', ...hint, target: route === 'group' ? w.group?.id : undefined })
  }
  useEffect(() => {
    document.title = (w.group && route === 'group' ? w.group.data.name : profile.name) + ' · 灵核'
  }, [profile.name, w.group, route])
  const previousScope = useRef(w.scope)
  useLayoutEffect(() => {
    if (previousScope.current === w.scope) return
    previousScope.current = w.scope
    // Another paired device can archive the open assistant. Never allow a
    // delayed response, file import or open editor to land in its successor.
    voiceCancel.current?.(true)
    session.current?.abort()
    setDraftReply(null)
    setReplyStep('')
    setModal(null)
    setNotice(null)
    setMenu('')
    setSoftware(null)
    setVisit('')
    setAnchor(null)
    setCitation(null)
    setDraft(drafts.current.get(w.scope)?.text ?? '')
    setFiles(drafts.current.get(w.scope)?.files ?? [])
  }, [w.scope])
  const locate = (message: string) => {
    show('chat')
    setAnchor({ message })
  }
  const openBrowser = (id = '', first?: Job) => {
    show('browser')
    ag.open(id, first)
  }
  const [visit, setVisit] = useState<string>('')
  const visitPage = (url: string) => {
    openBrowser()
    setVisit(url)
  }
  const browse = () => {
    if (route === 'browser') {
      talk()
      return
    }
    const watching = ag.board.jobs.find(
      (j) => j.browsing && (j.handoff || j.status === 'running' || j.status === 'queued'),
    )
    openBrowser(watching?.id)
  }
  const browseFor = (targetScope: string) => {
    if (targetScope === w.scope) {
      browse()
      return
    }
    if (session.current || reading || ag.pending) {
      toast('请等当前操作完成后切换助理')
      return
    }
    w.chooseMember(targetScope)
    openBrowser()
  }
  const guide = () => {
    setMobile(false)
    setModal({ type: 'guide' })
  }
  const tasks = (date = dateKey()) => {
    setAgendaDay(date)
    show('tasks')
  }
  const memories = (docs = false) => {
    setMemTab(docs ? 'documents' : 'memories')
    settings(docs ? 'library' : 'soul')
  }
  const openJob = (id: string) => {
    show('job')
    ag.open(id)
  }
  const jobs = (routine = false) => {
    ag.setTab(routine ? 'routines' : 'jobs')
    show('agent')
  }
  const openAgent = (o: StartOption) => {
    setMobile(false)
    setMenu('')
    setModal(null)
    ag.setForm(o)
  }
  // A host write may complete after the user has started a new draft.
  // Acknowledge only the text, files and one-shot citation we submitted.
  const clearSubmitted = (includeCitation: boolean) => {
    if (previousScope.current !== w.scope) return
    setDraft((value) => (value === draft ? '' : value))
    setFiles((value) => value.filter((file) => !files.includes(file)))
    if (includeCitation) setCitation((value) => (value === citation ? null : value))
  }
  const runJob = (body: Record<string, unknown>) => {
    const targetScope = typeof body.scope === 'string' ? body.scope : w.scope
    return ag.execute<Job>(body, (j) => {
      let refresh: Promise<void> | undefined
      if (targetScope !== w.scope) {
        const targetName =
          w.activePeople.find((p) => p.id === targetScope)?.profile.name ?? '助理'
        ag.setForm(null)
        w.chooseMember(targetScope)
        jobs(false)
        toast('已交给助理「' + targetName + '」处理')
      } else if (j.mode === 'browse' && !j.inChat) openBrowser(j.id, j)
      else if (j.inChat && body.action === 'start') {
        talk()
        void w.refresh()
        refresh = ag.refresh('')
      } else openJob(j.id)
      if (body.action === 'start' && route === 'chat' && (!j.work.mcp || j.inChat)) {
        clearSubmitted(false)
      }
      return refresh
    })
  }
  const editTask = (t = blankTask, id?: string) => {
    setMenu('')
    setModal({ type: 'task', value: t, id })
  }
  const editMemory = (m = blankMemory, id?: string, targetScope = w.scope) => {
    setMenu('')
    setModal({
      type: 'memory',
      value: m,
      id,
      scope: targetScope,
      back: modal?.type === 'settings' ? modal.tab : undefined,
    })
  }
  const copy = async (text: string) => {
    try {
      await copyText(text)
      toast('已复制到剪贴板')
    } catch {
      toast('复制失败，请手动选择文字')
    }
  }
  const removeRow = async (item: Row, msg = '已删除') => {
    if (await w.commit(remove(item))) {
      const restored = { ...item, expected: w.lookup(item.id)?.version }
      toast(msg, async () => {
        if (await w.commit(restored)) toast('已撤销')
      })
    }
  }
  function removeExchange(message: Message) {
    const row = owners.get(message.id)
    if (!row || session.current) return
    const i = row.data.messages.findIndex((m) => m.id === message.id)
    if (i < 0) return
    const count = row.data.messages[i + 1]?.role === 'assistant' ? 2 : 1
    const remaining = row.data.messages.filter((_, k) => k < i || k >= i + count)
    setModal({
      type: 'confirm',
      title: message.notice ? '移除这条提醒' : '移除这轮消息',
      body: message.notice
        ? '只移除这条提醒，原来的任务和日程会保留。'
        : '移除这条消息和相应的回复。单独保存的待办、记忆、收藏与任务仍会保留。',
      ok: '移除',
      danger: true,
      run: async () => {
        if (row.kind === 'turn') return removeRow(row, '已移除这轮消息')
        if (await w.commit(updateMessages(row, remaining)))
          toast('已移除这轮消息', () => void w.commit({ ...row, expected: w.lookup(row.id)?.version }))
      },
    })
  }
  const toggleTask = async (t: Row<'task'>) => {
    const value = { ...t.data, done: !t.data.done, completedAt: t.data.done ? undefined : Date.now() }
    if (await w.commit({ ...t, data: value, expected: t.version })) {
      const ver = w.lookup(t.id)?.version
      toast(t.data.done ? '已移回待办' : '已完成一项待办', () => void w.commit({ ...t, expected: ver }))
    }
  }
  const addFiles = async (list: ArrayLike<File>, library = false, targetProjectId?: string) => {
    if (!list.length || reading) return
    if (list.length + (library ? 0 : files.length) > (library ? 10 : 5)) {
      toast(library ? '请一次添加不超过 10 份资料' : '每条消息最多添加 5 个文件')
      return
    }
    setReadScope(w.scope)
    setMenu('')
    try {
      const selected: Attachment[] = []
      for (const file of Array.from(list)) selected.push(await readAttachment(file))
      if (previousScope.current !== w.scope) return
      if (library) {
        const docOnly = selected.filter((f) => !isImageAttachment(f))
        if (docOnly.length < selected.length) {
          toast('资料库仅支持文本文档，图片请直接在对话中上传或粘贴')
        }
        if (!docOnly.length) return
        const destPid = targetProjectId ?? (w.profile.projectId ?? '')
        const destLabel = destPid === SHARED_LIBRARY ? '跨项目共享' : w.projectName(destPid)
        const existingDocs = documentsForProject(w.all, w.people, destPid, false)
        const additions = docOnly.filter(
          (f) => !existingDocs.some((r) => r.data.name === f.name && r.data.text === f.content),
        )
        if (!additions.length) {
          toast(`「${destLabel}」资料库已包含这些内容`)
          return
        }
        if (
          await w.rawCommit(
            ...additions.map((f) => {
              const data: {
                text: string
                name: string
                active: boolean
                clipped?: boolean
                projectId?: string
              } = { text: f.content, name: f.name, active: true, clipped: f.clipped }
              if (destPid !== SHARED_LIBRARY) data.projectId = destPid
              return { ...newRecord('document', data), scope: 'shared' }
            }),
          )
        )
          toast(`已保存 ${additions.length} 份资料到「${destLabel}」`)
      } else {
        const combined = [...files, ...selected]
        const textLen = combined
          .filter((f) => !isImageAttachment(f))
          .reduce((n, f) => n + f.content.length, 0)
        const imgLen = combined
          .filter(isImageAttachment)
          .reduce((n, f) => n + (f.dataUrl?.length ?? 0), 0)
        if (textLen > 120000) {
          toast('附件文字总计超过 12 万字，请分开发送')
          return
        }
        if (imgLen > 1_400_000) {
          toast('附带图片总体积过大，请减少图片数量或分开发送')
          return
        }
        setFiles((old) => [...old, ...selected])
        focus()
      }
      if (selected.some((f) => f.clipped)) toast('长文件已截取前 10 万字或前 180 页，请核对预览')
    } catch (e) {
      toast(e instanceof Error ? e.message : '文件读取失败')
    } finally {
      setReadScope((owner) => (owner === w.scope ? null : owner))
    }
  }
  function speak(id: string, text: string) {
    if (!('speechSynthesis' in window)) {
      toast('此设备不支持朗读')
      return
    }
    speechSynthesis.cancel()
    if (voiceId === id) {
      setVoiceId('')
      return
    }
    const utterance = new SpeechSynthesisUtterance(text.replace(/[#*`>~]/g, ''))
    utterance.lang = 'zh-CN'
    utterance.onend = () => setVoiceId('')
    utterance.onerror = () => setVoiceId('')
    setVoiceId(id)
    speechSynthesis.speak(utterance)
  }
  async function dictate() {
    if (recording) {
      if (voiceCancel.current) voiceCancel.current(false)
      else voicePendingStop.current = true
      return
    }
    area.current?.focus()
    voicePendingStop.current = false
    setRecording(true)
    const targetScope = w.scope
    let stopped = false

    const applyTranscript = (raw: string) => {
      const clean = raw.trim()
      if (!clean) {
        toast('未识别到清晰语音，请靠近麦克风重试')
        return
      }
      if (previousScope.current === targetScope) {
        setDraft((v) => (v ? `${v}${v.endsWith(' ') ? '' : ' '}${clean}` : clean))
      }
      focus()
    }

    const startBrowserCapture = async (): Promise<((discard?: boolean) => void) | null> => {
      if (!navigator.mediaDevices?.getUserMedia) return null
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      const rate = 16000
      const audioCtx = new AudioContext({ sampleRate: rate })
      const src = audioCtx.createMediaStreamSource(stream)
      const chunks: Int16Array[] = []
      let totalSamples = 0
      const maxSamples = rate * 45
      let node: AudioNode

      const pushPcm = (pcm: Int16Array) => {
        if (stopped || totalSamples >= maxSamples) return
        const remain = maxSamples - totalSamples
        const kept = pcm.length <= remain ? pcm : pcm.subarray(0, remain)
        chunks.push(kept)
        totalSamples += kept.length
      }

      if (audioCtx.audioWorklet) {
        try {
          await audioCtx.audioWorklet.addModule('/pcm-worklet.js')
          const worklet = new AudioWorkletNode(audioCtx, 'pcm')
          worklet.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
            pushPcm(new Int16Array(ev.data))
          }
          src.connect(worklet)
          node = worklet
        } catch {
          const proc = audioCtx.createScriptProcessor(2048, 1, 1)
          proc.onaudioprocess = (ev) => {
            const input = ev.inputBuffer.getChannelData(0)
            const pcm = new Int16Array(input.length)
            for (let i = 0; i < input.length; i++) {
              pcm[i] = Math.max(-1, Math.min(1, input[i])) * 32767
            }
            pushPcm(pcm)
          }
          src.connect(proc)
          proc.connect(audioCtx.destination)
          node = proc
        }
      } else {
        const proc = audioCtx.createScriptProcessor(2048, 1, 1)
        proc.onaudioprocess = (ev) => {
          const input = ev.inputBuffer.getChannelData(0)
          const pcm = new Int16Array(input.length)
          for (let i = 0; i < input.length; i++) {
            pcm[i] = Math.max(-1, Math.min(1, input[i])) * 32767
          }
          pushPcm(pcm)
        }
        src.connect(proc)
        proc.connect(audioCtx.destination)
        node = proc
      }

      toast('正在语音输入，说完再次点击麦克风识别')
      return (discard = false) => {
        if (stopped) return
        stopped = true
        if (voiceCancel.current === cancel) voiceCancel.current = null
        try {
          node.disconnect()
        } catch {}
        void audioCtx.close().catch(() => {})
        stream.getTracks().forEach((t) => t.stop())
        setRecording(false)
        if (discard || !chunks.length) return
        toast('正在识别语音…')
        const wavBase64 = encodePcm16WavBase64(chunks, audioCtx.sampleRate || rate)
        void voiceOp<{ ok?: boolean; text?: string }>({ op: 'transcribe', wavBase64 })
          .then((res) => applyTranscript(String(res.text || '')))
          .catch((e) => {
            toast(e instanceof Error ? e.message : '语音识别失败', () => settings('voice'), '语音设置')
          })
      }
    }

    let cancel: ((discard?: boolean) => void) | null = null
    try {
      cancel = await startBrowserCapture()
    } catch {
      cancel = null
    }

    if (cancel) {
      voiceCancel.current = cancel
      if (voicePendingStop.current) {
        voicePendingStop.current = false
        cancel(false)
      }
      return
    }

    try {
      await voiceOp<{ ok?: boolean }>({ op: 'record_start', sampleRate: 16000 })
      toast('正在通过本机麦克风听写，说完再次点击识别')
      const hostCancel = (discard = false) => {
        if (stopped) return
        stopped = true
        if (voiceCancel.current === hostCancel) voiceCancel.current = null
        setRecording(false)
        if (discard) {
          void voiceOp({ op: 'record_stop' }).catch(() => {})
          return
        }
        toast('正在识别语音…')
        void voiceOp<{ ok?: boolean; text?: string }>({ op: 'record_stop' })
          .then((res) => applyTranscript(String(res.text || '')))
          .catch((e) => {
            toast(e instanceof Error ? e.message : '本机语音识别失败', () => settings('voice'), '语音设置')
          })
      }
      voiceCancel.current = hostCancel
      if (voicePendingStop.current) {
        voicePendingStop.current = false
        hostCancel(false)
      }
    } catch (e) {
      voicePendingStop.current = false
      voiceCancel.current = null
      setRecording(false)
      toast(
        e instanceof Error ? e.message : '无法访问麦克风，请检查系统权限或插件设置',
        () => settings('voice'),
        '插件设置',
      )
    }
  }

  const saveSuggestion = (s: Suggestion, value?: Task | Memory) => {
    return s.kind === 'task'
      ? newRecord(
          'task',
          (value as Task) ?? { ...blankTask, text: s.text, date: s.date || '', time: s.time || '' },
        )
      : newRecord(
          'memory',
          (value as Memory) ?? { ...blankMemory, text: s.text, category: s.category ?? '个人偏好' },
        )
  }
  const respondSuggestion = async (
    m: Message,
    n: number,
    what: 'accept' | 'edit' | 'dismiss' | 'undo',
  ) => {
    if (!m.suggestions) return
    const s = m.suggestions[n]
    const saved = s.savedId ? w.lookup(s.savedId) : null
    if (saved && saved.kind !== s.kind) {
      toast('记录类型已变更，请刷新后重试')
      return
    }
    async function apply(value?: Task | Memory) {
      const edits: Edit[] = []
      const updated: Suggestion = { ...s }
      if (what === 'dismiss') {
        updated.dismissed = true
      } else if (what === 'undo') {
        if (saved && saved.data)
          edits.push({ id: saved.id, kind: saved.kind, data: null, expected: saved.version })
        updated.savedId = undefined
        updated.dismissed = false
      } else {
        if (saved?.data && value) {
          edits.push({ id: saved.id, kind: saved.kind, data: value, expected: saved.version })
          Object.assign(updated, value)
        } else {
          const addition = saveSuggestion(s, value)
          edits.push(addition)
          updated.savedId = addition.id
          Object.assign(updated, value)
        }
      }
      const revised =
        m.origin === 'local' && m.suggestions?.length === 1
          ? what === 'undo'
            ? '已撤销。需要时可以修改后重新添加。'
            : what === 'dismiss'
              ? '已跳过这项建议。'
              : s.kind === 'task'
                ? '已加入日程与待办。'
                : '已保存这条记忆。'
          : m.text
      const owner = owners.get(m.id)
      if (!owner) return
      const changed = {
        ...owner.data,
        messages: owner.data.messages.map((x) =>
          x.id !== m.id
            ? x
            : {
                ...x,
                text: revised,
                suggestions: x.suggestions?.map((q, i) => (i === n ? updated : q)),
              },
        ),
      }
      if (await w.commit(...edits, { ...owner, data: changed, expected: owner.version })) {
        setModal(null)
        toast(
          what === 'undo'
            ? '已撤销'
            : what === 'dismiss'
              ? '已跳过'
              : s.kind === 'task'
                ? '已保存到日程'
                : '已保存到记忆',
        )
      }
    }
    if (what === 'edit') {
      if (s.kind === 'task')
        setModal({
          type: 'task',
          value: (saved?.data as Task) || {
            ...blankTask,
            text: s.text,
            date: s.date ?? '',
            time: s.time ?? '',
          },
          proposed: apply,
        })
      else
        setModal({
          type: 'memory',
          value: (saved?.data as Memory) || {
            ...blankMemory,
            text: s.text,
            category: s.category ?? '个人偏好',
          },
          proposed: apply,
        })
    } else await apply()
  }
  const send = async (input = draft, retry = false, provided?: Attachment[]) => {
    if (session.current || reading) {
      if (session.current && !draftReply && !reading) toast('上一条还在保存，请稍后发送。')
      return
    }
    stoppedManuallyRef.current = false
    const last = chat?.messages.at(-1)
    const history = [...chat.messages]
    let previous: Message | undefined
    let attachments = provided ?? files
    if (retry && chat) {
      if (last?.role === 'assistant') history.pop()
      const prev = history.pop()
      if (!prev || prev.role !== 'user') return
      previous = prev
      input = prev.text
      attachments = prev.files || []
    }
    const imgCount = attachments.filter(isImageAttachment).length
    const docCount = attachments.length - imgCount
    const defaultPrompt =
      imgCount > 0 && docCount > 0
        ? '请结合附带的图片和资料进行分析。'
        : imgCount > 1
          ? '请查看并分析这些图片。'
          : imgCount === 1
            ? '请查看并分析这张图片。'
            : '请总结这份资料的主要内容。'
    const originalText = input.trim() || (attachments.length ? defaultPrompt : '')
    const text = directiveText(originalText, profile.name)
    if (!text) {
      focus()
      return
    }
    if (originalText.length > 20000) {
      toast('消息过长，可以改为添加文件。')
      return
    }
    if (credentialText.test(originalText)) {
      toast('这看起来含有 API 密钥，请在设置里填写。', () => settings(), '打开设置')
      return
    }
    if (previous?.cited) {
      toast('单次引用已结束，请重新选择要引用的内容。')
      setDraft(originalText)
      cite()
      return
    }
    const borrowed = retry || citation?.target ? null : citation
    const command = !retry && !attachments.length && !borrowed
    const share = command ? sharedUpdate(text, w.sharedMemories, 'chat') : undefined
    const styleOnly = command && share === undefined && standingStyle(text)
    const actionInput = command && share === undefined && !styleOnly && !explicitMemory.test(text)
    if (actionInput) {
      const read = readRequest(text, w.activePeople, w.scope)
      if (read) {
        cite(read)
        return
      }
      if (
        /^(?:请|帮我|我要|我想)?(?:创建|新增|添加|新建)(?:一个|一位|个)?(?:个人)?助理[。！!]*$/.test(
          text,
        )
      ) {
        company('assistant')
        setDraft('')
        return
      }
      if (/^(?:帮我|请)?(?:创建群聊|创建群组|创建讨论群|开个会|拉群讨论|拉个群)[。！!]*$/.test(text)) {
        company('group')
        setDraft('')
        return
      }
    }
    const setup = actionInput ? connectionRequest(text) : undefined
    if (setup !== undefined) {
      settings('connections', setup)
      setDraft('')
      return
    }
    const answeringName = !!greetingNote?.askName && command
    const routeable = profile.agent && actionInput
    const appRequest = routeable ? softwareRequest(text) : undefined
    const explicitTakeoverReq = /(?:应用接管|窗口接管|接管.{0,6}(?:微信|QQ|窗口|应用))/.test(text)
    if (appRequest && explicitTakeoverReq) {
      openSoftware(appRequest)
      setDraft('')
      return
    }
    // When a model provider is connected and agent mode is on, route natural-language
    // requests directly into the native ReAct chat loop instead of legacy single-tool forms.
    const bypassLegacyDispatch = profile.agent && w.readyForModel && !retry
    const namedService =
      !bypassLegacyDispatch && routeable
        ? selectedConnection(text, ag.board.connections ?? [])
        : undefined
    const storeOnly = /美团/.test(text) && /点.{0,10}外卖|个人下单|帮我下单/.test(text)
    if (namedService && !storeOnly) {
      const connected = ag.remote
        ? ag.board.key
        : w.session || w.status?.key === 'device' || w.status?.key === 'server'
      if (!connected || !namedService.chat) {
        settings('connections', namedService.id)
        toast(
          !namedService.chat
            ? '需要先允许在对话中使用' + namedService.name
            : '可以手动选择工具，或先连接模型。',
        )
        return
      }
      if (!ag.pending) await runJob({ action: 'start', work: mcpWork(namedService, text, profile) })
      return
    }
    const hint = routeable ? serviceSetupHint(text) : undefined
    if (hint) {
      settings('connections', hint)
      return
    }
    const domestic = routeable ? requestService(text) : undefined
    const nickname =
      actionInput && !domestic && !appRequest && profile.memory && profile.autoMemory
        ? preferredName(text, answeringName)
        : undefined
    if (domestic) {
      const work = executeService(domestic, text, profile)
      if (work) {
        if (ag.pending) {
          toast('正在提交上一项任务，请稍后再试')
          return
        }
        if (await runJob({ action: 'start', work })) return
      }
      openAgent(launchOption(domestic, text))
      return
    }
    if (appRequest && !bypassLegacyDispatch && !isPluginEnabled('desktop-voice')) {
      openSoftware(appRequest)
      setDraft('')
      return
    }
    const inferred =
      !bypassLegacyDispatch && !borrowed && share === undefined && !nickname && profile.agent
        ? goalRequest(text, attachments)
        : undefined
    if (!retry && inferred) {
      if (inferred.mode === 'organize' && !ag.board.folder) {
        toast(
          ag.remote
            ? '请在任务中心切换到「本机」，再整理本地文件夹。'
            : '请在 Windows 客户端里整理本机工作文件夹。',
        )
        return
      }
      const hasModel = ag.remote
        ? ag.board.key
        : w.session || w.status?.key === 'device' || w.status?.key === 'server'
      const work = directWork(
        inferred,
        profile,
        hasModel,
        Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      )
      if (work) {
        if (ag.pending) {
          toast('还有一项操作正在提交，请稍后再试。')
          return
        }
        const started = await runJob({ action: 'start', work })
        if (started) return
      }
      openAgent({ ...inferred, inChat: true })
      return
    }
    const t = new Date()
    const controller = new AbortController()
    session.current = controller
    const question: Message = previous ?? {
      id: uid('msg'),
      role: 'user',
      text: originalText,
      cited: borrowed?.label,
      files: attachments.length ? attachments : undefined,
      at: t.getTime(),
    }
    if (!previous && greetingNote?.key === 'welcome')
      question.intro = { at: greetingNote.at, lines: greetingNote.lines }
    const owner = previous ? owners.get(previous.id) : undefined
    const turnID = owner?.id ?? 'turn_' + question.id
    const liveChoice = threadModelsRef.current[draftKey(w.scope, w.threadId)]
    const curModelId = liveChoice?.model || activeModelId
    const curProviderId = liveChoice?.provider || activeProviderId
    const curContextInfo = resolveProviderContextLimit(curModelId, curProviderId, w.status)
    const curContextLimit = curContextInfo.limit
    const current = workingContext(
      [...history, { ...question, cited: undefined }],
      contextBudgetForWindow(curContextLimit),
    )
    const learned =
      borrowed || share !== undefined || attachments.length || retry || nickname
        ? []
        : learnFromUser(text, profile, w.memories, turnID)
    const answer: Message = {
      cited: borrowed?.label,
      id: retry && last?.role === 'assistant' ? last.id : uid('msg'),
      role: 'assistant',
      at: Date.now(),
      text: '',
      origin: 'local',
    }
    const changed: Edit[] = []
    let expected = owner?.version ?? ''
    const activeThreads = w.threads
      .filter((th) => th.data.status !== 'archived')
      .sort((a, b) => a.id.localeCompare(b.id))
    const threadTurnStats = new Map<string, { count: number; preview: string }>()
    for (const tr of w.turns) {
      const tid = tr.data.threadId ?? ''
      const cur = threadTurnStats.get(tid) ?? { count: 0, preview: '' }
      cur.count += 1
      const lastMsg = tr.data.messages.at(-1)?.text || tr.data.messages[0]?.text || ''
      if (lastMsg) cur.preview = lastMsg.replace(/\s+/g, ' ').slice(0, 80)
      threadTurnStats.set(tid, cur)
    }
    const mainStat = threadTurnStats.get('') ?? { count: 0, preview: '' }
    const indexLines = [
      `- [助理会话] id="" | ` +
        (w.threadId === ''
          ? '当前对话'
          : `其他对话 | 轮数:${mainStat.count}` + (mainStat.preview ? ` | 摘要:${mainStat.preview}` : '')),
      ...activeThreads.slice(0, 20).map((th) => {
        if (th.id === w.threadId) {
          return `- [${th.data.title}] id="${th.id}" | 当前对话 | 发起:${th.data.origin === 'assistant' ? '助理' : '用户'}`
        }
        const st = threadTurnStats.get(th.id) ?? { count: 0, preview: '' }
        const sum = th.data.summary || st.preview
        return (
          `- [${th.data.title}] id="${th.id}" | 其他对话 | ` +
          `发起:${th.data.origin === 'assistant' ? '助理' : '用户'} | 轮数:${st.count}` +
          (sum ? ` | 摘要:${sum.slice(0, 120)}` : '')
        )
      }),
    ]
    const projectInfo =
      '项目：' +
      w.projectName(profile.projectId) +
      (profile.projectId
        ? '（' +
          (w.projects.find((p) => p.id === profile.projectId)?.data.description || '专属项目空间') +
          '）'
        : '（默认项目）')
    const c = {
      scope: w.scope,
      threadId: w.threadId,
      provider: curProviderId,
      model: curModelId,
      projectInfo,
      threadsIndex: indexLines.join('\n'),
      plugins: {
        'desktop-voice': isPluginEnabled('desktop-voice'),
        codegraph: isPluginEnabled('codegraph'),
        humanizer: isPluginEnabled('humanizer'),
      },
      contextLimit: curContextLimit,
      pausePolicy,
      profile: borrowed ? { ...profile, agent: false, execMode: 'ask' as const } : profile,
      shared: w.common.enabled ? w.common.soul : undefined,
      cited: borrowed?.excerpt,
      memories: w.memorize,
      tasks: w.tasks,
      now: t,
      earlier: recallContext(current, current.earlier, text),
    }
    const styleReceipt: ReturnType<typeof localReply> = styleOnly
      ? {
          link: 'memories',
          text: !profile.memory
            ? '没有保存这项偏好。你已关闭「参考个人记忆」。'
            : !profile.autoSoul
              ? '没有修改个人灵魂。你可以在「设置 → 记忆与灵魂」开启自动更新。'
              : learned.length
                ? '已更新我的交流方式，以后会参考你的新偏好。'
                : w.memories.some((m) => m.data.active && m.data.text === text.replace(/[。！!]+$/, ''))
                  ? '我已经记得这个要求了。'
                  : '这次没有自动保存。你可以在「设置 → 记忆与灵魂」中手动修改。',
        }
      : undefined
    const local: ReturnType<typeof localReply> =
      share !== undefined
        ? {
            text: share
              ? '已更新团队共享' +
                (share.data?.category === '灵魂' ? '灵魂' : '记忆') +
                '，所有助理都可以参考。'
              : '大家已经记得这条了。',
          }
        : borrowed
          ? w.readyForModel
            ? undefined
            : {
                text:
                  '本次只读引用了「' +
                  borrowed.label +
                  '」。下面是所选内容的摘录，连接模型 后可结合问题分析。\n\n' +
                  borrowed.excerpt
                    .slice(0, 1500)
                    .split('\n')
                    .map((line) => '> ' + line.replace(/[\[\]*#_`<>]/g, ''))
                    .join('\n'),
              }
          : nickname
            ? { text: '好，' + nickname + '。以后我就这么叫你。' }
            : answeringName && passName(text)
              ? { text: '好，那我们先聊别的。' }
              : (styleReceipt ?? localReply(text, attachments, c, w.readyForModel))
    if (share)
      changed.push({
        ...share,
        data: share.data
          ? {
              ...share.data,
              learned: share.data.learned ? { ...share.data.learned, source: turnID } : undefined,
            }
          : null,
      })
    if (nickname)
      changed.push({
        kind: 'profile',
        id: 'profile',
        data: { ...profile, nickname },
        expected: w.lookup('profile')?.version || '',
      })
    let controlAction = ''
    let controlFeedback = ''
    abortSaveRef.current = false
    try {
      if (local) {
        answer.text = local.text
        answer.link = local.link
        answer.setup = local.setup
        if (learned.length && !local.suggestions && (local.setup || local.link === 'memories')) {
          answer.text = learned.some((r) => r.data?.category === '灵魂')
            ? '已更新我的交流方式，以后会参考你的新偏好。'
            : '已记下这条偏好，以后会在相关对话中参考。'
          answer.setup = false
          answer.link = 'memories'
        }
        answer.suggestions = local.suggestions?.map((s) => {
          if (!local.auto || (!profile.agent && s.kind === 'task')) {
            if (local.auto) answer.text = '请确认是否保存这项安排。'
            return s
          }
          const edit = saveSuggestion(s)
          changed.push(edit)
          return { ...s, savedId: edit.id }
        })
      } else {
        answer.origin = 'model'
        answer.provider = curProviderId || undefined
        answer.model = modelName(curModelId)
        answer.thinking = ''
        answer.thinkingSteps = []
        answer.traces = []
        let curActiveThinkingStep: number | null = null
        setReplyStep('正在准备回复')
        if (!owner && !(await w.commit(exchangeToSave(undefined, turnID, question, undefined, w.threadId))))
          return
        if (previousScope.current !== w.scope) return
        expected = owner?.version ?? w.lookup(turnID)?.version ?? ''
        if (!retry) clearSubmitted(true)
        talk()
        let draftRafId = 0
        const flushDraftNow = () => {
          if (draftRafId) {
            cancelAnimationFrame(draftRafId)
            draftRafId = 0
          }
          setDraftReply({
            question: question.id,
            msg: { ...answer },
            activeThinkingStep: curActiveThinkingStep,
          })
        }
        const scheduleDraftFlush = () => {
          if (typeof requestAnimationFrame !== 'function') {
            flushDraftNow()
            return
          }
          if (draftRafId) return
          draftRafId = requestAnimationFrame(() => {
            draftRafId = 0
            if (previousScope.current !== w.scope) return
            setDraftReply({
              question: question.id,
              msg: { ...answer },
              activeThinkingStep: curActiveThinkingStep,
            })
          })
        }
        flushDraftNow()
        const upsertTrace = (item: AgentTrace) => {
          const list = answer.traces ? [...answer.traces] : []
          const idx = list.findIndex((x) => x.id === item.id)
          if (idx >= 0) list[idx] = { ...list[idx], ...item }
          else list.push(item)
          answer.traces = list
          flushDraftNow()
        }
        try {
          const usageKey = draftKey(w.scope, w.threadId)
          const result = await streamReply(
            makePrompt(current.messages, attachments, c),
            controller.signal,
            {
              onText: (part) => {
                if (previousScope.current !== w.scope) return
                curActiveThinkingStep = null
                answer.text += part
                scheduleDraftFlush()
              },
              onThinking: (part, step) => {
                if (previousScope.current !== w.scope) return
                const res = appendThinkingStep(answer.thinkingSteps, part, step)
                answer.thinkingSteps = res.steps
                answer.thinking = res.combined
                curActiveThinkingStep = res.activeStep
                scheduleDraftFlush()
              },
              onToolCall: (tc) => {
                if (previousScope.current !== w.scope) return
                curActiveThinkingStep = null
                setReplyStep('正在调用 ' + tc.name)
                if (tc.name === 'desktop' || tc.name === 'desktop_observe') {
                  desktopStepRef.current += 1
                  setDesktopHud({
                    kind: 'desktop',
                    phase: 'active',
                    title: '灵核正在操控电脑',
                    detail: describeDesktopTrace(tc),
                    steps: desktopStepRef.current,
                  })
                }
                upsertTrace(tc)
              },
              onToolResult: (tr) => {
                if (previousScope.current !== w.scope) return
                setPendingApproval((cur) => (cur && cur.tool === tr.name ? null : cur))
                upsertTrace(tr)
                if (tr.name === 'desktop' || tr.name === 'desktop_observe') {
                  setDesktopHud((cur) => ({
                    kind: 'desktop',
                    phase: 'active',
                    title: '灵核正在操控电脑',
                    detail: tr.ok ? '正在分析最新画面，准备下一步…' : '桌面操作已中断，正在检查状态…',
                    steps: cur?.steps || desktopStepRef.current,
                  }))
                }
                setReplyStep('正在整合结果')
                if (tr.ok && ['agenda_write', 'memory_write', 'doc_save', 'thread_create'].includes(tr.name)) {
                  void w.refresh()
                }
              },
              onRun: (info) => {
                if (info?.sessionId) activeSessionIdRef.current = info.sessionId
              },
              onPause: (p) => {
                if (previousScope.current !== w.scope) return
                curActiveThinkingStep = null
                flushDraftNow()
                setPauseRequested(false)
                setPendingPause(p)
                setReplyStep('已暂停 · 等待反馈')
              },
              onPauseResolved: (info) => {
                if (previousScope.current !== w.scope) return
                setPendingPause(null)
                setPauseRequested(false)
                if (info.decision === 'continue') {
                  if (info.feedback?.trim()) {
                    const res = appendThinkingStep(
                      answer.thinkingSteps,
                      `\n\n[用户暂停反馈]\n${info.feedback.trim()}`,
                      curActiveThinkingStep ?? undefined,
                    )
                    answer.thinkingSteps = res.steps
                    answer.thinking = res.combined
                  }
                  setReplyStep(info.feedback?.trim() ? '正在按反馈重新规划…' : '正在继续执行…')
                } else if (info.decision === 'abort_save') {
                  setReplyStep('正在保存已完成内容…')
                } else if (info.decision === 'restart') {
                  setReplyStep('正在重新开始…')
                } else if (info.decision === 'abandon') {
                  setReplyStep('正在放弃本次任务…')
                }
              },
              onDoneControl: (info) => {
                if (info.controlAction) controlAction = info.controlAction
                if (info.controlFeedback) controlFeedback = info.controlFeedback
              },
              onApproval: (apr) => {
                if (previousScope.current !== w.scope) return
                curActiveThinkingStep = null
                flushDraftNow()
                setReplyStep('等待确认操作')
                if (apr.tool === 'desktop') {
                  setDesktopHud((cur) => ({
                    kind: 'desktop',
                    phase: 'waiting',
                    title: '灵核正在操控电脑',
                    detail: '等待确认：' + (apr.title || '桌面操作'),
                    steps: cur?.steps || desktopStepRef.current,
                  }))
                }
                setPendingApproval(apr)
              },
              onUsage: (u) => {
                if (previousScope.current !== w.scope || !u || !(u.contextTokens > 0)) return
                updateThreadUsage((prev) => ({
                  ...prev,
                  [usageKey]: { ...u, lastMessageId: answer.id },
                }))
              },
              onVoiceControl: (evt) => {
                if (evt.action === 'open') {
                  setVoiceBarOpen(true)
                  setVoiceLaunchSignal({
                    ...evt,
                    seq: Date.now() + Math.floor(Math.random() * 1000),
                  })
                  toast(`「${evt.assistantName || profile.name}」已唤起实时语音操控`)
                } else if (evt.action === 'stop') {
                  setVoiceLaunchSignal({
                    ...evt,
                    seq: Date.now() + Math.floor(Math.random() * 1000),
                  })
                  if (evt.close) setVoiceBarOpen(false)
                }
              },
              onThreadCreated: (th) => {
                for (const rec of th.records ?? []) w.receive(rec)
                void w.refresh()
                const ownerScope = th.scope ?? w.scope
                const ownerMember = w.activePeople.find((p) => p.id === ownerScope)
                const isViewing =
                  route === 'chat' && previousScope.current === ownerScope && w.threadId === th.id
                if (!isViewing) {
                  setUnreadThreads((prev) => (prev.includes(th.id) ? prev : [...prev, th.id]))
                }
                setExpandSignal({
                  projectId: ownerMember?.profile.projectId ?? '',
                  scope: ownerScope,
                  at: Date.now(),
                })
                const ownerLabel = th.ownerName || ownerMember?.profile.name || profile.name
                toast(
                  ownerLabel + ' 在其名下发起了新会话「' + th.title + '」',
                  () => {
                    if (!session.current) {
                      openAssistantThread(ownerScope, th.id)
                    } else {
                      pendingNavRef.current = { scope: ownerScope, threadId: th.id }
                      toast('本轮回复完成后将自动进入「' + th.title + '」')
                    }
                  },
                  '进入会话',
                )
              },
            },
          )
          if (!borrowed && profile.agent && result.length) {
            answer.suggestions = result
            if (!answer.text) answer.text = '请核对下面的内容，确认后我再保存。'
          }
        } catch (e) {
          if (controller.signal.aborted) {
            answer.stopped = true
            if (abortSaveRef.current) {
              answer.pausedSaved = true
              answer.pauseReason = '已中止并保留已完成内容'
            }
          } else answer.error = e instanceof Error ? e.message : '生成中断，请重试。'
        } finally {
          if (draftRafId) {
            cancelAnimationFrame(draftRafId)
            draftRafId = 0
          }
          setPendingApproval(null)
          setPendingPause(null)
          setPauseRequested(false)
          activeSessionIdRef.current = ''
        }
      }
      if (!answer.thinkingSteps?.length) delete answer.thinkingSteps
      if (!local && controlAction === 'abort_save') {
        answer.stopped = true
        answer.pausedSaved = true
        answer.pauseReason = controlFeedback || '已中止并保留已完成内容'
      }
      if (!local && (controlAction === 'abandon' || controlAction === 'restart')) {
        const snapshotEdit: Edit = owner
          ? { ...owner, expected: w.lookup(owner.id)?.version ?? expected }
          : {
              kind: 'turn',
              id: turnID,
              scope: w.scope,
              expected: w.lookup(turnID)?.version ?? expected,
              data: w.threadId ? { threadId: w.threadId, messages: [question, answer] } : { messages: [question, answer] },
            }
        const restoreEdit: Edit = owner
          ? { ...owner, expected: '' }
          : {
              kind: 'turn',
              id: turnID,
              scope: w.scope,
              expected: '',
              data: w.threadId ? { threadId: w.threadId, messages: [question, answer] } : { messages: [question, answer] },
            }
        if (controlAction === 'abandon') {
          const removeEdit: Edit | null = owner
            ? { ...owner, expected: w.lookup(owner.id)?.version ?? expected }
            : w.lookup(turnID)
              ? { id: turnID, kind: 'turn', scope: w.scope, expected: w.lookup(turnID)?.version ?? expected, data: null }
              : null
          if (removeEdit) await w.commit(removeEdit)
          toast('已放弃本次任务', async () => {
            const cur = w.lookup(turnID)
            const undoEdit: Edit = { ...restoreEdit, expected: cur?.version ?? '' }
            if (await w.commit(undoEdit)) toast('已撤销放弃，恢复原进度')
          }, '撤销恢复')
          return
        }
        const restartText = controlFeedback.trim()
          ? `${question.text}\n\n（补充要求：${controlFeedback.trim()}）`
          : question.text
        const restartFiles = question.files ? [...question.files] : []
        if (owner) await w.commit(snapshotEdit)
        else if (w.lookup(turnID)) {
          await w.commit({ id: turnID, kind: 'turn', scope: w.scope, expected: w.lookup(turnID)?.version ?? expected, data: null })
        }
        setAutoSend({ scope: w.scope, threadId: w.threadId, text: restartText, files: restartFiles })
        toast('已重新开始任务', async () => {
          const cur = w.lookup(turnID)
          const undoEdit: Edit = { ...restoreEdit, expected: cur?.version ?? '' }
          if (await w.commit(undoEdit)) toast('已恢复重启前进度')
        }, '撤销重启')
        return
      }
      const toSave = {
        ...exchangeToSave(owner, turnID, question, answer, w.threadId),
        expected,
      }
      const threadMetaEdits: Edit[] = []
      if (w.threadId) {
        const rec = w.threads.find((th) => th.id === w.threadId)
        if (rec) {
          const fallbackSummary = (answer.text || question.text).replace(/\s+/g, ' ').slice(0, 120)
          threadMetaEdits.push({
            id: rec.id,
            kind: 'thread',
            scope: w.scope,
            expected: rec.version,
            data: {
              ...rec.data,
              updated: Date.now(),
              summary: rec.data.summary || fallbackSummary,
            },
          })
        }
      }
      // Commit a local receipt and learned preferences together. An expired
      // edit must not leave a chat message claiming a successful update.
      const learning = changed.length ? [] : learned
      const prior = learning.map((learn) => w.lookup(learn.id)?.data ?? null)
      if (local) {
        setReplyStep(
          changed.some((edit) => edit.kind === 'task')
            ? '正在更新日程'
            : share || learning.length || changed.some((edit) => edit.kind === 'memory')
              ? '正在更新记忆'
              : '正在回复',
        )
      }
      const saved = await w.commit(toSave, ...threadMetaEdits, ...changed, ...learning)
      if (previousScope.current !== w.scope) return
      if (saved) {
        if (local) {
          if (!retry) clearSubmitted(true)
          talk()
        }
        if (answer.text && profile.voice) speak(answer.id, answer.text)
        if (learning.length) {
          const undo = learning.map((e, i) => ({
            ...e,
            expected: w.lookup(e.id)?.version,
            data: prior[i],
          }))
          toast(
            learned.some((m) => m.data?.category === '灵魂') ? '灵魂偏好已自动更新' : '记忆已自动更新',
            async () => {
              if (await w.commit(...undo)) toast('已撤销本次学习')
            },
          )
        }
        if (share) {
          const item = w.lookup(share.id)
          const old = w.sharedMemories.find((m) => m.id === share.id)
          toast('已更新团队共享' + (share.data?.category === '灵魂' ? '灵魂' : '记忆'), async () => {
            if (await w.commit({ ...share, data: old?.data ?? null, expected: item?.version }))
              toast('已撤销共享更新')
          })
        } else if (nickname) {
          const item = w.lookup('profile')
          toast('已更新称呼', async () => {
            if (
              await w.commit({ id: 'profile', kind: 'profile', data: profile, expected: item?.version })
            )
              toast('已恢复原来的称呼')
          })
        } else if (!local && !answer.stopped && !answer.error) {
          const shouldNotify =
            document.hidden ||
            route !== 'chat' ||
            (answer.traces?.length ?? 0) > 0 ||
            prefs.notifyMode === 'sound' ||
            prefs.notifyMode === 'desktop' ||
            prefs.notifyMode === 'both'
          if (shouldNotify) {
            void deliverTaskNotification({
              mode: prefs.notifyMode,
              title: profile.name + ' · 回复已完成',
              body: clip(answer.text || '已完成本轮执行', 80),
              toast,
              nativeNotify,
              onAction: () => openAssistantThread(w.scope, w.threadId),
              actionLabel: '查看回复',
            })
          }
        }
      } else if (!local) {
        setModal({
          type: 'text',
          title: '回复未保存，请复制后重试',
          body: answer.text || answer.error || '回复已中止。',
        })
      }
    } finally {
      desktopStepRef.current = 0
      setDesktopHud(null)
      setDraftReply(null)
      setReplyStep('')
      session.current = null
      const pendingNav = pendingNavRef.current
      if (pendingNav) {
        pendingNavRef.current = null
        openAssistantThread(pendingNav.scope, pendingNav.threadId)
      } else if (steerPendingRef.current) {
        const steered = steerPendingRef.current
        steerPendingRef.current = null
        setAutoSend(steered)
      } else if (!stoppedManuallyRef.current) {
        const idx = queuedRef.current.findIndex(
          (item) => item.scope === w.scope && item.threadId === w.threadId,
        )
        if (idx >= 0) {
          const next = queuedRef.current[idx]
          const rest = queuedRef.current.filter((item) => item.id !== next.id)
          queuedRef.current = rest
          setQueuedMessages(rest)
          setAutoSend({
            scope: next.scope,
            threadId: next.threadId,
            text: next.text,
            files: next.files,
          })
        } else {
          focus()
        }
      } else {
        focus()
      }
    }
  }
  const removeQueued = useCallback((id: string) => {
    const rest = queuedRef.current.filter((item) => item.id !== id)
    queuedRef.current = rest
    setQueuedMessages(rest)
  }, [])
  const steerNow = useCallback((id: string) => {
    const item = queuedRef.current.find((q) => q.id === id)
    if (!item) return
    const rest = queuedRef.current.filter((q) => q.id !== id)
    queuedRef.current = rest
    setQueuedMessages(rest)
    const payload = { scope: item.scope, threadId: item.threadId, text: item.text, files: item.files }
    stoppedManuallyRef.current = false
    if (session.current) {
      steerPendingRef.current = payload
      session.current.abort()
    } else {
      setAutoSend(payload)
    }
  }, [])
  const submitMessage = () => {
    const text = draft.trim()
    if ((!text && !files.length) || reading) return
    if (!session.current) {
      void send()
      return
    }
    const payload = { scope: w.scope, threadId: w.threadId, text, files: [...files] }
    setDraft('')
    setFiles([])
    if (prefs.sendMode === 'steer') {
      stoppedManuallyRef.current = false
      steerPendingRef.current = payload
      session.current.abort()
      toast('已发送引导消息，正在转向新指令…')
    } else {
      const nextItem: QueuedMessage = { ...payload, id: uid('q'), at: Date.now() }
      const nextList = [...queuedRef.current, nextItem]
      queuedRef.current = nextList
      setQueuedMessages(nextList)
    }
  }
  useEffect(() => {
    if (!autoSend || session.current || reading || draftReply) return
    const next = autoSend
    setAutoSend(null)
    if (next.scope === w.scope && next.threadId === w.threadId) {
      void send(next.text, false, next.files)
    }
  }, [autoSend, reading, draftReply, w.scope, w.threadId])
  useEffect(() => {
    if (w.screen !== 'ready') return
    const prev = prevJobsRef.current
    const cur = new Map(ag.board.jobs.map((j) => [j.id, j.status]))
    if (prev === null) {
      prevJobsRef.current = cur
      return
    }
    for (const job of ag.board.jobs) {
      const oldStatus = prev.get(job.id)
      const wasActive = oldStatus === 'queued' || oldStatus === 'running' || oldStatus === 'waiting'
      if (wasActive && (job.status === 'done' || job.status === 'failed')) {
        const ownerName =
          w.people.find((p) => p.id === (job.scope ?? ''))?.profile.name ?? profile.name
        void deliverTaskNotification({
          mode: prefs.notifyMode,
          title: ownerName + (job.status === 'done' ? ' · 任务已完成' : ' · 任务执行失败'),
          body: clip(job.goal, 80),
          toast,
          nativeNotify,
          onAction: () => openJob(job.id),
          actionLabel: '查看结果',
        })
      }
    }
    prevJobsRef.current = cur
  }, [ag.board.jobs, w.screen, w.people, profile.name, prefs.notifyMode, toast])
  function stop() {
    stoppedManuallyRef.current = true
    if (pendingPause) {
      void resumePause(pendingPause.id, 'abort_save').catch(() => {})
      setPendingPause(null)
    }
    if (desktopHud) {
      void desktopOp({ op: 'cancel' }).catch(() => {})
      desktopStepRef.current = 0
      setDesktopHud(null)
    }
    session.current?.abort()
  }
  const pauseRun = useCallback(async () => {
    if (!session.current) return
    if (pendingPause) return
    const sid = activeSessionIdRef.current
    if (!sid) {
      toast('任务刚启动，稍后即可暂停')
      return
    }
    setPauseRequested(true)
    try {
      const res = await requestPause(sid, '用户主动暂停')
      if (!res.active) {
        setPauseRequested(false)
        toast('当前步骤已结束，暂无需暂停')
      } else {
        toast('已发送暂停请求，将在当前步骤安全点暂停')
      }
    } catch (e) {
      setPauseRequested(false)
      toast(e instanceof Error ? e.message : '暂停请求失败')
    }
  }, [pendingPause, toast])
  const abortAndSave = useCallback(() => {
    stoppedManuallyRef.current = true
    if (pendingPause) {
      void resumePause(pendingPause.id, 'abort_save', '已中止并保存已完成内容').catch((e) =>
        toast(e instanceof Error ? e.message : '中止保存失败'),
      )
      return
    }
    if (session.current) {
      abortSaveRef.current = true
      session.current.abort()
      toast('已中止并保存已完成内容')
    }
  }, [pendingPause, toast])
  const respondPause = useCallback(
    async (decision: PauseDecision, feedback = '') => {
      if (!pendingPause) return
      const targetId = pendingPause.id
      if (decision === 'abort_save' || decision === 'abandon') {
        stoppedManuallyRef.current = true
      } else {
        stoppedManuallyRef.current = false
      }
      try {
        await resumePause(targetId, decision, feedback)
        setPendingPause(null)
        setPauseRequested(false)
      } catch (e) {
        toast(e instanceof Error ? e.message : '提交暂停决策失败')
      }
    },
    [pendingPause, toast],
  )
  const continueFromSaved = useCallback(
    (message: Message, feedback = '') => {
      if (session.current || reading) {
        toast('当前仍有任务运行，请稍候')
        return
      }
      const prompt = feedback.trim()
        ? `请基于上一轮已保存的进度继续完成任务，并按以下反馈调整：\n${feedback.trim()}`
        : '请基于上一轮已保存的进度继续完成剩余步骤，不要重复已完成的修改。'
      stoppedManuallyRef.current = false
      void send(prompt, false, [])
    },
    [reading, toast],
  )
  const restartExchange = useCallback(
    async (message: Message) => {
      if (session.current || reading) {
        toast('当前仍有任务运行，请先暂停或中止')
        return
      }
      const row = owners.get(message.id)
      const q = row?.data.messages.find((m) => m.role === 'user')
      if (!row || !q) {
        toast('未找到对应的原始指令')
        return
      }
      const prevCopy = row
      setAutoSend({
        scope: w.scope,
        threadId: w.threadId,
        text: q.text,
        files: q.files ? [...q.files] : [],
      })
      toast(
        '已重新发起任务',
        async () => {
          const cur = w.lookup(prevCopy.id)
          if (await w.commit({ ...prevCopy, expected: cur?.version ?? '' })) {
            toast('已恢复原记录')
          }
        },
        '撤销重启',
      )
    },
    [owners, reading, toast, w],
  )
  const toggleSnapshotRollback = useCallback(
    async (snapshotId: string, label = '文件') => {
      const currentlyRolledBack = !!rolledBackSnapshots[snapshotId]
      try {
        if (currentlyRolledBack) {
          const res = await redoFileOp(snapshotId)
          setRolledBackSnapshots((prev) => ({ ...prev, [snapshotId]: false }))
          toast(
            `已重做对 ${res.name || label} 的修改`,
            () => void toggleSnapshotRollback(snapshotId, label),
            '撤销',
          )
        } else {
          const res = await rollbackFileOp(snapshotId)
          setRolledBackSnapshots((prev) => ({ ...prev, [snapshotId]: true }))
          toast(
            res.existed ? `已撤销对 ${res.name || label} 的修改` : `已撤回新建文件 ${res.name || label}`,
            () => void toggleSnapshotRollback(snapshotId, label),
            '重做',
          )
        }
      } catch (e) {
        toast(e instanceof Error ? e.message : '文件回滚失败（快照可能已过期）')
      }
    },
    [rolledBackSnapshots, toast],
  )
  const stopOperationHud = useCallback(() => {
    stoppedManuallyRef.current = true
    if (desktopHud) {
      void desktopOp({ op: 'cancel' }).catch(() => {})
      desktopStepRef.current = 0
      setDesktopHud(null)
      session.current?.abort()
    }
    if (voiceHud) {
      setVoiceHud(null)
      setVoiceLaunchSignal({
        action: 'stop',
        close: false,
        seq: Date.now() + Math.floor(Math.random() * 1000),
      })
    }
  }, [desktopHud, voiceHud])
  async function favorite(m: Message) {
    const item = w.favorites.find((f) => f.data.messageId === m.id)
    if (item) {
      await removeRow(item, '已取消收藏')
      return
    }
    if (!m.text || !chat) return
    if (
      await w.commit(
        newRecord('favorite', {
          source: 'conversation',
          title: chat.title,
          text: m.text,
          messageId: m.id,
        }),
      )
    )
      toast('已加入收藏', () => show('favorites'), '查看')
  }

  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 12000)
    const update = () => setNow(new Date())
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(tick)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  const notified = useRef(new Set<string>())
  useEffect(() => {
    if (!w.status) return
    // Alerts belong to the human owner. A reminder from another desk
    // names the owner but never inserts the other desk's text in this chat.
    const names = new Map(w.activePeople.map((p) => [p.id, p.profile.name]))
    names.set('shared', '团队共享')
    for (const t of rows(w.all, 'task')) {
      const owner = t.scope ?? ''
      const name = names.get(owner)
      if (!name || !t.data.time || t.data.done || t.data.date !== dateKey(now)) continue
      const ref = t.id + t.data.date + t.data.time
      if (t.data.time === clock(now) && !notified.current.has(ref)) {
        notified.current.add(ref)
        const title = name + ' · 日程提醒'
        const detail = owner === w.scope || owner === 'shared' ? t.data.text : '有一条待办到时间了'
        void deliverTaskNotification({
          mode: prefs.notifyMode === 'silent' ? 'toast' : prefs.notifyMode,
          title,
          body: detail,
          toast,
          nativeNotify,
          onAction: () => {
            if (owner === 'shared') setModal({ type: 'task', scope: owner, id: t.id, value: t.data })
            else if (owner === w.scope || switchDesk(owner)) tasks(t.data.date)
          },
          actionLabel: '查看',
        })
      }
    }
  }, [w.all, now, w.status, w.scope, prefs.notifyMode, nativeNotify, toast])
  const globalHandlersRef = useRef<{
    modal: Modal
    agForm: unknown
    agOutput: unknown
    voiceBarOpen: boolean
    busy: boolean
    threadCount: number
    tasks: () => void
    talk: () => void
    settings: (tab?: SettingsTab) => void
    createThread: (title: string) => Promise<string>
  }>({
    modal,
    agForm: ag.form,
    agOutput: ag.output,
    voiceBarOpen,
    busy: !!draftReply,
    threadCount: w.threads.filter((th) => th.data.status !== 'archived').length,
    tasks,
    talk,
    settings,
    createThread,
  })
  globalHandlersRef.current = {
    modal,
    agForm: ag.form,
    agOutput: ag.output,
    voiceBarOpen,
    busy: !!draftReply,
    threadCount: w.threads.filter((th) => th.data.status !== 'archived').length,
    tasks,
    talk,
    settings,
    createThread,
  }
  useEffect(() => {
    if (w.screen !== 'ready') return
    function keyboard(e: KeyboardEvent) {
      const cur = globalHandlersRef.current
      if (e.key === 'Escape' && !cur.modal && !cur.agForm && !cur.agOutput) {
        if (cur.voiceBarOpen) {
          setVoiceBarOpen(false)
          return
        }
        setMenu('')
        setMobile(false)
      }
      if (e.isComposing || cur.modal || cur.agForm || cur.agOutput) return
      if (e.metaKey || e.ctrlKey) {
        const key = e.key.toLowerCase()
        if (key === 'k') {
          e.preventDefault()
          setModal({ type: 'search' })
          setMenu('')
        } else if (e.shiftKey && key === 'v') {
          e.preventDefault()
          setVoiceBarOpen((prev) => !prev)
          setMenu('')
        } else if (!e.shiftKey && !e.altKey && key === 'b') {
          e.preventDefault()
          window.dispatchEvent(new CustomEvent('omnicore:toggle-sidebar'))
          setMenu('')
        } else if (!e.shiftKey && !e.altKey && key === ',') {
          e.preventDefault()
          cur.settings()
          setMenu('')
        } else if (!e.shiftKey && !e.altKey && key === 'n' && !cur.busy) {
          const target = e.target as HTMLElement | null
          const isEditable =
            target &&
            (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
          if (!isEditable) {
            e.preventDefault()
            setMenu('')
            void cur.createThread('新对话 ' + (cur.threadCount + 1))
          }
        }
      }
    }
    const openTasks = () => globalHandlersRef.current.tasks()
    const wake = () => globalHandlersRef.current.talk()
    const closeOutside = (ev: PointerEvent) => {
      if (!(ev.target as Element)?.closest?.('[data-menu]')) setMenu('')
    }
    window.addEventListener('keydown', keyboard)
    document.addEventListener('pointerdown', closeOutside)
    window.addEventListener('omnicore:tasks', openTasks)
    window.addEventListener('omnicore:focus', wake)
    return () => {
      window.removeEventListener('keydown', keyboard)
      document.removeEventListener('pointerdown', closeOutside)
      window.removeEventListener('omnicore:tasks', openTasks)
      window.removeEventListener('omnicore:focus', wake)
    }
  }, [w.screen])
  const curActiveThread = w.threadId ? w.threads.find((t) => t.id === w.threadId) : undefined
  const curTaskActiveRemote =
    !!w.threadId && !!w.status?.activeTaskThreads?.some((t) => t.threadId === w.threadId)
  const curIsGroupTaskThread =
    route === 'chat' &&
    !!w.threadId &&
    (!!curActiveThread?.data.groupId ||
      curTaskActiveRemote ||
      rows(w.all, 'round').some((r) => (r.data.tasks ?? []).some((t) => t.threadId === w.threadId)))
  useEffect(() => {
    if (!curIsGroupTaskThread || !w.threadId) {
      setBgThreadLive(null)
      return
    }
    const targetTid = w.threadId
    const ctrl = new AbortController()
    let stale = false
    let retryTimer: number | undefined

    const upsertBgTrace = (prev: Message, item: AgentTrace): Message => {
      const list = prev.traces ? [...prev.traces] : []
      const idx = list.findIndex((x) => x.id === item.id)
      if (idx >= 0) list[idx] = { ...list[idx], ...item }
      else list.push(item)
      return { ...prev, traces: list }
    }

    const connect = async () => {
      try {
        await streamThreadLive(targetTid, ctrl.signal, (ev) => {
          if (stale) return
          if (ev.type === 'snapshot') {
            if (ev.records?.length) w.receiveMany(ev.records)
            if (ev.active && ev.state) setBgThreadLive(ev.state)
            else setBgThreadLive(null)
          } else if (ev.type === 'thinking') {
            setBgThreadLive((prev) => {
              if (!prev || prev.threadId !== targetTid) return prev
              const res = appendThinkingStep(prev.msg.thinkingSteps, ev.text, ev.step)
              return {
                ...prev,
                activeThinkingStep: res.activeStep,
                msg: { ...prev.msg, thinkingSteps: res.steps, thinking: res.combined },
              }
            })
          } else if (ev.type === 'text') {
            setBgThreadLive((prev) => {
              if (!prev || prev.threadId !== targetTid) return prev
              return {
                ...prev,
                activeThinkingStep: null,
                msg: { ...prev.msg, text: (prev.msg.text || '') + ev.text },
              }
            })
          } else if (ev.type === 'tool_call') {
            setBgThreadLive((prev) => {
              if (!prev || prev.threadId !== targetTid) return prev
              const waiting = ev.trace.status === 'waiting'
              return {
                ...prev,
                activeThinkingStep: null,
                status: waiting ? 'waiting' : 'running',
                pendingApproval: waiting ? prev.pendingApproval : null,
                msg: upsertBgTrace(prev.msg, ev.trace),
              }
            })
          } else if (ev.type === 'tool_result') {
            setBgThreadLive((prev) => {
              if (!prev || prev.threadId !== targetTid) return prev
              const clearApr = prev.pendingApproval?.tool === ev.trace.name
              return {
                ...prev,
                status: clearApr ? 'running' : prev.status,
                pendingApproval: clearApr ? null : prev.pendingApproval,
                msg: upsertBgTrace(prev.msg, ev.trace),
              }
            })
          } else if (ev.type === 'approval') {
            setBgThreadLive((prev) => {
              if (!prev || prev.threadId !== targetTid) return prev
              return {
                ...prev,
                activeThinkingStep: null,
                status: 'waiting',
                pendingApproval: ev.approval,
              }
            })
          } else if (ev.type === 'done') {
            if (ev.records?.length) w.receiveMany(ev.records)
            setBgThreadLive((prev) => (prev?.threadId === targetTid ? null : prev))
            void w.refresh()
          }
        })
      } catch {
        if (stale || ctrl.signal.aborted) return
        retryTimer = window.setTimeout(() => {
          if (!stale && !ctrl.signal.aborted) void connect()
        }, 1200)
      }
    }

    void connect()
    return () => {
      stale = true
      ctrl.abort()
      clearTimeout(retryTimer)
    }
  }, [curIsGroupTaskThread, w.threadId, curTaskActiveRemote])

  const activeContextInfo = resolveProviderContextLimit(activeModelId, activeProviderId, w.status)
  const activeAgentEnabled = (profile.execMode ?? (profile.agent ? 'auto' : 'ask')) !== 'ask'
  const activeUsage = threadUsage[curThreadKey]
  const contextUsage = useMemo(
    () =>
      computeContextUsage({
        model: activeModelId,
        providerId: activeProviderId,
        providerKind: activeContextInfo.providerKind,
        customLimit: activeContextInfo.override,
        discovered: activeContextInfo.discovered,
        limitSource: activeContextInfo.source,
        agentEnabled: activeAgentEnabled,
        messages: chat.messages,
        draft,
        files,
        citationText: citation?.excerpt ?? '',
        soulText: profile.soul,
        sharedSoulText: w.common.enabled ? w.common.soul : '',
        memoriesCount: profile.memory ? w.memorize.filter((m) => m.data.active).length : 0,
        tasksCount: profile.agenda ? w.tasks.filter((t) => !t.data.done).length : 0,
        threadsCount: w.threads.filter((th) => th.data.status !== 'archived').length,
        liveUsage: activeUsage,
        streaming: !!draftReply,
        streamingMessageId: draftReply?.msg.id ?? '',
      }),
    [
      activeModelId,
      activeProviderId,
      activeContextInfo.providerKind,
      activeContextInfo.override,
      activeContextInfo.discovered,
      activeContextInfo.source,
      activeAgentEnabled,
      profile.soul,
      profile.memory,
      profile.agenda,
      w.common.enabled,
      w.common.soul,
      w.memorize,
      w.tasks,
      w.threads,
      chat.messages,
      draft,
      files,
      citation?.excerpt,
      activeUsage,
      draftReply,
    ],
  )
  return {
    w,
    ag,
    company,
    contextUsage,
    switchDesk,
    openAssistantThread,
    openGroupTaskThread,
    stopGroupTask,
    switchThread,
    createThread,
    archiveThread,
    archiveMainThread,
    restoreThread,
    deleteArchivedThread,
    archiveAssistant,
    restoreAssistant,
    deleteArchivedAssistant,
    archiveGroup,
    restoreGroup,
    deleteArchivedGroup,
    activeProviderId,
    activeModelId,
    switchConversationModel,
    setExecMode,
    unreadThreads,
    expandSignal,
    meetingDrafts,
    cite,
    citation,
    setCitation,
    visit,
    visitPage,
    setVisit,
    greetingNote,
    dismissNote,
    software,
    openSoftware,
    inboxFirst,
    openInbox,
    toast,
    notice,
    setNotice,
    now,
    route,
    show,
    profile,
    modal,
    setModal,
    menu,
    setMenu,
    mobile,
    setMobile,
    slim,
    setSlim,
    anchor,
    setAnchor,
    chat,
    draft,
    setDraft,
    files,
    setFiles,
    reading,
    addFiles,
    dragging,
    setDragging,
    picker,
    area,
    talk,
    locate,
    guide,
    browse,
    browseFor,
    openBrowser,
    removeExchange,
    focus,
    send,
    submitMessage,
    prefs,
    updatePrefs,
    pausePolicy,
    updatePausePolicy,
    pauseRequested,
    pendingPause,
    pauseRun,
    abortAndSave,
    respondPause,
    continueFromSaved,
    restartExchange,
    rolledBackSnapshots,
    toggleSnapshotRollback,
    queuedMessages,
    removeQueued,
    steerNow,
    stop,
    settings,
    tasks,
    memories,
    memTab,
    setMemTab,
    artifactsOpen,
    artifactFocusId,
    setArtifactFocusId,
    artifactFocusReq,
    setArtifactFocusReq,
    openArtifacts,
    closeArtifacts,
    toggleArtifacts,
    agendaDay,
    setAgendaDay,
    openJob,
    openAgent,
    runJob,
    jobs,
    editTask,
    editMemory,
    copy,
    toggleTask,
    removeRow,
    speak,
    voiceId,
    voiceBarOpen,
    setVoiceBarOpen,
    voiceLaunchSignal,
    operationHud,
    setVoiceHud,
    stopOperationHud,
    plugins,
    refreshPlugins,
    isPluginEnabled,
    toggleSessionPlugin,
    openVoicePlugin,
    dictate,
    recording,
    favorite,
    draftReply,
    bgThreadLive,
    pendingApproval,
    handleApproval,
    replyStep: draftReply
      ? draftReply.msg.text
        ? '正在回复'
        : profile.effort === 'none'
          ? '正在准备回复'
          : '正在思考'
      : replyStep,
    respondSuggestion,
  }
}
export type Controller = ReturnType<typeof useController>
export const Context = createContext<Controller | null>(null)
export function useApp() {
  const c = useContext(Context)
  if (!c) throw new Error('Missing app context')
  return c
}
