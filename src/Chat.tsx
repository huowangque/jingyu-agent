import { useThreadFollow } from './useThreadFollow'
import { CitationBar } from './CompanyView'
import { Link2 } from 'lucide-react'
import type { CheckIn } from './checkin'
import { ArrowUp } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, Fragment, type KeyboardEvent } from 'react'
import {
  Trash2,
  Globe,
  Sun,
  FileText,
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
  Bot,
  ListChecks,
  Zap,
  MessageSquare,
  Check,
  Code2,
} from 'lucide-react'
import { useApp } from './controller'
import type { ExecMode } from './types'
import { skillOp, sshOp } from './api'
import {
  applyPickerInsertion,
  buildPickerItems,
  filterPickerItems,
  findComposerTrigger,
  type PickerItem,
} from './composerPicker'
import { formatTokens } from './contextUsage'
import { ComposerModelControls } from './ChatControls'
import { Icon, Markdown, Spinner, Whale, SafeLink } from './ui'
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
import { supported } from './files'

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
  const composing = useRef(false)
  const lastIME = useRef(0)
  const active = !!c.draftReply
  const canSend = draft.trim() || files.length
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
  }, [modalOpen])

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
  return (
    <div className="compose-area">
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
            {files.map((f, i) => (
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
            ))}
            {reading && (
              <span className="reading">
                <Spinner />
                正在提取文字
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
          placeholder={
            c.dragging
              ? '松开以添加文件'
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
            if (e.clipboardData.files.length) {
              e.preventDefault()
              void c.addFiles(e.clipboardData.files)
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
                      上传文件<small>PDF、Word、表格等</small>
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
            {(() => {
              const curMode: ExecMode = c.profile.execMode ?? (c.profile.agent ? 'auto' : 'ask')
              const modeOptions: { id: ExecMode; label: string; desc: string; Icon: typeof Bot }[] = [
                { id: 'auto', label: '自主执行', desc: '默认 ReAct，中/高风险先确认', Icon: Bot },
                { id: 'plan', label: '先规划', desc: '只读检索与代码图谱，禁止写入', Icon: ListChecks },
                { id: 'yolo', label: '全自动', desc: '免审批直接执行，请谨慎使用', Icon: Zap },
                { id: 'ask', label: '仅问答', desc: '关闭工具调用，直接回答问题', Icon: MessageSquare },
              ]
              const activeOpt = modeOptions.find((m) => m.id === curMode) ?? modeOptions[0]
              const ModeIcon = activeOpt.Icon
              return (
                <div className="exec-mode-menu" data-menu="">
                  <button
                    type="button"
                    className={'exec-mode-btn mode-' + curMode}
                    aria-label="任务执行方式"
                    aria-expanded={menu === 'exec'}
                    title={'当前执行方式：' + activeOpt.label + '（点击切换）'}
                    onClick={() => setMenu(menu === 'exec' ? '' : 'exec')}
                  >
                    <ModeIcon size={14} />
                    <span>{activeOpt.label}</span>
                    <ChevronDown size={12} />
                  </button>
                  {menu === 'exec' && (
                    <div className="popup exec-mode-pop" role="menu" aria-label="选择任务执行方式">
                      <div className="exec-mode-head">任务执行方式</div>
                      {modeOptions.map((opt) => {
                        const OptI = opt.Icon
                        const selected = opt.id === curMode
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            className={'exec-mode-option' + (selected ? ' active mode-' + opt.id : '')}
                            onClick={() => {
                              setMenu('')
                              void c.setExecMode(opt.id)
                            }}
                          >
                            <OptI size={15} />
                            <span className="exec-mode-opt-meta">
                              <strong>{opt.label}</strong>
                              <small>{opt.desc}</small>
                            </span>
                            {selected && <Check size={14} />}
                          </button>
                        )
                      })}
                      <div className="popup-rule" />
                      <div className="exec-mode-send-row">
                        <span>运行中发送</span>
                        <div className="exec-mode-seg" role="group" aria-label="运行中发送方式">
                          <button
                            type="button"
                            className={c.prefs.sendMode === 'queue' ? 'active' : ''}
                            aria-pressed={c.prefs.sendMode === 'queue'}
                            onClick={() => c.updatePrefs({ sendMode: 'queue' })}
                          >
                            排队
                          </button>
                          <button
                            type="button"
                            className={c.prefs.sendMode === 'steer' ? 'active' : ''}
                            aria-pressed={c.prefs.sendMode === 'steer'}
                            onClick={() => c.updatePrefs({ sendMode: 'steer' })}
                          >
                            引导
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            })()}
            <ComposerModelControls />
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
                <Icon label="停止生成" className="send" onClick={c.stop}>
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

function ApprovalCard({ apr }: { apr: ApprovalRequest }) {
  const c = useApp()
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submit = async (decision: 'approve' | 'approve_session' | 'reject') => {
    setSubmitting(true)
    try {
      await c.handleApproval(decision, note)
    } finally {
      setSubmitting(false)
    }
  }
  const isHigh = apr.risk === 'high'
  return (
    <div className={'approval-card' + (isHigh ? ' high' : '')} role="alertdialog" aria-label={apr.title}>
      <div className="approval-head">
        <span className="approval-badge">{isHigh ? '高危操作' : '需要确认'}</span>
        <strong>{apr.title}</strong>
      </div>
      {apr.summary && <p className="approval-summary">{apr.summary}</p>}
      {apr.diff && <pre className="approval-diff">{apr.diff}</pre>}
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
  const riskLabel = (r?: string) => (r === 'high' ? '高危' : r === 'medium' ? '需审批' : '自动')
  const statusLabel = (s: AgentTrace['status']) =>
    ({ running: '执行中', waiting: '等待审批', done: '已完成', error: '失败', denied: '已拒绝' })[s]
  return (
    <div className="react-traces">
      {traces.map((t) => (
        <details
          className={'trace-card ' + t.status}
          key={t.id}
          open={t.status === 'error' || t.status === 'denied'}
        >
          <summary>
            {t.status === 'running' && <Spinner />}
            <span className="trace-name">{t.name}</span>
            <span className={'trace-risk ' + (t.risk || 'auto')}>{riskLabel(t.risk)}</span>
            <span className="trace-meta">
              {statusLabel(t.status)}
              {typeof t.durationMs === 'number' ? ` · ${t.durationMs}ms` : ''}
            </span>
          </summary>
          <div className="trace-body">
            {t.args && Object.keys(t.args).length > 0 && (
              <>
                <small>参数</small>
                <pre>{JSON.stringify(t.args, null, 2)}</pre>
              </>
            )}
            {t.output && (
              <>
                <small>输出</small>
                <pre>{t.output}</pre>
              </>
            )}
          </div>
        </details>
      ))}
    </div>
  )
}

function MessageView({ m, last, loading }: { m: Message; last?: boolean; loading?: boolean }) {
  const c = useApp()
  const user = m.role === 'user'
  const fav = c.w.favorites.some((f) => f.data.messageId === m.id)
  const gen = m.origin === 'model'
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
        {m.files?.map((f, i) => (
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
        {!user && m.thinking && (
          <details className="react-thinking" open={!!loading && !m.text}>
            <summary>思考过程{loading && !m.text ? '…' : ''}</summary>
            <pre>{m.thinking}</pre>
          </details>
        )}
        {!user && !!m.traces?.length && <ToolTraces traces={m.traces} />}
        {loading && c.pendingApproval && <ApprovalCard apr={c.pendingApproval} />}
        {m.text && (user ? <div className="user-bubble">{m.text}</div> : <Markdown text={m.text} />)}
        {loading && !m.text && !m.thinking && !m.traces?.length && (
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
        {m.stopped && <span className="meta">已停止生成</span>}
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
  useLayoutEffect(() => {
    const el = surface.current
    if (el && follow.current && !anchor) el.scrollTop = el.scrollHeight
  }, [chat.messages, draftReply, anchor, c.greetingNote?.key])
  const streaming = !!draftReply
  return (
    <div className="thread">
      <main className="messages" ref={surface}>
        <div className={'thread-width' + (!chat.messages.length ? ' first-contact' : '')}>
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
            index < chat.messages.length - limit || m.id === draftReply?.msg.id ? null : (
              <Fragment key={m.id}>
                {m.intro && index === 0 ? (
                  <CheckInMessage info={{ key: 'intro', ...m.intro }} stored />
                ) : (
                  !!m.at &&
                  (index === 0 || m.at - chat.messages[index - 1].at > 1000 * 60 * 90) && (
                    <div className="time-gap">{readableTime(new Date(m.at), c.now)}</div>
                  )
                )}
                <MessageView m={m} last={index === chat.messages.length - 1 && !streaming} />
                {draftReply?.question === m.id && <MessageView m={draftReply.msg} loading />}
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
    </div>
  )
}

export function ChatSurface() {
  const c = useApp()
  return (
    <div
      className="chat-surface"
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
    </div>
  )
}
