import { CompanyDialog, CiteDialog, AdoptDialog } from './CompanyView'
import { documentProjectId, documentsForProject, SHARED_LIBRARY } from './company'
import { lazy, Suspense, useRef, useState } from 'react'
import {
  AlertCircle,
  Bell,
  BookOpen,
  Bot,
  Brain,
  CalendarDays,
  Download,
  FileText,
  Image as ImageIcon,
  Library,
  MessageCircle,
  Plus,
  Search,
  ShieldCheck,
  Star,
  Trash2,
} from 'lucide-react'
import { useApp } from './controller'
import { Markdown, Badge, Dialog, Empty, Field, Icon, Spinner } from './ui'
import {
  guideText,
  rows,
  clip,
  memoryTypes,
  newRecord,
  type Modal,
  type Task,
  type Memory,
} from './types'
import { addDays, dateKey, orderTasks, overdue, when } from './time'
import { TaskItem } from './Management'
import { jobStatus } from './engine'

const Settings = lazy(() => import('./Settings').then((m) => ({ default: m.Settings })))

type ModalOf<T> = Extract<Modal, { type: T }>
function TaskEditor({ dialog }: { dialog: ModalOf<'task'> }) {
  const c = useApp()
  const [value, setValue] = useState<Task>(dialog.value)
  const [busy, setBusy] = useState(false)
  const [owner, setOwner] = useState(dialog.scope ?? c.w.scope)
  const assignee = c.w.activePeople.find((member) => member.id === owner)
  const assign = !!dialog.assign && !dialog.id && !dialog.proposed
  const taskList =
    owner === 'shared'
      ? c.w.sharedTasks
      : owner === c.w.scope
        ? c.w.tasks
        : rows(
            c.w.all.filter((t) => (t.scope ?? '') === owner),
            'task',
          )
  const original = useRef(taskList.find((t) => t.id === dialog.id)).current
  const update = (d: Partial<Task>) => setValue({ ...value, ...d })
  const close = () => c.setModal(null)
  const save = async () => {
    if (!value.text.trim() || busy) return
    if (!assignee && owner !== 'shared') {
      c.toast('助理已归档，请重新选择')
      return
    }
    setBusy(true)
    try {
      const t = { ...value, text: value.text.trim(), note: value.note?.trim() }
      if (dialog.proposed) {
        await dialog.proposed(t)
        return
      }
      const ok = await c.w.commit({
        ...newRecord('task', t, dialog.id),
        scope: owner,
        expected: original?.version ?? '',
      })
      if (!ok) return
      close()
      if (c.route === 'tasks' && t.date) c.setAgendaDay(t.date)
      if (owner === 'shared') c.toast('共享待办已保存')
      else if (assign)
        c.toast(
          '已加入' + assignee?.profile.name + '的待办',
          () => {
            if (c.switchDesk(owner)) c.tasks(t.date || dateKey())
          },
          '查看',
        )
      else c.toast(dialog.id ? '待办已更新' : '已加入待办', () => c.tasks(t.date || dateKey()), '查看')
    } finally {
      setBusy(false)
    }
  }
  const presets = [
    ['今天', dateKey()],
    ['明天', dateKey(addDays(new Date(), 1))],
    ['后天', dateKey(addDays(new Date(), 2))],
    ['无日期', ''],
  ]
  const conflict =
    value.time &&
    taskList.find(
      (t) =>
        t.id !== dialog.id && !t.data.done && t.data.date === value.date && t.data.time === value.time,
    )
  return (
    <Dialog
      title={dialog.id ? '编辑待办' : dialog.proposed ? '核对日程' : '新建待办'}
      icon={CalendarDays}
      close={close}
      footer={
        <>
          {original && (
            <Icon
              label="删除待办"
              className="danger-text left"
              onClick={() => {
                close()
                void c.removeRow(original)
              }}
            >
              <Trash2 />
            </Icon>
          )}
          <button className="subtle" onClick={close}>
            取消
          </button>
          <button
            form="task-edit"
            disabled={!value.text.trim() || busy}
            className="primary"
            type="submit"
          >
            {busy ? <Spinner /> : '保存'}
          </button>
        </>
      }
    >
      <form
        id="task-edit"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {assign ? (
          <Field name="跟进人" note="发言和备注会保存到所选工作空间，确认后才会创建待办。">
            <select aria-label="跟进人" value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="shared">团队共享 · 所有成员</option>
              {c.w.activePeople.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.profile.name} · 个人空间
                </option>
              ))}
            </select>
          </Field>
        ) : owner === 'shared' ? (
          <p className="subtext">团队共享 · 所有助理可读取此待办</p>
        ) : null}
        <Field name="要做什么">
          <input
            aria-label="待办内容"
            required
            data-autofocus
            placeholder="例如，准备下周的项目演示"
            maxLength={500}
            value={value.text}
            onChange={(e) => update({ text: e.target.value })}
          />
        </Field>
        <div className="form-line equals">
          <Field name="日期">
            <input
              type="date"
              max="9999-12-31"
              value={value.date}
              onChange={(e) => update({ date: e.target.value, time: e.target.value ? value.time : '' })}
            />
          </Field>
          <Field name="提醒时间">
            <input
              type="time"
              value={value.time}
              onChange={(e) => update({ date: value.date || dateKey(), time: e.target.value })}
            />
          </Field>
        </div>
        <div className="filter-chips">
          {presets.map(([s, d]) => (
            <button
              type="button"
              key={s}
              className={value.date === d ? 'active' : ''}
              onClick={() => update({ date: d, time: d ? value.time : '' })}
            >
              {s}
            </button>
          ))}
        </div>
        {conflict && <p className="warning">这个时间已有「{conflict.data.text}」。</p>}
        {overdue(value) && <p className="warning">该时间已过去，保存后会显示为逾期。</p>}
        <Field name="备注">
          <textarea
            placeholder="补充说明、地址或相关资料（可选）"
            maxLength={4000}
            rows={3}
            value={value.note || ''}
            onChange={(e) => update({ note: e.target.value })}
          />
        </Field>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={value.important}
            onChange={(e) => update({ important: e.target.checked })}
          />
          标记为重要
        </label>
        {value.time && (
          <p className="subtext">提醒按本机时间显示，请保持 Windows 客户端在托盘运行或保持网页打开。</p>
        )}
      </form>
    </Dialog>
  )
}
function MemoryEditor({ dialog }: { dialog: ModalOf<'memory'> }) {
  const c = useApp()
  const targetScope = dialog.scope ?? c.w.scope
  const ownerName =
    targetScope === 'shared'
      ? '团队共享'
      : (c.w.people.find((p) => p.id === targetScope)?.profile.name ?? '助理')
  const [m, setM] = useState<Memory>(dialog.value)
  const original = useRef(
    rows(c.w.all, 'memory').find((t) => t.id === dialog.id && (t.scope ?? '') === targetScope),
  ).current
  const [busy, setBusy] = useState(false)
  const close = () => (dialog.back ? c.settings(dialog.back) : c.setModal(null))
  const save = async () => {
    if (!m.text.trim()) return
    if (/\bsk-[a-z0-9_-]{15,}/i.test(m.text)) {
      c.toast('请不要将 API Key 加入记忆。')
      return
    }
    setBusy(true)
    try {
      const data = { ...m, text: m.text.trim(), learned: undefined }
      if (dialog.proposed) {
        await dialog.proposed(data)
        return
      }
      if (
        await c.w.rawCommit({
          ...newRecord('memory', data, dialog.id),
          scope: targetScope,
          expected: original?.version ?? '',
        })
      ) {
        close()
        c.toast('记忆已保存', () => c.settings('soul'), '查看')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={dialog.id ? `编辑记忆 · ${ownerName}` : `新建记忆 · ${ownerName}`}
      icon={Brain}
      close={close}
      footer={
        <>
          <button className="subtle" onClick={close}>
            取消
          </button>
          <button disabled={busy || !m.text.trim()} className="primary" onClick={() => void save()}>
            保存
          </button>
        </>
      }
    >
      <Field name="记忆内容">
        <textarea
          aria-label="记忆内容"
          data-autofocus
          placeholder="例如，我喜欢先看结论，再看具体步骤"
          rows={5}
          maxLength={4000}
          value={m.text}
          onChange={(e) => setM({ ...m, text: e.target.value })}
        />
      </Field>
      <div className="filter-chips">
        {memoryTypes.map((category) => (
          <button
            key={category}
            className={m.category === category ? 'active' : ''}
            onClick={() => setM({ ...m, category })}
          >
            {category}
          </button>
        ))}
      </div>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={m.active}
          onChange={(e) => setM({ ...m, active: e.target.checked })}
        />
        {targetScope === 'shared'
          ? '允许所有助理在对话和已授权的任务中参考'
          : `允许${ownerName}在对话和已授权的任务中参考`}
      </label>
      <p className="subtext">请勿记录密码、银行卡号、API 密钥等敏感内容。</p>
    </Dialog>
  )
}

function SearchAll() {
  const c = useApp()
  const [q, setQ] = useState('')
  const k = q.trim().toLowerCase()
  const found = (s: string) => s.toLowerCase().includes(k)
  const all = [
    ...c.chat.messages
      .filter((m) => found(m.text) || m.files?.some((f) => found(f.name) || found(f.content)))
      .map((m) => ({
        title: m.text || m.files?.[0].name || '附件',
        desc: m.role === 'user' ? '我的消息' : c.profile.name + '回复',
        icon: MessageCircle,
        open: () => c.locate(m.id),
        at: m.at,
      })),
    ...c.w.tasks
      .filter((t) => found(t.data.text + (t.data.note || '')))
      .map((t) => ({
        title: t.data.text,
        desc: '待办 · ' + when(t.data),
        icon: CalendarDays,
        open: () => c.editTask(t.data, t.id),
        at: t.at,
      })),
    ...c.w.memories
      .filter((m) => found(m.data.text))
      .map((m) => ({
        title: m.data.text,
        desc: '记忆 · ' + m.data.category,
        icon: Brain,
        open: () => c.editMemory(m.data, m.id),
        at: m.at,
      })),
    ...documentsForProject(c.w.all, c.w.people, c.w.profile.projectId ?? '', true)
      .filter((m) => found(m.data.name + m.data.text))
      .map((m) => {
        const pid = documentProjectId(m, c.w.people)
        const loc = pid === SHARED_LIBRARY ? '跨项目共享' : c.w.projectName(pid)
        return {
          title: m.data.name,
          desc: '资料 · ' + loc,
          icon: FileText,
          open: () => c.setModal({ type: 'text', title: m.data.name, body: m.data.text }),
          at: m.at,
        }
      }),
    ...c.w.favorites
      .filter((m) => found(m.data.text))
      .map((m) => ({
        title: m.data.text,
        desc: '收藏',
        icon: Star,
        open: () => c.setModal({ type: 'text', title: m.data.title, body: m.data.text }),
        at: m.at,
      })),
    ...c.ag.board.jobs
      .filter((t) => found(t.goal))
      .map((t) => ({
        title: t.goal,
        desc: '任务 · ' + jobStatus[t.status],
        icon: Bot,
        open: () => c.openJob(t.id),
        at: t.updated,
      })),
    ...(found('灵核 · Omni使用指南')
      ? [{ title: '灵核使用指南', desc: '使用指南', icon: BookOpen, at: 0, open: c.guide }]
      : []),
  ].sort((a, b) => b.at - a.at)
  return (
    <Dialog title="搜索" icon={Search} className="search-dialog" close={() => c.setModal(null)}>
      <input
        aria-label="搜索全部内容"
        data-autofocus
        type="search"
        value={q}
        placeholder="搜索消息、任务、待办和资料…"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) all[0]?.open()
        }}
      />
      <div className="search-results">
        {all.length ? (
          <div className="meta">{k ? '找到 ' + all.length + ' 项' : '最近使用'}</div>
        ) : (
          <Empty icon={Search} title="没有匹配的内容" desc="请换个关键词再试。" />
        )}
        {all.slice(0, 70).map(({ title, desc, icon: I, open }, i) => (
          <button className="search-result" key={i} onClick={open}>
            <I />
            <span>{clip(title, 80)}</span>
            <small>{desc}</small>
          </button>
        ))}
      </div>
    </Dialog>
  )
}

function Reminders() {
  const c = useApp()
  const jobs = c.ag.board.jobs.filter(
    (j) => j.unread || j.status === 'waiting' || j.status === 'running',
  )
  const list = c.w.tasks
    .filter((r) => !r.data.done && r.data.date && r.data.date <= dateKey(c.now))
    .sort(orderTasks)
  return (
    <Dialog title="通知" icon={Bell} close={() => c.setModal(null)}>
      {!list.length && !jobs.length && (
        <Empty
          icon={Bell}
          title="暂时没有新通知"
          desc="需要确认的任务、今天的待办和逾期提醒会出现在这里。"
        />
      )}
      {!!jobs.length && (
        <>
          <div className="meta">任务进展</div>
          {jobs.map((t) => (
            <button className="search-result" onClick={() => c.openJob(t.id)} key={t.id}>
              <Bot />
              <span>{t.goal}</span>
              <Badge>{jobStatus[t.status]}</Badge>
            </button>
          ))}
        </>
      )}
      {!!list.length && (
        <>
          <div className="meta">待办提醒</div>
          {list.map((t) => (
            <TaskItem compact row={t} key={t.id} />
          ))}
        </>
      )}
      <div className="row-buttons">
        <button className="subtle small" onClick={() => c.jobs()}>
          任务中心
        </button>
        <button className="subtle small" onClick={() => c.tasks()}>
          查看日程
        </button>
      </div>
    </Dialog>
  )
}
export function Dialogs() {
  const c = useApp()
  const d = c.modal
  const close = () => (d?.type === 'text' && d.back ? c.settings(d.back) : c.setModal(null))
  if (!d) return null
  if (d.type === 'company') return <CompanyDialog dialog={d} />
  if (d.type === 'cite') return <CiteDialog dialog={d} />
  if (d.type === 'adopt') return <AdoptDialog dialog={d} />
  if (d.type === 'settings')
    return (
      <Suspense fallback={null}>
        <Settings initial={d.tab} />
      </Suspense>
    )
  if (d.type === 'task') return <TaskEditor dialog={d} />
  if (d.type === 'memory') return <MemoryEditor dialog={d} />
  if (d.type === 'search') return <SearchAll />
  if (d.type === 'reminders') return <Reminders />
  if (d.type === 'guide')
    return (
      <Dialog
        title="灵核使用指南"
        icon={BookOpen}
        close={close}
        footer={
          <>
            <button className="subtle" onClick={c.talk}>
              回到对话
            </button>
            <button className="primary" onClick={() => c.openAgent({ mode: 'digest' })}>
              整理资料
            </button>
          </>
        }
      >
        <Markdown text={guideText} />
      </Dialog>
    )
  if (d.type === 'confirm') {
    const cancel = () => {
      close()
      d.onCancel?.()
    }
    return (
      <Dialog
        title={d.title}
        close={cancel}
        icon={d.danger ? AlertCircle : ShieldCheck}
        footer={
          <>
            <button className="subtle" onClick={cancel}>
              取消
            </button>
            <button
              className={d.danger ? 'danger' : 'primary'}
              onClick={() => {
                close()
                d.run()
              }}
            >
              {d.ok}
            </button>
          </>
        }
      >
        <p>{d.body}</p>
      </Dialog>
    )
  }
  if (d.type === 'text')
    return (
      <Dialog
        className="output-dialog"
        title={d.title}
        close={close}
        icon={FileText}
        footer={
          <button className="primary small" onClick={() => void c.copy(d.body)}>
            复制内容
          </button>
        }
      >
        <pre className="plain-preview">{d.body}</pre>
      </Dialog>
    )
  if (d.type === 'image')
    return (
      <Dialog
        className="image-lightbox-dialog"
        title={d.title}
        close={close}
        icon={ImageIcon}
        footer={
          <>
            {d.width && d.height ? (
              <span className="lightbox-meta">{`${d.width} × ${d.height}`}</span>
            ) : null}
            <a className="artifact-link-btn" href={d.src} download={d.title || 'image'}>
              <Download size={13} />
              <span>下载原图</span>
            </a>
          </>
        }
      >
        <div className="lightbox-stage">
          <img className="lightbox-img" src={d.src} alt={d.title} />
        </div>
      </Dialog>
    )
  if (d.type === 'library') {
    const curPid = c.w.profile.projectId ?? ''
    const projectDocs = documentsForProject(c.w.all, c.w.people, curPid, true)
    return (
      <Dialog title={`从资料库选择 · ${c.w.projectName(curPid)}`} close={close} icon={Library}>
        {projectDocs.length ? (
          projectDocs.map((r) => {
            const pid = documentProjectId(r, c.w.people)
            const loc = pid === SHARED_LIBRARY ? '跨项目共享' : c.w.projectName(pid)
            return (
              <button
                key={r.id}
                className="search-result"
                disabled={c.files.some((f) => f.content === r.data.text)}
                onClick={() => {
                  if (
                    c.files.length >= 5 ||
                    c.files.reduce((n, f) => n + f.content.length, 0) + r.data.text.length > 120000
                  ) {
                    c.toast('单次最多添加 5 份文件和 12 万字')
                    return
                  }
                  c.setFiles([...c.files, { name: r.data.name, content: r.data.text }])
                  close()
                  c.focus()
                }}
              >
                <FileText />
                <span>{r.data.name}</span>
                <small>{loc}</small>
                <Plus />
              </button>
            )
          })
        ) : (
          <Empty icon={Library} title="当前项目还没有资料" desc="可将常用文档的文本加入项目资料库或跨项目共享。">
            <button className="soft-blue" onClick={() => c.memories(true)}>
              打开资料库
            </button>
          </Empty>
        )}
      </Dialog>
    )
  }
  return null
}
