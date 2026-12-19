import { directiveText, readRequest, sharedUpdate } from './company'
import type { Citation } from './types'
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
import { useWorkspace } from './workspace'
import { standingStyle, explicitMemory, learnFromUser, workingContext, recallContext } from './mind'
import { goalRequest, softwareRequest, type SoftwareRequest } from './intent'
import { useAgent, type Job, type StartOption } from './engine'
import {
  rows,
  blankTask,
  blankMemory,
  uid,
  modelName,
  newRecord,
  remove,
  type Toast,
  type Message,
  type Row,
  type Suggestion,
  type Modal,
  type Memory,
  type Edit,
  type Attachment,
  type Route,
  type Task,
  type SettingsTab,
} from './types'
import { call, streamReply, copyText, desktop } from './api'
import { localReply, makePrompt } from './assistant'
import { clock, dateKey } from './time'
import { readAttachment } from './files'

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
      return localStorage.getItem('xj:sidebar') !== 'expanded'
    } catch {
      return true
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('xj:sidebar', slim ? 'icons' : 'expanded')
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
  const [draftReply, setDraftReply] = useState<{ question: string; msg: Message } | null>(null)
  const [recording, setRecording] = useState(false)
  const [voiceId, setVoiceId] = useState('')
  const [dragging, setDragging] = useState(false)
  const [agendaDay, setAgendaDay] = useState(dateKey())
  const [memTab, setMemTab] = useState<'memories' | 'documents'>('memories')
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const session = useRef<AbortController | null>(null)
  const voiceCancel = useRef<((discard?: boolean) => void) | null>(null)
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
  const { chat, owners } = useMemo(
    () => conversation(w.turns, w.legacy, w.history),
    [w.turns, w.legacy, w.history],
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
    sub: 'assistant' | 'group' | 'list' | 'shared' | 'common' | 'archive' = 'list',
    edit?: string,
  ) => {
    setMenu('')
    setMobile(false)
    setModal({ type: 'company', sub, edit })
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
    document.title = (w.group && route === 'group' ? w.group.data.name : profile.name) + ' · 鲸屿'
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
    settings('library')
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
  const runJob = (body: Record<string, unknown>) =>
    ag.execute<Job>(body, (j) => {
      let refresh: Promise<void> | undefined
      if (j.mode === 'browse' && !j.inChat) openBrowser(j.id, j)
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
  const editTask = (t = blankTask, id?: string) => {
    setMenu('')
    setModal({ type: 'task', value: t, id })
  }
  const editMemory = (m = blankMemory, id?: string) => {
    setMenu('')
    setModal({ type: 'memory', value: m, id, back: modal?.type === 'settings' ? modal.tab : undefined })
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
  const addFiles = async (list: ArrayLike<File>, library = false) => {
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
        const additions = selected.filter(
          (f) => !w.documents.some((r) => r.data.name === f.name && r.data.text === f.content),
        )
        if (!additions.length) {
          toast('资料库已包含这些内容')
          return
        }
        if (
          await w.commit(
            ...additions.map((f) =>
              newRecord('document', { text: f.content, name: f.name, active: true, clipped: f.clipped }),
            ),
          )
        )
          toast('已保存 ' + additions.length + ' 份资料')
      } else {
        if ([...files, ...selected].reduce((n, f) => n + f.content.length, 0) > 120000) {
          toast('附件文字总计超过 12 万字，请分开发送')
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
      voiceCancel.current?.()
      return
    }
    area.current?.focus()
    if (w.status?.mode === 'desktop') {
      try {
        await desktop('speech')
      } catch {
        toast('请使用 Win + H 唤起系统语音输入')
      }
      return
    }
    type Recognizer = {
      lang: string
      start: () => void
      stop: () => void
      abort?: () => void
      onresult: (e: { results: { transcript: string }[][] }) => void
      onerror: (e: { error: string }) => void
      onend: () => void
    }
    const scope = window as unknown as {
      SpeechRecognition?: new () => Recognizer
      webkitSpeechRecognition?: new () => Recognizer
    }
    const Constructor = scope.SpeechRecognition ?? scope.webkitSpeechRecognition
    if (!Constructor) {
      toast('当前浏览器不支持语音输入。Windows 下可按 Win + H。')
      return
    }
    const rec = new Constructor()
    rec.lang = 'zh-CN'
    // SpeechRecognition.stop() may still deliver a final transcript. Only
    // the recorder that is still attached to this composer may update it.
    const cancel = (discard = false) => {
      if (voiceCancel.current !== cancel) return
      if (discard) {
        voiceCancel.current = null
        setRecording(false)
      }
      try {
        if (discard && rec.abort) rec.abort()
        else rec.stop()
      } catch {
        if (voiceCancel.current === cancel) voiceCancel.current = null
        setRecording(false)
      }
    }
    rec.onresult = (evt) => {
      if (voiceCancel.current === cancel && previousScope.current === w.scope)
        setDraft((v) => v + (evt.results[0]?.[0]?.transcript || ''))
    }
    rec.onerror = (e) => {
      if (voiceCancel.current === cancel)
        toast(
          e.error === 'not-allowed' ? '请允许使用麦克风' : '没有识别到语音，请检查麦克风或系统语音输入',
        )
    }
    rec.onend = () => {
      if (voiceCancel.current !== cancel) return
      voiceCancel.current = null
      setRecording(false)
      focus()
    }
    voiceCancel.current = cancel
    try {
      rec.start()
      setRecording(true)
    } catch {
      voiceCancel.current = null
      setRecording(false)
      toast('语音服务当前不可用')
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
    const originalText = input.trim() || (attachments.length ? '请总结这份资料的主要内容。' : '')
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
    if (appRequest && /窗口|接管|本机|写进|填入/.test(text)) {
      openSoftware(appRequest)
      setDraft('')
      return
    }
    const namedService = routeable ? selectedConnection(text, ag.board.connections ?? []) : undefined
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
            : '可以手动选择工具，或先连接 DeepSeek。',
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
    if (appRequest) {
      openSoftware(appRequest)
      setDraft('')
      return
    }
    const inferred =
      !borrowed && share === undefined && !nickname && profile.agent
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
    const current = workingContext([...history, { ...question, cited: undefined }])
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
    const c = {
      profile: borrowed ? { ...profile, agent: false } : profile,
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
                  '」。下面是所选内容的摘录，连接 DeepSeek 后可结合问题分析。\n\n' +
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
        answer.model = modelName(profile.model)
        setReplyStep('正在准备回复')
        if (!owner && !(await w.commit(exchangeToSave(undefined, turnID, question)))) return
        if (previousScope.current !== w.scope) return
        expected = owner?.version ?? w.lookup(turnID)?.version ?? ''
        if (!retry) clearSubmitted(true)
        talk()
        setDraftReply({ question: question.id, msg: { ...answer } })
        try {
          const result = await streamReply(
            makePrompt(current.messages, attachments, c),
            controller.signal,
            (part) => {
              if (previousScope.current !== w.scope) return
              answer.text += part
              setDraftReply({ question: question.id, msg: { ...answer } })
            },
          )
          if (!borrowed && profile.agent && result.length) {
            answer.suggestions = result
            if (!answer.text) answer.text = '请核对下面的内容，确认后我再保存。'
          }
        } catch (e) {
          if (controller.signal.aborted) {
            answer.stopped = true
          } else answer.error = e instanceof Error ? e.message : '生成中断，请重试。'
        }
      }
      const toSave = { ...exchangeToSave(owner, turnID, question, answer), expected }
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
      const saved = await w.commit(toSave, ...changed, ...learning)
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
        }
      } else if (!local) {
        setModal({
          type: 'text',
          title: '回复未保存，请复制后重试',
          body: answer.text || answer.error || '回复已中止。',
        })
      }
    } finally {
      setDraftReply(null)
      setReplyStep('')
      session.current = null
      focus()
    }
  }
  function stop() {
    session.current?.abort()
  }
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
    if (!w.status || w.status.mode === 'desktop') return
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
        toast(
          title + ' · ' + detail,
          () => {
            if (owner === 'shared') setModal({ type: 'task', scope: owner, id: t.id, value: t.data })
            else if (owner === w.scope || switchDesk(owner)) tasks(t.data.date)
          },
          '查看',
        )
        if ('Notification' in window && Notification.permission === 'granted')
          try {
            new Notification(title, { body: detail, icon: '/logo.svg' })
          } catch {}
      }
    }
  }, [w.all, now, w.status, w.scope])
  useEffect(() => {
    if (w.screen !== 'ready') return
    function keyboard(e: KeyboardEvent) {
      if (e.key === 'Escape' && !modal && !ag.form && !ag.output) {
        setMenu('')
        setMobile(false)
      }
      if (e.isComposing || modal || ag.form || ag.output) return
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() === 'k') {
          e.preventDefault()
          setModal({ type: 'search' })
          setMenu('')
        }
      }
    }
    const openTasks = () => tasks()
    const wake = () => talk()
    const closeOutside = (ev: PointerEvent) => {
      if (!(ev.target as Element)?.closest?.('[data-menu]')) setMenu('')
    }
    window.addEventListener('keydown', keyboard)
    document.addEventListener('pointerdown', closeOutside)
    window.addEventListener('xiaojing:tasks', openTasks)
    window.addEventListener('xiaojing:focus', wake)
    return () => {
      window.removeEventListener('keydown', keyboard)
      document.removeEventListener('pointerdown', closeOutside)
      window.removeEventListener('xiaojing:tasks', openTasks)
      window.removeEventListener('xiaojing:focus', wake)
    }
  })
  return {
    w,
    ag,
    company,
    switchDesk,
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
    openBrowser,
    removeExchange,
    focus,
    send,
    stop,
    settings,
    tasks,
    memories,
    memTab,
    setMemTab,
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
    dictate,
    recording,
    favorite,
    draftReply,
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
