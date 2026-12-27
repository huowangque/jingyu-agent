import { useThreadFollow } from './useThreadFollow'
import { CitationBar } from './CompanyView'
import { Link2 } from 'lucide-react'
import type { CheckIn } from './checkin'
import { ArrowUp } from 'lucide-react'
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  Fragment,
  type KeyboardEvent,
} from 'react'
import {
  Trash2,
  Globe,
  Sun,
  FileCode2,
  FileText,
  Image as ImageIcon,
  ImagePlus,
  Maximize2,
  RefreshCw,
  Star,
  Copy,
  Paperclip,
  Plus,
  Mic,
  MicOff,
  Brain,
  FolderOpen,
  X,
  Square,
  CalendarPlus,
  CalendarDays,
  BookPlus,
  ChevronDown,
  Pencil,
  Undo2,
  Volume2,
  VolumeX,
  Clock3,
  ChevronRight,
  CircleAlert,
  KeyRound,
  MessageSquarePlus,
  Settings2,
  Sparkles,
  MessageSquare,
  Code2,
  UsersRound,
  ArrowLeft,
  Pause,
  Play,
  RotateCcw,
  Save,
  ShieldAlert,
} from 'lucide-react'
import { useApp } from './controller'
import type { PauseDecision, PauseRequest } from './types'
import { extractFileSnapshots, type AutoPauseMode } from './pauseControl'
import { skillOp, sshOp } from './api'
import {
  applyPickerInsertion,
  buildPickerItems,
  filterPickerItems,
  findComposerTrigger,
  type PickerItem,
} from './composerPicker'
import { formatTokens } from './contextUsage'
import { buildReactTimeline } from './thinkingTimeline'
import {
  formatApprovalCommand,
  formatTraceArgs,
  formatTraceOutput,
  isUnifiedDiffText,
  summarizeTraceHeader,
} from './traceFormat'
import {
  classifyPreviewKind,
  extractConversationArtifacts,
  isRichPreviewKind,
  sortDeliverableFiles,
} from './artifacts'
import { formatDurationMs, resolveTraceArtifactId } from './thinkingGraph'
import { ThinkingProcessView } from './ThinkingCanvas'
import { ComposerModelControls, ComposerRunConfigMenu } from './ChatControls'
import { DiffCodeView, Icon, Markdown, Spinner, Whale, SafeLink } from './ui'

const ArtifactsPanel = lazy(() =>
  import('./ArtifactsPanel').then((m) => ({ default: m.ArtifactsPanel })),
)
import { dateKey, readableTime, when, clock, overdue } from './time'
import {
  blankTask,
  blankMemory,
  type AgentTrace,
  type ApprovalRequest,
  type Message,
  type Task,
  type Memory,
  type Suggestion,
} from './types'
import { imageAccept, isImageAttachment, supported } from './files'

function ContextRing() {
  const c = useApp()
  const u = c.contextUsage
  const open = c.menu === 'context'
  const pctText = u.percent > 0 && u.percent < 1 ? '<1%' : Math.round(u.percent) + '%'
  const rSm = 7.5
  const circSm = 2 * Math.PI * rSm
  const frac = u.percent / 100
  const dashSm = circSm * (1 - (u.used > 0 ? Math.max(frac, 0.03) : 0))
  const rLg = 18
  const circLg = 2 * Math.PI * rLg
  const dashLg = circLg * (1 - (u.used > 0 ? Math.max(frac, 0.025) : 0))
  const breakdownItems = [
    { key: 'system', label: '系统与工具', value: u.breakdown.system },
    { key: 'history', label: '对话历史', value: u.breakdown.history },
    ...(u.breakdown.tools > 0 ? [{ key: 'tools', label: '工具与观察', value: u.breakdown.tools }] : []),
    { key: 'draft', label: '草稿与附件', value: u.breakdown.draft },
  ]
  const barDenom = Math.max(u.limit, 1)
  const limitSourceLabel =
    u.limitSource === 'override' ? '手动覆盖' : u.limitSource === 'api' ? 'API 规格' : '模型表'
  const noteText = [
    u.lastOutputTokens > 0 ? `上轮输出 ${formatTokens(u.lastOutputTokens)}` : '',
    u.cachedTokens > 0 ? `缓存命中 ${formatTokens(u.cachedTokens)} (${u.cacheHitRate}%)` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="context-meter" data-menu="">
      <button
        type="button"
        className={'context-ring-btn ' + u.level + (open ? ' open' : '')}
        aria-label={`上下文用量 ${pctText}，${formatTokens(u.used)} / ${formatTokens(u.limit)}`}
        aria-expanded={open}
        title={`上下文用量：${formatTokens(u.used)} / ${formatTokens(u.limit)} tokens (${pctText}) · ${limitSourceLabel}`}
        onClick={() => c.setMenu(open ? '' : 'context')}
      >
        <svg className="context-ring-svg" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="context-ring-track" cx="10" cy="10" r={rSm} strokeWidth="2.2" fill="none" />
          <circle
            className="context-ring-arc"
            cx="10"
            cy="10"
            r={rSm}
            strokeWidth="2.2"
            strokeLinecap="round"
            fill="none"
            strokeDasharray={circSm}
            strokeDashoffset={dashSm}
          />
        </svg>
        <span className="context-ring-pct">{pctText}</span>
      </button>
      {open && (
        <div className="popup context-pop" role="dialog" aria-label="上下文用量详情">
          <div className="context-pop-head">
            <div className={'context-lg-ring ' + u.level}>
              <svg className="context-ring-svg" width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
                <circle className="context-ring-track" cx="22" cy="22" r={rLg} strokeWidth="4" fill="none" />
                <circle
                  className="context-ring-arc"
                  cx="22"
                  cy="22"
                  r={rLg}
                  strokeWidth="4"
                  strokeLinecap="round"
                  fill="none"
                  strokeDasharray={circLg}
                  strokeDashoffset={dashLg}
                />
              </svg>
              <span>{pctText}</span>
            </div>
            <div className="context-pop-summary">
              <div className="context-pop-title">
                <strong>上下文用量</strong>
                <span className="context-source-tag">{u.source === 'api' ? '实测' : '估算'}</span>
              </div>
              <div className="context-pop-nums">
                {formatTokens(u.used)} / {formatTokens(u.limit)} tokens
              </div>
              <div className="context-pop-model" title={`${u.model || '默认模型'} · 窗口来源：${limitSourceLabel}`}>
                {u.model || '默认模型'}
              </div>
            </div>
          </div>

          <div className="context-breakdown">
            {breakdownItems.map((item) => {
              const widthPct = Math.min(100, (item.value / barDenom) * 100)
              return (
                <div className="context-bar-row" key={item.key}>
                  <div className="context-bar-meta">
                    <span>{item.label}</span>
                    <b>{formatTokens(item.value)}</b>
                  </div>
                  <div className="context-bar">
                    <i className={u.level} style={{ width: `${item.value > 0 ? Math.max(widthPct, 1.5) : 0}%` }} />
                  </div>
                </div>
              )
            })}
          </div>

          {(u.compactedCount > 0 || !!noteText || u.percent >= 80) && (
            <div className="context-pop-notes">
              {u.compactedCount > 0 && <small>已自动压缩 {u.compactedCount} 条较早消息</small>}
              {!!noteText && <small>{noteText}</small>}
              {u.percent >= 80 && (
                <small className="context-warn-note">上下文接近上限，建议开启新隔离对话</small>
              )}
            </div>
          )}

          <button
            type="button"
            className="context-new-thread"
            disabled={!!c.draftReply}
            onClick={() => {
              c.setMenu('')
              const count = c.w.threads.filter((th) => th.data.status !== 'archived').length
              void c.createThread('新对话 ' + (count + 1))
            }}
          >
            <MessageSquarePlus size={14} />
            <span>开启新隔离对话</span>
          </button>
        </div>
      )}
    </div>
  )
}

function InputBox() {
  const c = useApp()
  const { files, area, draft, setDraft, picker, reading, menu, setMenu } = c
  const imagePicker = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const lastIME = useRef(0)
  const active = !!c.draftReply
  const bgTaskRunning = !!(
    c.bgThreadLive &&
    c.bgThreadLive.scope === c.w.scope &&
    c.bgThreadLive.threadId === c.w.threadId
  )
  const canSend = !bgTaskRunning && (draft.trim() || files.length)
  const [cursorPos, setCursorPos] = useState(0)
  const [dismissedTrigger, setDismissedTrigger] = useState<string>('')
  const [pickerIndex, setPickerIndex] = useState(0)
  const [skills, setSkills] = useState<{ id: string; name: string; description?: string; enabled?: boolean }[]>([])
  const [sshHosts, setSshHosts] = useState<{ id: string; name: string; host?: string; enabled?: boolean }[]>([])
  const modalOpen = !!c.modal

  useEffect(() => {
    if (modalOpen) return
    let alive = true
    Promise.allSettled([
      skillOp<{ skills?: { id: string; name: string; description?: string; enabled?: boolean }[] }>({ op: 'list' }),
      sshOp<{ hosts?: { id: string; name: string; host?: string; enabled?: boolean }[] }>({ op: 'list' }),
    ]).then(([skRes, sshRes]) => {
      if (!alive) return
      if (skRes.status === 'fulfilled' && skRes.value?.skills) setSkills(skRes.value.skills)
      if (sshRes.status === 'fulfilled' && sshRes.value?.hosts) setSshHosts(sshRes.value.hosts)
    })
    return () => {
      alive = false
    }
  }, [modalOpen, c.route])

  const triggerMatch = useMemo(() => findComposerTrigger(draft, cursorPos), [draft, cursorPos])
  const triggerSig = triggerMatch ? `${triggerMatch.start}:${triggerMatch.trigger}:${triggerMatch.query}` : ''
  const pickerItems = useMemo(
    () =>
      buildPickerItems({
        plugins: c.plugins,
        skills,
        connections: c.ag.board.connections ?? [],
        sshHosts,
      }),
    [c.plugins, skills, c.ag.board.connections, sshHosts],
  )
  const pickerMatches = useMemo(
    () => (triggerMatch ? filterPickerItems(pickerItems, triggerMatch.trigger, triggerMatch.query) : []),
    [pickerItems, triggerMatch],
  )
  const pickerOpen = !!triggerMatch && triggerSig !== dismissedTrigger && pickerMatches.length > 0
  const safePickerIdx = pickerOpen ? Math.min(pickerIndex, pickerMatches.length - 1) : 0

  useEffect(() => {
    setPickerIndex(0)
  }, [triggerSig])

  const selectPickerItem = (item: PickerItem) => {
    if (!triggerMatch) return
    if (item.commandAction) {
      const cleaned = applyPickerInsertion(draft, triggerMatch, '')
      setDraft(cleaned.nextText)
      setCursorPos(cleaned.nextCursor)
      setDismissedTrigger('')
      if (item.commandAction === 'open_voice') {
        c.openVoicePlugin({
          autoListen: true,
          scope: c.w.scope,
          threadId: c.w.threadId,
          assistantName: c.profile.name,
        })
      } else if (item.commandAction === 'new_thread') {
        const count = c.w.threads.filter((th) => th.data.status !== 'archived').length
        void c.createThread('新对话 ' + (count + 1))
      } else if (item.commandAction === 'open_plugin_settings') {
        c.settings('voice')
      } else if (item.commandAction === 'set_exec_plan') {
        void c.setExecMode('plan')
      } else if (item.commandAction === 'set_exec_auto') {
        void c.setExecMode('auto')
      } else if (item.commandAction === 'set_exec_yolo') {
        void c.setExecMode('yolo')
      } else if (item.commandAction === 'set_exec_ask') {
        void c.setExecMode('ask')
      }
      return
    }
    const { nextText, nextCursor } = applyPickerInsertion(draft, triggerMatch, item.insertText || '')
    setDraft(nextText)
    setCursorPos(nextCursor)
    setDismissedTrigger('')
    window.requestAnimationFrame(() => {
      const el = area.current
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCursor, nextCursor)
    })
  }

  useLayoutEffect(() => {
    const a = area.current
    if (!a) return
    a.style.height = 'auto'
    a.style.height = Math.min(a.scrollHeight, 192) + 'px'
  }, [area, draft, c.route])
  const submit = () => {
    if (canSend && !reading) c.submitMessage()
  }
  const threadQueue = c.queuedMessages.filter(
    (q) => q.scope === c.w.scope && q.threadId === c.w.threadId,
  )
  const handleKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (pickerOpen && !e.nativeEvent.isComposing && !composing.current) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setPickerIndex((i) => (i + 1) % pickerMatches.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setPickerIndex((i) => (i - 1 + pickerMatches.length) % pickerMatches.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setDismissedTrigger(triggerSig)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        selectPickerItem(pickerMatches[safePickerIdx])
        return
      }
    }
    if (
      e.key !== 'Enter' ||
      e.shiftKey ||
      e.nativeEvent.isComposing ||
      composing.current ||
      e.keyCode === 229 ||
      performance.now() - lastIME.current < 70
    )
      return
    if (!e.ctrlKey && window.matchMedia('(hover: none) and (pointer: coarse)').matches) return
    e.preventDefault()
    submit()
  }
  const policyCycleOrder: AutoPauseMode[] = ['key_decisions', 'every_step', 'manual']
  const policyLabels: Record<AutoPauseMode, string> = {
    key_decisions: '关键点暂停',
    every_step: '每步暂停',
    manual: '仅手动暂停',
  }
  const cyclePolicy = () => {
    const idx = policyCycleOrder.indexOf(c.pausePolicy.mode)
    const next = policyCycleOrder[(idx + 1) % policyCycleOrder.length]
    c.updatePausePolicy({ mode: next })
    c.toast('暂停策略已切为：' + policyLabels[next])
  }
  return (
    <div className="compose-area">
      {active && (
        <div
          className={'exec-control-bar' + (c.pendingPause ? ' paused' : c.pauseRequested ? ' requesting' : '')}
          role="region"
          aria-label="任务执行控制栏"
        >
          <div className="exec-control-status">
            {c.pendingPause ? <ShieldAlert size={14} /> : <Spinner />}
            <strong>
              {c.pendingPause
                ? '已暂停 · 等待反馈'
                : c.pauseRequested
                  ? '正在安全点暂停…'
                  : c.replyStep || '正在执行任务'}
            </strong>
          </div>
          <div className="exec-control-actions">
            <button
              type="button"
              className="exec-policy-pill"
              title="点击切换自动暂停策略"
              onClick={cyclePolicy}
            >
              {policyLabels[c.pausePolicy.mode]}
            </button>
            {!c.pendingPause && (
              <button
                type="button"
                className="exec-pause-btn"
                disabled={c.pauseRequested}
                onClick={() => void c.pauseRun()}
              >
                <Pause size={13} />
                <span>{c.pauseRequested ? '暂停中' : '暂停'}</span>
              </button>
            )}
            <button type="button" className="exec-save-btn" onClick={c.abortAndSave}>
              <Save size={13} />
              <span>中止并保存</span>
            </button>
          </div>
        </div>
      )}
      {pickerOpen && triggerMatch && (
        <div className="composer-picker" role="listbox" aria-label="选择插件、技能、MCP 或快捷指令">
          <div className="composer-picker-head">
            <span>
              {triggerMatch.trigger === '/'
                ? '/ 快捷指令、Skill、插件与 MCP'
                : '@ 调用插件、Skill、MCP 或内置能力'}
            </span>
            <small>↑↓ 选择 · Enter 插入 · Esc 关闭</small>
          </div>
          <div className="composer-picker-list">
            {pickerMatches.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === safePickerIdx}
                className={'composer-picker-item' + (idx === safePickerIdx ? ' active' : '') + (item.disabled ? ' is-disabled' : '')}
                onMouseEnter={() => setPickerIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  selectPickerItem(item)
                }}
              >
                <span className={'composer-picker-cat cat-' + item.category}>{item.categoryLabel}</span>
                <span className="composer-picker-meta">
                  <strong>{item.label}</strong>
                  <small>{item.desc}</small>
                </span>
                {item.badge && <span className="composer-picker-badge">{item.badge}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className={'composer' + (c.dragging ? ' file-hover' : '')}>
        <CitationBar />
        {(files.length > 0 || reading) && (
          <div className="file-list">
            {files.map((f, i) =>
              isImageAttachment(f) && f.dataUrl ? (
                <div key={i} className="file-thumb-tag">
                  <button
                    type="button"
                    className="file-thumb-btn"
                    title={f.name}
                    onClick={() =>
                      c.setModal({
                        type: 'image',
                        title: f.name,
                        src: f.dataUrl!,
                        width: f.width,
                        height: f.height,
                      })
                    }
                  >
                    <img src={f.dataUrl} alt={f.name} />
                  </button>
                  <button
                    type="button"
                    className="file-thumb-remove"
                    aria-label={'移除 ' + f.name}
                    onClick={() => c.setFiles(files.filter((_, i2) => i !== i2))}
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <div key={i} className="file-tag">
                  <button onClick={() => c.setModal({ type: 'text', title: f.name, body: f.content })}>
                    <FileText />
                    <span>{f.name}</span>
                  </button>
                  <Icon
                    label={'移除 ' + f.name}
                    onClick={() => c.setFiles(files.filter((_, i2) => i !== i2))}
                  >
                    <X size={14} />
                  </Icon>
                </div>
              ),
            )}
            {reading && (
              <span className="reading">
                <Spinner />
                正在处理附件
              </span>
            )}
          </div>
        )}
        {threadQueue.length > 0 && (
          <div className="queue-strip" aria-label="排队待发消息">
            <span className="queue-count">排队待发 · {threadQueue.length}</span>
            <div className="queue-items">
              {threadQueue.map((item) => (
                <div className="queue-item" key={item.id}>
                  <span className="queue-text" title={item.text}>
                    {item.text || `${item.files.length} 个附件`}
                  </span>
                  <div className="queue-actions">
                    <button
                      type="button"
                      className="queue-steer-btn"
                      onClick={() => c.steerNow(item.id)}
                    >
                      立即引导
                    </button>
                    <button
                      type="button"
                      className="queue-remove-btn"
                      aria-label="移除排队消息"
                      onClick={() => c.removeQueued(item.id)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        <textarea
          ref={area}
          rows={1}
          aria-label="消息"
          disabled={bgTaskRunning}
          placeholder={
            bgTaskRunning
              ? '该成员正在执行群聊分工任务，完成后可继续追问…'
              : c.dragging
                ? '松开以添加图片或文件'
                : active
                  ? c.prefs.sendMode === 'steer'
                    ? '输入引导消息，按 Enter 立即转向…'
                    : '输入下一条消息，按 Enter 加入排队…'
                  : '发消息给' + c.profile.name + '…'
          }
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setCursorPos(e.target.selectionStart ?? e.target.value.length)
            setDismissedTrigger('')
          }}
          onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? draft.length)}
          onKeyUp={(e) => {
            if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
              setCursorPos(e.currentTarget.selectionStart ?? draft.length)
            }
          }}
          onSelect={(e) => setCursorPos(e.currentTarget.selectionStart ?? draft.length)}
          onKeyDown={handleKey}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={() => {
            composing.current = false
            lastIME.current = performance.now()
          }}
          onPaste={(e) => {
            const pasted: File[] = []
            const now = new Date()
            const stamp = [now.getHours(), now.getMinutes(), now.getSeconds()]
              .map((n) => String(n).padStart(2, '0'))
              .join('')
            let idx = 0
            for (const item of Array.from(e.clipboardData.items ?? [])) {
              if (item.kind !== 'file') continue
              const raw = item.getAsFile()
              if (!raw) continue
              if (raw.type.startsWith('image/') && (!raw.name || /^image\.(png|jpe?g|webp|gif|bmp)$/i.test(raw.name))) {
                const ext = raw.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
                idx += 1
                const name = idx === 1 ? `screenshot-${stamp}.${ext}` : `screenshot-${stamp}-${idx}.${ext}`
                pasted.push(new File([raw], name, { type: raw.type }))
              } else {
                pasted.push(raw)
              }
            }
            if (!pasted.length && e.clipboardData.files.length) {
              pasted.push(...Array.from(e.clipboardData.files))
            }
            if (pasted.length) {
              e.preventDefault()
              void c.addFiles(pasted)
            }
          }}
        />
        <div className="compose-actions">
          <div className="tools-left">
            <div className="plus-menu" data-menu="">
              <Icon
                label="添加附件或使用工具"
                className="add-action"
                onClick={() => setMenu(menu === 'plus' ? '' : 'plus')}
                aria-expanded={menu === 'plus'}
              >
                <Plus size={22} />
              </Icon>
              <input
                ref={picker}
                hidden
                type="file"
                multiple
                accept={supported}
                onChange={(e) => {
                  const l = Array.from(e.target.files ?? [])
                  e.target.value = ''
                  void c.addFiles(l)
                }}
              />
              {menu === 'plus' && (
                <div className="popup plus-pop">
                  <button
                    onClick={() => {
                      setMenu('')
                      picker.current?.click()
                    }}
                  >
                    <Paperclip />
                    <span>
                      上传图片 / 文件<small>图片、PDF、Word、表格等</small>
                    </span>
                  </button>
                  <button
                    onClick={() => {
                      setMenu('')
                      c.setModal({ type: 'library' })
                    }}
                  >
                    <FolderOpen />
                    从资料库选择
                  </button>
                  <button onClick={() => c.cite()}>
                    <Link2 />
                    引用上下文
                  </button>
                  <>
                    <div className="popup-rule" />
                    <button onClick={() => c.openAgent({ mode: 'brief' })}>
                      <Sun />
                      今日简报
                    </button>
                    <button
                      onClick={() => c.openAgent({ mode: 'research', files, goal: draft || undefined })}
                    >
                      <Globe />
                      深度调研
                    </button>
                    <button
                      onClick={() => c.openAgent({ mode: 'digest', files, goal: draft || undefined })}
                    >
                      <FileText />
                      整理资料
                    </button>
                  </>
                  <div className="popup-rule" />
                  <button onClick={() => c.editTask({ ...blankTask, date: dateKey() })}>
                    <CalendarPlus />
                    添加日程与待办
                  </button>
                  <button onClick={() => c.editMemory({ ...blankMemory, text: draft })}>
                    <BookPlus />
                    记录一条记忆
                  </button>
                  <button onClick={() => c.openAgent({ mode: 'custom', goal: draft, schedule: true })}>
                    <Clock3 />
                    创建定时任务
                  </button>
                  <div className="popup-rule" />
                  <button
                    onClick={() => {
                      setMenu('')
                      c.openVoicePlugin({
                        autoListen: true,
                        scope: c.w.scope,
                        threadId: c.w.threadId,
                        assistantName: c.profile.name,
                      })
                    }}
                  >
                    <Mic />
                    <span>
                      唤起电脑与实时语音插件<small>边说边做 · 随时停止</small>
                    </span>
                  </button>
                  <button
                    onClick={() => {
                      setMenu('')
                      c.toggleSessionPlugin('desktop-voice')
                    }}
                  >
                    <Sparkles />
                    本会话电脑/语音：{c.isPluginEnabled('desktop-voice') ? '已开启' : '已关闭'}
                  </button>
                  <button
                    onClick={() => {
                      setMenu('')
                      c.toggleSessionPlugin('codegraph')
                    }}
                  >
                    <Code2 />
                    本会话代码图谱：{c.isPluginEnabled('codegraph') ? '已开启' : '已关闭'}
                  </button>
                  <button
                    onClick={() => {
                      setMenu('')
                      c.toggleSessionPlugin('humanizer')
                    }}
                  >
                    <MessageSquare />
                    本会话说人话：{c.isPluginEnabled('humanizer') ? '已开启' : '已关闭'}
                  </button>
                  <button
                    onClick={() => {
                      setMenu('')
                      c.settings('voice')
                    }}
                  >
                    <Settings2 />
                    插件与语音设置
                  </button>
                </div>
              )}
            </div>
            <input
              ref={imagePicker}
              hidden
              type="file"
              multiple
              accept={imageAccept}
              onChange={(e) => {
                const l = Array.from(e.target.files ?? [])
                e.target.value = ''
                void c.addFiles(l)
              }}
            />
            <Icon
              label="上传图片（支持拖拽或 Ctrl+V 粘贴）"
              className="add-action"
              onClick={() => imagePicker.current?.click()}
            >
              <ImagePlus size={18} />
            </Icon>
            <ComposerModelControls />
            <ComposerRunConfigMenu />
          </div>
          <div className="tools-right">
            <ContextRing />
            <Icon
              className={'mic' + (c.recording ? ' recording' : '')}
              label={c.recording ? '停止听写并识别' : '语音输入（离线/云端转写）'}
              aria-pressed={c.recording}
              onClick={() => void c.dictate()}
            >
              {c.recording ? <MicOff /> : <Mic />}
            </Icon>
            {active ? (
              <>
                {!c.pendingPause && (
                  <button
                    type="button"
                    className="compose-pause-action"
                    disabled={c.pauseRequested}
                    aria-label="暂停任务"
                    title="暂停当前任务并提供反馈"
                    onClick={() => void c.pauseRun()}
                  >
                    <Pause size={13} />
                    <span>{c.pauseRequested ? '暂停中' : '暂停'}</span>
                  </button>
                )}
                {!!canSend && (
                  <button
                    type="button"
                    className="send-mode-action"
                    onClick={submit}
                    disabled={reading}
                    title={c.prefs.sendMode === 'steer' ? '中断当前回复并转向新消息' : '加入排队队列'}
                  >
                    {c.prefs.sendMode === 'steer' ? '引导' : '排队'}
                  </button>
                )}
                <Icon label="中止并保存" className="send" onClick={c.abortAndSave}>
                  <Square size={16} fill="currentColor" />
                </Icon>
              </>
            ) : (
              !!canSend && (
                <Icon label="发送" className="send" onClick={submit} disabled={reading}>
                  <ArrowUp size={20} strokeWidth={2.35} />
                </Icon>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function CheckInMessage({ info, stored = false }: { info: CheckIn; stored?: boolean }) {
  const c = useApp()
  const action = info.action
  const open = () => {
    if (!action) return
    if (action.kind === 'job') {
      if (c.ag.board.jobs.find((j) => j.id === action.id)?.handoff) c.openBrowser(action.id)
      else c.openJob(action.id)
    } else {
      const task = c.w.tasks.find((r) => r.id === action.id)
      if (task) c.editTask(task.data, task.id)
      else c.tasks()
    }
  }
  return (
    <div className={'personal-note' + (stored ? ' stored' : '')}>
      <div className="time-gap">{readableTime(new Date(info.at), c.now)}</div>
      <article className="message assistant">
        <Whale />
        <div className="message-col">
          {info.lines.map((line, i) => (
            <p className="note-sentence" key={i}>
              {line}
            </p>
          ))}
          {action && (
            <div className="note-actions">
              <button className="text-button" onClick={open}>
                {action.label}
                <ChevronRight size={14} />
              </button>
              {c.chat.messages.length > 0 && (
                <button className="bare small" onClick={c.dismissNote}>
                  知道了
                </button>
              )}
            </div>
          )}
        </div>
      </article>
    </div>
  )
}

function SuggestionCard({ m, s, n }: { m: Message; s: Suggestion; n: number }) {
  const c = useApp()
  const isTask = s.kind === 'task'
  const saved = s.savedId ? c.w.lookup(s.savedId) : null
  const actual = saved?.data as Task | Memory | undefined
  const run = (choice: 'dismiss' | 'accept' | 'undo' | 'edit') => void c.respondSuggestion(m, n, choice)
  if (s.dismissed) return <span className="meta">已跳过</span>
  const whenData = (actual as Task) ?? { date: s.date ?? '', time: s.time ?? '' }
  return (
    <div className="suggestion">
      <div className="suggestion-head">
        <span className="mini-icon">{isTask ? <CalendarDays /> : <Brain />}</span>
        <div>
          <small role="status">
            {actual
              ? isTask
                ? whenData.done
                  ? '已完成'
                  : '已加入待办'
                : '已记住'
              : isTask
                ? '待确认的日程'
                : '待确认的记忆'}{' '}
            · {isTask ? when(whenData) : s.category || '个人偏好'}
          </small>
          <strong>{actual?.text || s.text}</strong>
        </div>
      </div>
      <div className="row-buttons">
        {!actual ? (
          <>
            <button className="primary small" onClick={() => run('accept')}>
              {isTask ? '确认添加' : '确认记住'}
            </button>
            <button className="subtle small" onClick={() => run('edit')}>
              编辑
            </button>
            <button className="bare small" onClick={() => run('dismiss')}>
              跳过
            </button>
          </>
        ) : (
          <>
            <button
              className="subtle small"
              onClick={() => (isTask ? c.tasks(whenData.date || dateKey()) : c.memories())}
            >
              查看{isTask ? '日程' : '记忆'}
            </button>
            <button className="bare small" onClick={() => run('edit')}>
              <Pencil />
              编辑
            </button>
            <button className="bare small" onClick={() => run('undo')}>
              <Undo2 />
              撤销
            </button>
          </>
        )}
      </div>
      {isTask && actual && whenData.time && !overdue(whenData, c.now) && !whenData.done && (
        <small className="reminder-tip">
          {c.w.status?.mode === 'desktop'
            ? '保持灵核在托盘运行，即可收到提醒。'
            : '网页版需要保持页面打开才能收到提醒。'}
        </small>
      )}
    </div>
  )
}
function TaskReceipt({ job }: { job: NonNullable<Message['job']> }) {
  const c = useApp()
  const { w, ag } = c
  const running = job.status === 'queued' || job.status === 'running'
  const remote = w.status?.pairedId === job.host
  const present = w.status?.deviceId === job.host || remote
  const live = present && remote === ag.remote ? ag.board.jobs.find((x) => x.id === job.id) : undefined
  const doc = job.document ? w.documents.find((d) => d.id === job.document && d.data.active) : undefined
  const inspect = () => {
    if (!present) {
      c.toast('请在创建任务的设备上打开，或连接原来的 Linux 服务器。')
      return
    }
    if (remote !== ag.remote) ag.choose(remote)
    if (job.handoff || (running && job.mode === 'browse')) c.openBrowser(job.id)
    else c.openJob(job.id)
  }
  const attach = () => {
    if (!doc) return
    if (c.files.some((f) => f.name === doc.data.name)) {
      c.focus()
      return
    }
    if (c.files.length >= 5) {
      c.toast('每条消息最多添加 5 个文件')
      return
    }
    if (c.files.reduce((n, f) => n + f.content.length, 0) + doc.data.text.length > 120000) {
      c.toast('附件文字总计超过 12 万字，请分开发送')
      return
    }
    c.setFiles((list) => [
      ...list,
      {
        name: doc.data.name,
        content: doc.data.text.slice(0, 120000),
        clipped: doc.data.text.length > 120000,
      },
    ])
    c.focus()
  }
  return (
    <div className="task-receipt">
      <button className="soft-blue small" onClick={inspect}>
        {running ? <Spinner /> : <FileText />}
        {job.handoff
          ? '返回浏览器'
          : job.status === 'waiting'
            ? '前往核对'
            : job.status === 'done'
              ? '查看结果'
              : running
                ? '查看进度'
                : '查看任务'}
        <ChevronRight />
      </button>
      {running && live && (
        <small>
          {job.mode === 'browse' ? '后台浏览 · ' : ''}
          {live.info}
        </small>
      )}
      {job.links?.map((link) => (
        <span className="domestic-link" key={link.url}>
          <SafeLink href={link.url}>{link.title} ↗</SafeLink>
        </span>
      ))}
      {doc && (
        <button className="subtle small" onClick={attach}>
          <Paperclip />
          引用报告
        </button>
      )}
    </div>
  )
}

function NoticeActions({ notice: n }: { notice: NonNullable<Message['notice']> }) {
  const c = useApp()
  if (n.topic === 'morning')
    return (
      <div className="response-links">
        <button className="subtle small" onClick={() => c.tasks(n.date)}>
          <CalendarDays />
          看看日程
        </button>
      </div>
    )
  const t = c.w.tasks.find((x) => x.id === n.task)
  if (!t || n.topic === 'result') return null
  if (t.data.done || t.version !== n.revision)
    return <small className="meta">{t.data.done ? '这件事已完成' : '日程已更新'}</small>
  const proposal = n.date && n.time && n.topic === 'collision'
  return (
    <div className="response-links">
      {n.topic === 'follow' && (
        <button className="soft-blue small" onClick={() => void c.toggleTask(t)}>
          办好了
        </button>
      )}
      <button
        className="subtle small"
        onClick={() => c.editTask(proposal ? { ...t.data, date: n.date!, time: n.time! } : t.data, t.id)}
      >
        <CalendarDays />
        {proposal ? '查看改到 ' + n.time + ' 的安排' : n.topic === 'soon' ? '查看安排' : '调整时间'}
      </button>
    </div>
  )
}

function PauseControlCard({ pause, msg }: { pause: PauseRequest; msg: Message }) {
  const c = useApp()
  const [feedback, setFeedback] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const snapshots = useMemo(() => extractFileSnapshots(msg.traces), [msg.traces])

  const decide = async (decision: PauseDecision) => {
    setSubmitting(true)
    try {
      await c.respondPause(decision, feedback)
    } finally {
      setSubmitting(false)
    }
  }

  const kindBadge =
    pause.kind === 'decision_point'
      ? '关键决策点自动暂停'
      : pause.kind === 'milestone'
        ? '阶段检查点'
        : pause.kind === 'step'
          ? '单步检查点'
          : '已由你暂停'

  const quickChips = ['换更简洁方案', '只分析先别改文件', '先运行测试验证']

  return (
    <div className="pause-card" role="dialog" aria-label={pause.title}>
      <div className="pause-card-head">
        <span className={'pause-badge kind-' + pause.kind}>{kindBadge}</span>
        <strong>{pause.title}</strong>
        <small>
          已完成 {pause.completedTools} 次工具 · {pause.partialChars} 字
        </small>
      </div>
      {pause.summary && <p className="pause-summary">{pause.summary}</p>}
      {pause.plannedTools && pause.plannedTools.length > 0 && (
        <div className="pause-planned-list" aria-label="即将执行的操作">
          <span>待执行：</span>
          {pause.plannedTools.map((item, idx) => (
            <code key={idx}>{item}</code>
          ))}
        </div>
      )}
      {snapshots.length > 0 && (
        <div className="pause-snapshots">
          <span className="pause-snap-label">已产生的可撤销文件修改：</span>
          <div className="pause-snap-list">
            {snapshots.map((snap) => {
              const undone = !!c.rolledBackSnapshots[snap.snapshotId]
              return (
                <button
                  key={snap.snapshotId}
                  type="button"
                  className={'pause-snap-btn' + (undone ? ' undone' : '')}
                  onClick={() => void c.toggleSnapshotRollback(snap.snapshotId, snap.name)}
                >
                  <Undo2 size={12} />
                  <span>
                    {snap.name} · {undone ? '重做修改' : '撤销修改'}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}
      <textarea
        className="pause-feedback-input"
        rows={2}
        placeholder="输入你的反馈、调整要求或补充条件（留空则直接继续执行）…"
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
      />
      <div className="pause-quick-chips">
        {quickChips.map((chip) => (
          <button
            key={chip}
            type="button"
            className="pause-chip"
            onClick={() => setFeedback((prev) => (prev.trim() ? `${prev.trim()}；${chip}` : chip))}
          >
            {chip}
          </button>
        ))}
      </div>
      <div className="pause-actions">
        <button
          type="button"
          className="primary small"
          disabled={submitting}
          onClick={() => void decide('continue')}
        >
          <Play size={13} />
          <span>{feedback.trim() ? '带反馈继续' : '继续执行'}</span>
        </button>
        <button
          type="button"
          className="soft-blue small"
          disabled={submitting}
          onClick={() => void decide('abort_save')}
        >
          <Save size={13} />
          <span>中止并保存</span>
        </button>
        <button
          type="button"
          className="subtle small"
          disabled={submitting}
          onClick={() => void decide('restart')}
        >
          <RotateCcw size={13} />
          <span>重新开始</span>
        </button>
        <button
          type="button"
          className="bare small pause-abandon-btn"
          disabled={submitting}
          onClick={() => void decide('abandon')}
        >
          <Trash2 size={13} />
          <span>放弃</span>
        </button>
      </div>
    </div>
  )
}

function PartialSaveBar({ msg }: { msg: Message }) {
  const c = useApp()
  const [showInput, setShowInput] = useState(false)
  const [fb, setFb] = useState('')
  const snapshots = useMemo(() => extractFileSnapshots(msg.traces), [msg.traces])

  return (
    <div className="partial-save-bar" role="region" aria-label="已保存进度操作">
      <div className="partial-save-head">
        <span className="meta">
          {msg.pausedSaved ? msg.pauseReason || '已中止并保留已完成内容' : '已停止生成'}
        </span>
        <div className="partial-save-btns">
          <button
            type="button"
            className="soft-blue small"
            disabled={!!c.draftReply}
            onClick={() => {
              if (showInput && fb.trim()) {
                c.continueFromSaved(msg, fb)
                setFb('')
                setShowInput(false)
              } else {
                c.continueFromSaved(msg)
              }
            }}
          >
            <Play size={12} />
            <span>继续完成</span>
          </button>
          <button
            type="button"
            className="subtle small"
            disabled={!!c.draftReply}
            onClick={() => setShowInput((v) => !v)}
          >
            <span>带反馈继续</span>
          </button>
          <button
            type="button"
            className="subtle small"
            disabled={!!c.draftReply}
            onClick={() => void c.restartExchange(msg)}
          >
            <RotateCcw size={12} />
            <span>重新开始</span>
          </button>
        </div>
      </div>
      {showInput && (
        <div className="partial-feedback-row">
          <input
            type="text"
            placeholder="补充调整意见后点击继续…"
            value={fb}
            onChange={(e) => setFb(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && fb.trim()) {
                c.continueFromSaved(msg, fb)
                setFb('')
                setShowInput(false)
              }
            }}
          />
          <button
            type="button"
            className="primary small"
            disabled={!fb.trim() || !!c.draftReply}
            onClick={() => {
              c.continueFromSaved(msg, fb)
              setFb('')
              setShowInput(false)
            }}
          >
            发送继续
          </button>
        </div>
      )}
      {snapshots.length > 0 && (
        <div className="pause-snap-list">
          {snapshots.map((snap) => {
            const undone = !!c.rolledBackSnapshots[snap.snapshotId]
            return (
              <button
                key={snap.snapshotId}
                type="button"
                className={'pause-snap-btn' + (undone ? ' undone' : '')}
                onClick={() => void c.toggleSnapshotRollback(snap.snapshotId, snap.name)}
              >
                <Undo2 size={12} />
                <span>
                  {snap.name} · {undone ? '重做修改' : '撤销修改'}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ApprovalCard({ apr }: { apr: ApprovalRequest }) {
  const c = useApp()
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submit = async (decision: 'approve' | 'approve_session' | 'reject') => {
    setSubmitting(true)
    try {
      await c.handleApproval(decision, note, apr.id)
    } finally {
      setSubmitting(false)
    }
  }
  const isHigh = apr.risk === 'high'
  const cmdPreview = formatApprovalCommand(apr)
  return (
    <div className={'approval-card' + (isHigh ? ' high' : '')} role="alertdialog" aria-label={apr.title}>
      <div className="approval-head">
        <span className="approval-badge">{isHigh ? '高危操作' : '需要确认'}</span>
        <strong>{apr.title}</strong>
      </div>
      {cmdPreview ? (
        <>
          {cmdPreview.meta.length > 0 && (
            <p className="approval-meta">{cmdPreview.meta.join(' · ')}</p>
          )}
          {cmdPreview.code && <pre className="approval-diff approval-code">{cmdPreview.code}</pre>}
        </>
      ) : (
        apr.summary && <p className="approval-summary">{apr.summary}</p>
      )}
      {apr.diff && <DiffCodeView text={apr.diff} className="approval-diff" />}
      <input
        className="approval-note"
        placeholder="可选：拒绝原因或补充说明（回传给 Agent）"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="approval-actions">
        <button className="primary small" disabled={submitting} onClick={() => void submit('approve')}>
          允许本次
        </button>
        {apr.allowSession && !isHigh && (
          <button
            className="subtle small"
            disabled={submitting}
            onClick={() => void submit('approve_session')}
          >
            本会话允许 {apr.tool}
          </button>
        )}
        <button className="bare small" disabled={submitting} onClick={() => void submit('reject')}>
          拒绝
        </button>
      </div>
    </div>
  )
}

function ToolTraces({ traces }: { traces: AgentTrace[] }) {
  const c = useApp()
  const riskLabel = (r?: string) => (r === 'high' ? '高危' : r === 'medium' ? '需审批' : '自动')
  const statusLabel = (s: AgentTrace['status']) =>
    ({ running: '执行中', waiting: '等待审批', done: '已完成', error: '失败', denied: '已拒绝' })[s]
  return (
    <div className="react-traces">
      {traces.map((t) => {
        const formattedArgs = formatTraceArgs(t.name, t.args)
        const formattedOut = formatTraceOutput(t.name, t.output)
        const head = summarizeTraceHeader(t.name, t.args, t.output)
        const artifactId = resolveTraceArtifactId(t)
        const outIsDiff = isUnifiedDiffText(formattedOut)
        return (
          <details className={'trace-card ' + t.status} key={t.id}>
            <summary>
              {t.status === 'running' && <Spinner />}
              <span className="trace-name">{t.name}</span>
              {head.target && (
                <span className="trace-target" title={head.target}>
                  {head.target}
                </span>
              )}
              {typeof head.added === 'number' && typeof head.removed === 'number' && (
                <span className="trace-diff-stat">
                  <i className="add">+{head.added}</i>
                  <i className="del">-{head.removed}</i>
                </span>
              )}
              {head.badge && <span className="trace-badge">{head.badge}</span>}
              <span className={'trace-risk ' + (t.risk || 'auto')}>{riskLabel(t.risk)}</span>
              <span className="trace-meta">
                {statusLabel(t.status)}
                {typeof t.durationMs === 'number' ? ` · ${formatDurationMs(t.durationMs)}` : ''}
              </span>
            </summary>
            <div className="trace-body">
              {formattedArgs && (
                <>
                  <div className="trace-section-head">
                    <small>
                      {formattedArgs.label}
                      {formattedArgs.meta.length > 0 ? ` · ${formattedArgs.meta.join(' · ')}` : ''}
                    </small>
                    {artifactId && (
                      <button
                        type="button"
                        className="trace-open-btn"
                        onClick={() => c.openArtifacts(artifactId)}
                      >
                        查看完整产出
                      </button>
                    )}
                  </div>
                  {formattedArgs.isDiff ? (
                    <DiffCodeView text={formattedArgs.code} />
                  ) : (
                    <pre className="trace-code">{formattedArgs.code}</pre>
                  )}
                </>
              )}
              {formattedOut && (
                <>
                  <small>输出</small>
                  {outIsDiff ? (
                    <DiffCodeView text={formattedOut} />
                  ) : (
                    <pre className="trace-code">{formattedOut}</pre>
                  )}
                </>
              )}
            </div>
          </details>
        )
      })}
    </div>
  )
}

function ThinkingCard({
  step,
  totalSteps,
  text,
  active,
}: {
  step: number
  totalSteps: number
  text: string
  active: boolean
}) {
  const [open, setOpen] = useState(active)
  const preRef = useRef<HTMLPreElement>(null)
  const prevActiveRef = useRef(active)

  useEffect(() => {
    if (active && !prevActiveRef.current) setOpen(true)
    else if (!active && prevActiveRef.current) setOpen(false)
    prevActiveRef.current = active
  }, [active])

  useLayoutEffect(() => {
    if (active && open && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight
    }
  }, [active, open, text])

  const label = totalSteps > 1 ? `思考过程 · 第 ${step} 轮` : '思考过程'
  return (
    <div className={'react-thinking' + (open ? ' open' : '') + (active ? ' active' : '')}>
      <button
        type="button"
        className="react-thinking-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronRight size={14} className={'thinking-chevron' + (open ? ' rot' : '')} />
        <span className="thinking-label">{label}</span>
        {active && (
          <span className="thinking-live-badge">
            <Spinner />
            <span>思考中…</span>
          </span>
        )}
      </button>
      {open && <pre ref={preRef}>{text}</pre>}
    </div>
  )
}

function MessageOutputsBar({ m }: { m: Message }) {
  const c = useApp()
  const arts = useMemo(
    () => extractConversationArtifacts([m], c.w.documents),
    [m, c.w.documents],
  )
  const files = useMemo(() => sortDeliverableFiles(arts.files), [arts.files])
  const entries = [
    ...files.map((f) => ({ kind: 'file' as const, f })),
    ...arts.docs.map((d) => ({ kind: 'doc' as const, d })),
  ]
  if (!entries.length) return null
  const shown = entries.slice(0, 4)
  const rest = entries.length - shown.length

  return (
    <div className="msg-outputs-bar" aria-label="本条产出文件">
      {shown.map((entry) => {
        if (entry.kind === 'file') {
          const { f } = entry
          const pk = classifyPreviewKind(f.ext || f.name)
          const rich = isRichPreviewKind(pk)
          const ChipIcon =
            pk === 'html'
              ? Play
              : pk === 'image' || pk === 'svg'
                ? ImageIcon
                : pk === 'pdf' || pk === 'markdown' || pk === 'docx' || pk === 'csv'
                  ? FileText
                  : FileCode2
          return (
            <div className={'msg-output-chip' + (rich ? ' is-rich' : '')} key={f.id}>
              <button
                type="button"
                className="msg-output-chip-main"
                title={`在 Agent 内打开 ${f.name}`}
                onClick={() => c.openArtifacts(f.id, { preview: rich })}
              >
                <ChipIcon size={13} />
                <span className="msg-output-chip-name">{f.name}</span>
                {rich && <small>{pk === 'html' ? '运行' : '预览'}</small>}
              </button>
              {rich && (
                <button
                  type="button"
                  className="msg-output-chip-fs"
                  aria-label={`全屏打开 ${f.name}`}
                  title="全屏预览"
                  onClick={() => c.openArtifacts(f.id, { preview: true, fullscreen: true })}
                >
                  <Maximize2 size={11} />
                </button>
              )}
            </div>
          )
        }
        const { d } = entry
        return (
          <div className="msg-output-chip" key={d.id}>
            <button
              type="button"
              className="msg-output-chip-main"
              onClick={() => c.openArtifacts(d.id)}
            >
              <FileText size={13} />
              <span className="msg-output-chip-name">{d.name}</span>
              <small>文档</small>
            </button>
          </div>
        )
      })}
      {rest > 0 && (
        <button
          type="button"
          className="msg-output-more"
          onClick={() => c.openArtifacts()}
        >
          +{rest} 更多产出
        </button>
      )}
    </div>
  )
}

function MessageView({
  m,
  promptText,
  last,
  loading,
  activeThinkingStep,
  liveApproval,
}: {
  m: Message
  promptText?: string
  last?: boolean
  loading?: boolean
  activeThinkingStep?: number | null
  liveApproval?: ApprovalRequest | null
}) {
  const c = useApp()
  const user = m.role === 'user'
  const fav = c.w.favorites.some((f) => f.data.messageId === m.id)
  const gen = m.origin === 'model'
  const timeline = !user ? buildReactTimeline(m) : []
  const totalThinkingSteps = timeline.filter((g) => !!g.thinking).length
  const shownApproval = liveApproval !== undefined ? liveApproval : c.pendingApproval
  return (
    <article id={'message-' + m.id} className={'message ' + (user ? 'you' : 'assistant')}>
      {!user && <Whale />}
      <div className="message-col">
        {!user && m.opening && (
          <span className="from-source opening-badge">由 {c.profile.name} 发起的会话</span>
        )}
        {m.cited && user && (
          <span className="from-source">
            <Link2 size={13} />
            本次引用 · {m.cited}
          </span>
        )}
        {!!m.files?.some((f) => isImageAttachment(f) && f.dataUrl) && (
          <div className="msg-image-grid">
            {m.files
              .filter((f) => isImageAttachment(f) && f.dataUrl)
              .map((f, i) => (
                <button
                  type="button"
                  className="msg-image-thumb"
                  key={i}
                  title={f.name}
                  onClick={() =>
                    c.setModal({
                      type: 'image',
                      title: f.name,
                      src: f.dataUrl!,
                      width: f.width,
                      height: f.height,
                    })
                  }
                >
                  <img src={f.dataUrl} alt={f.name} loading="lazy" />
                </button>
              ))}
          </div>
        )}
        {m.files
          ?.filter((f) => !isImageAttachment(f))
          .map((f, i) => (
            <button
              className="attached"
              key={i}
              onClick={() => c.setModal({ type: 'text', title: f.name, body: f.content })}
            >
              <FileText />
              <span>{f.name}</span>
              <small>{f.content.length} 字</small>
            </button>
          ))}
        {!user && timeline.length > 0 && (
          <ThinkingProcessView
            message={m}
            promptText={promptText}
            loading={loading}
            paused={!!loading && !!c.pendingPause}
            activeThinkingStep={activeThinkingStep}
            defaultExpanded={!!loading}
            renderRawTimeline={() => (
              <div className="react-timeline">
                {timeline.map((group) => (
                  <Fragment key={group.step}>
                    {group.thinking && (
                      <ThinkingCard
                        step={group.step}
                        totalSteps={totalThinkingSteps}
                        text={group.thinking}
                        active={!!loading && activeThinkingStep === group.step}
                      />
                    )}
                    {group.traces.length > 0 && <ToolTraces traces={group.traces} />}
                  </Fragment>
                ))}
              </div>
            )}
          />
        )}
        {loading && c.pendingPause && <PauseControlCard pause={c.pendingPause} msg={m} />}
        {loading && !c.pendingPause && shownApproval && <ApprovalCard apr={shownApproval} />}
        {m.text && (user ? <div className="user-bubble">{m.text}</div> : <Markdown text={m.text} />)}
        {!user && !loading && <MessageOutputsBar m={m} />}
        {loading && !m.text && !timeline.length && (
          <div className="generating" aria-hidden="true">
            <div className="loader-dots">
              <b />
              <b />
              <b />
            </div>
          </div>
        )}
        {m.job && <TaskReceipt job={m.job} />}
        {m.notice && <NoticeActions notice={m.notice} />}
        {!loading && (m.pausedSaved || m.stopped) && !user && <PartialSaveBar msg={m} />}
        {!loading && (m.pausedSaved || m.stopped) && user && <span className="meta">已停止生成</span>}
        {m.error && (
          <p className="error">
            <CircleAlert size={16} />
            {m.error}
          </p>
        )}
        {m.suggestions?.map((s, i) => (
          <SuggestionCard key={i} m={m} s={s} n={i} />
        ))}
        {(m.link || m.setup) && (
          <div className="response-links">
            {m.link === 'tasks' && (
              <button className="subtle small" onClick={() => c.tasks()}>
                <CalendarDays />
                查看日程
              </button>
            )}
            {m.link === 'memories' && (
              <button className="subtle small" onClick={() => c.memories()}>
                <Brain />
                我的记忆
              </button>
            )}
            {(m.link === 'connect' || m.setup) && !c.w.readyForModel && (
              <button className="soft-blue small" onClick={() => c.settings()}>
                <KeyRound />
                连接模型
              </button>
            )}
            {(m.setup || m.error) && c.w.readyForModel && last && (
              <button className="primary small" onClick={() => void c.send('', true)}>
                重新回答
              </button>
            )}
          </div>
        )}
        {!loading && (
          <div className="msg-actions">
            {m.text && (
              <Icon label="复制消息" onClick={() => void c.copy(m.text)}>
                <Copy />
              </Icon>
            )}
            {!user && m.text && (
              <>
                <Icon
                  label={fav ? '取消收藏' : '收藏消息'}
                  className={fav ? 'fav' : ''}
                  onClick={() => void c.favorite(m)}
                >
                  <Star fill={fav ? 'currentColor' : 'none'} />
                </Icon>
                <Icon
                  label={c.voiceId === m.id ? '停止朗读' : '朗读消息'}
                  onClick={() => c.speak(m.id, m.text)}
                >
                  {c.voiceId === m.id ? <VolumeX /> : <Volume2 />}
                </Icon>
                <Icon
                  label="保存为记忆"
                  onClick={() =>
                    c.editMemory({ ...blankMemory, text: m.text.slice(0, 4000), category: '其他' })
                  }
                >
                  <BookPlus />
                </Icon>
              </>
            )}
            {user && (
              <Icon
                label="重新编辑"
                onClick={() => {
                  c.setDraft(m.text)
                  c.setFiles(m.files ?? [])
                  c.focus()
                }}
              >
                <Pencil />
              </Icon>
            )}
            {(user || m.notice) && !c.draftReply && (
              <Icon
                label={m.notice ? '移除这条提醒' : '移除这轮消息'}
                onClick={() => c.removeExchange(m)}
              >
                <Trash2 />
              </Icon>
            )}
            {last && gen && !m.opening && !c.draftReply && !m.suggestions?.some((s) => s.savedId) && (
              <Icon label="重新生成" onClick={() => void c.send('', true)}>
                <RefreshCw />
              </Icon>
            )}
            {last && user && !c.draftReply && (
              <button className="bare small" onClick={() => void c.send('', true)}>
                继续回答
              </button>
            )}
            {!user && m.origin === 'model' && m.model && (
              <span className="msg-model-tag" title={'本条回复由 ' + m.model + ' 生成'}>
                {m.model}
              </span>
            )}
            {!!m.at && <time>{clock(new Date(m.at))}</time>}
          </div>
        )}
      </div>
    </article>
  )
}

function Thread() {
  const c = useApp()
  const { chat, draftReply, anchor, setAnchor } = c
  const surface = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(false)
  const follow = useThreadFollow(surface, 90, setAway)
  const [limit, setLimit] = useState(48)
  useLayoutEffect(() => {
    if (!anchor) return
    const index = chat.messages.findIndex((m) => m.id === anchor.message)
    if (index < 0) {
      setAnchor(null)
      return
    }
    follow.current = false
    const needed = chat.messages.length - index
    if (needed > limit) {
      setLimit(needed + 2)
      return
    }
    const item = document.getElementById('message-' + anchor.message)
    if (item) {
      item.scrollIntoView({ block: 'center' })
      item.classList.remove('located')
      void item.offsetWidth
      item.classList.add('located')
    }
    setAnchor(null)
  }, [anchor, chat.messages, limit, setAnchor])
  const activeBgLive =
    c.bgThreadLive &&
    c.bgThreadLive.scope === c.w.scope &&
    c.bgThreadLive.threadId === c.w.threadId
      ? c.bgThreadLive
      : null
  const activeThread = c.w.threadId
    ? c.w.threads.find((t) => t.id === c.w.threadId)
    : undefined
  const taskGroupId = activeBgLive?.groupId || activeThread?.data.groupId || ''
  const taskGroupName =
    c.w.groups.find((g) => g.id === taskGroupId)?.data.name ||
    activeBgLive?.groupName ||
    '群聊'
  const liveOverlay = draftReply
    ? {
        question: draftReply.question,
        msg: draftReply.msg,
        activeThinkingStep: draftReply.activeThinkingStep,
        approval: c.pendingApproval,
      }
    : activeBgLive
      ? {
          question: activeBgLive.questionId,
          msg: activeBgLive.msg,
          activeThinkingStep: activeBgLive.activeThinkingStep,
          approval: activeBgLive.pendingApproval,
        }
      : null
  useLayoutEffect(() => {
    const el = surface.current
    if (el && follow.current && !anchor) el.scrollTop = el.scrollHeight
  }, [chat.messages, liveOverlay, anchor, c.greetingNote?.key])
  const streaming = !!liveOverlay
  const isEmpty = !chat.messages.length && !liveOverlay && !taskGroupId
  const starterPrompts = [
    { icon: Code2, label: '梳理代码结构', prompt: '梳理当前项目代码结构与核心模块依赖' },
    { icon: FileText, label: '研读工作区文档', prompt: '分析附带文档并提炼核心论点与关键数据' },
    { icon: Sparkles, label: '制定执行方案', prompt: '拆解当前目标并制定分阶段执行计划' },
  ]
  const deskProject = c.w.projectName(c.profile.projectId)
  const hasActionNote = !!c.greetingNote?.action
  const deskHeading = hasActionNote
    ? c.greetingNote?.lines?.[0] || c.profile.name
    : c.profile.name
  const openGreetingAction = () => {
    const action = c.greetingNote?.action
    if (!action) return
    if (action.kind === 'job') {
      if (c.ag.board.jobs.find((j) => j.id === action.id)?.handoff) c.openBrowser(action.id)
      else c.openJob(action.id)
    } else {
      const task = c.w.tasks.find((r) => r.id === action.id)
      if (task) c.editTask(task.data, task.id)
      else c.tasks()
    }
  }
  return (
    <div className={'thread' + (isEmpty ? ' is-empty' : '')}>
      {isEmpty ? (
        <main className="focus-hero">
          <div className="focus-hero-inner">
            <header className="desk-masthead">
              <div className="desk-title-row">
                <div className="desk-identity-line">
                  <h1 className="focus-hero-title">{deskHeading}</h1>
                  <span className="desk-context-meta">
                    {deskProject}
                    {c.profile.role ? ` · ${c.profile.role}` : ''}
                  </span>
                </div>
                {hasActionNote && c.greetingNote?.action && (
                  <button type="button" className="text-button focus-hero-link" onClick={openGreetingAction}>
                    {c.greetingNote.action.label}
                    <ChevronRight size={14} />
                  </button>
                )}
              </div>
            </header>
            <div className="focus-hero-composer">
              <InputBox />
            </div>
            <div className="desk-quick-bar">
              <nav className="desk-quick-actions" aria-label="快捷指令">
                {starterPrompts.map((item) => {
                  const QuickIcon = item.icon
                  return (
                    <button
                      key={item.label}
                      type="button"
                      className="desk-quick-btn"
                      onClick={() => {
                        c.setDraft(item.prompt)
                        c.focus()
                      }}
                    >
                      <QuickIcon size={13} />
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </nav>
              <span className="desk-shortcut-hint">
                <kbd>Ctrl K</kbd> 搜索 · <kbd>@</kbd> 能力 · <kbd>/</kbd> 模式
              </span>
            </div>
          </div>
        </main>
      ) : (
        <>
          {taskGroupId && (
            <div
              className={'group-task-banner' + (activeBgLive ? ' live ' + activeBgLive.status : '')}
              role="region"
              aria-label="群聊分工任务状态"
            >
              <div className="group-task-banner-info">
                {activeBgLive ? <Spinner /> : <UsersRound size={15} />}
                <strong>
                  {activeBgLive
                    ? activeBgLive.status === 'waiting'
                      ? '等待确认操作'
                      : '正在执行群聊分工任务'
                    : '群聊分工任务记录'}
                </strong>
                <span>来自「{taskGroupName}」</span>
              </div>
              <div className="group-task-banner-actions">
                {activeBgLive && (
                  <button
                    type="button"
                    className="subtle small"
                    onClick={() =>
                      void c.stopGroupTask(
                        activeBgLive.groupId,
                        activeBgLive.roundId,
                        activeBgLive.taskId,
                      )
                    }
                  >
                    <Square size={12} />
                    停止任务
                  </button>
                )}
                <button
                  type="button"
                  className="subtle small"
                  onClick={() => c.switchDesk(taskGroupId, true)}
                >
                  <ArrowLeft size={13} />
                  返回群聊
                </button>
              </div>
            </div>
          )}
          <main className="messages" ref={surface}>
            <div className="thread-width">
              {chat && chat.messages.length > limit && (
                <button
                  className="subtle small history-older"
                  onClick={() => {
                    const el = surface.current
                    if (!el) return
                    const dist = el.scrollHeight - el.scrollTop
                    setLimit((n) => n + 48)
                    requestAnimationFrame(() => {
                      el.scrollTop = el.scrollHeight - dist
                    })
                  }}
                >
                  加载更早消息
                </button>
              )}
              {chat.messages.map((m, index) =>
                index < chat.messages.length - limit || m.id === liveOverlay?.msg.id ? null : (
                  <Fragment key={m.id}>
                    {m.intro && index === 0 ? (
                      <CheckInMessage info={{ key: 'intro', ...m.intro }} stored />
                    ) : (
                      !!m.at &&
                      (index === 0 || m.at - chat.messages[index - 1].at > 1000 * 60 * 90) && (
                        <div className="time-gap">{readableTime(new Date(m.at), c.now)}</div>
                      )
                    )}
                    <MessageView
                      m={m}
                      promptText={
                        m.role === 'assistant' && index > 0 && chat.messages[index - 1]?.role === 'user'
                          ? chat.messages[index - 1].text
                          : undefined
                      }
                      last={index === chat.messages.length - 1 && !streaming}
                    />
                    {liveOverlay?.question === m.id && (
                      <MessageView
                        m={liveOverlay.msg}
                        promptText={m.role === 'user' ? m.text : undefined}
                        loading
                        activeThinkingStep={liveOverlay.activeThinkingStep}
                        liveApproval={liveOverlay.approval}
                      />
                    )}
                  </Fragment>
                ),
              )}
              {c.greetingNote && <CheckInMessage key={c.greetingNote.key} info={c.greetingNote} />}
            </div>
          </main>
          <div className="thread-input">
            {away && (
              <Icon
                label="回到底部"
                className="go-end"
                onClick={() => {
                  if (surface.current) surface.current.scrollTop = surface.current.scrollHeight
                }}
              >
                <ChevronDown />
              </Icon>
            )}
            <InputBox />
          </div>
        </>
      )}
    </div>
  )
}

export function ChatSurface() {
  const c = useApp()
  const activeBgLive =
    c.bgThreadLive &&
    c.bgThreadLive.scope === c.w.scope &&
    c.bgThreadLive.threadId === c.w.threadId
      ? c.bgThreadLive
      : null
  const liveMsg = c.draftReply?.msg ?? activeBgLive?.msg
  const artifacts = useMemo(() => {
    const msgs = liveMsg ? [...c.chat.messages, liveMsg] : c.chat.messages
    return extractConversationArtifacts(msgs, c.w.documents)
  }, [c.chat.messages, liveMsg, c.w.documents])

  return (
    <div
      className={'chat-surface' + (c.artifactsOpen ? ' with-artifacts' : '')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          c.setDragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) c.setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        c.setDragging(false)
        void c.addFiles(e.dataTransfer.files)
      }}
    >
      <Thread />
      {c.artifactsOpen && (
        <Suspense fallback={null}>
          <ArtifactsPanel artifacts={artifacts} />
        </Suspense>
      )}
    </div>
  )
}
