import { useThreadFollow } from './useThreadFollow'
import { CitationBar } from './Company'
import { Link2 } from 'lucide-react'
import type { CheckIn } from './checkin'
import { ArrowUp } from 'lucide-react'
import { useLayoutEffect, useRef, useState, Fragment, type KeyboardEvent } from 'react'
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
} from 'lucide-react'
import { useApp } from './controller'
import { Icon, Markdown, Spinner, Whale, SafeLink } from './ui'
import { dateKey, readableTime, when, clock, overdue } from './time'
import { blankTask, blankMemory, type Message, type Task, type Memory, type Suggestion } from './types'
import { supported } from './files'

function InputBox() {
  const c = useApp()
  const { files, area, draft, setDraft, picker, reading, menu, setMenu } = c
  const composing = useRef(false)
  const lastIME = useRef(0)
  const active = !!c.draftReply
  const canSend = draft.trim() || files.length
  useLayoutEffect(() => {
    const a = area.current
    if (!a) return
    a.style.height = 'auto'
    a.style.height = Math.min(a.scrollHeight, 192) + 'px'
  }, [area, draft, c.route])
  const submit = () => {
    if (!active && canSend && !reading) void c.send()
  }
  const handleKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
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
        <textarea
          ref={area}
          rows={1}
          aria-label="消息"
          placeholder={c.dragging ? '松开以添加文件' : '发消息给' + c.profile.name + '…'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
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
                </div>
              )}
            </div>
          </div>
          <div className="tools-right">
            <Icon
              className={'mic' + (c.recording ? ' recording' : '')}
              label={c.recording ? '停止听写' : '语音输入'}
              onClick={() => void c.dictate()}
            >
              {c.recording ? <MicOff /> : <Mic />}
            </Icon>
            {active ? (
              <Icon label="停止生成" className="send" onClick={c.stop}>
                <Square size={16} fill="currentColor" />
              </Icon>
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
            ? '保持鲸屿在托盘运行，即可收到提醒。'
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

function MessageView({ m, last, loading }: { m: Message; last?: boolean; loading?: boolean }) {
  const c = useApp()
  const user = m.role === 'user'
  const fav = c.w.favorites.some((f) => f.data.messageId === m.id)
  const gen = m.origin === 'model'
  return (
    <article id={'message-' + m.id} className={'message ' + (user ? 'you' : 'assistant')}>
      {!user && <Whale />}
      <div className="message-col">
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
        {m.text && (user ? <div className="user-bubble">{m.text}</div> : <Markdown text={m.text} />)}
        {loading && !m.text && (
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
                连接 DeepSeek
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
            {last && gen && !c.draftReply && !m.suggestions?.some((s) => s.savedId) && (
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
