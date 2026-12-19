import { Share2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock3,
  Download,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  Library,
  FileText,
  Copy,
  BookPlus,
  Bot,
  Flag,
  UploadCloud,
  Sparkles,
  X,
  ListTodo,
  MessageCircle,
  Brain,
  FolderOpen,
  BrainCircuit,
  FileUp,
} from 'lucide-react'
import { useApp } from './controller'
import { Badge, Empty, Icon, Markdown, Switch, Spinner } from './ui'
import {
  dateKey,
  addDays,
  shortDate,
  orderTasks,
  overdue,
  when,
  days,
  fromKey,
  readableTime,
  fullDate,
} from './time'
import { blankTask, blankMemory, memoryTypes, clip, type Row } from './types'
import { supported } from './files'
import { download } from './api'

function SearchField({
  value,
  setValue,
  label,
}: {
  value: string
  setValue: (v: string) => void
  label: string
}) {
  return (
    <div className="filter-input">
      <Search size={17} />
      <input
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {value && (
        <Icon label="清除搜索" onClick={() => setValue('')}>
          <X />
        </Icon>
      )}
    </div>
  )
}

export function TaskItem({ row, compact = false }: { row: Row<'task'>; compact?: boolean }) {
  const c = useApp()
  const t = row.data
  const late = overdue(t, c.now)
  return (
    <div className={'task-row' + (t.done ? ' completed' : '') + (compact ? ' compact' : '')}>
      <Icon
        className={'check-task' + (t.done ? ' checked' : '')}
        label={(t.done ? '取消完成 ' : '完成 ') + t.text}
        onClick={() => void c.toggleTask(row)}
      >
        {t.done ? <Check size={14} /> : <Circle />}
      </Icon>
      <button className="task-main" onClick={() => c.editTask(t, row.id)}>
        <strong>{t.text}</strong>
        <span className={late ? 'past' : ''}>
          <Clock3 />
          {when(t, c.now)}
          {late && ' · 已逾期'}
          {t.note && <small>{clip(t.note, 46)}</small>}
        </span>
      </button>
      {!compact && (
        <div className="task-buttons">
          <Icon
            label={t.important ? '取消重要' : '标记重要'}
            className={t.important ? 'flagged' : ''}
            onClick={() =>
              void c.w.commit({ ...row, expected: row.version, data: { ...t, important: !t.important } })
            }
          >
            <Flag fill={t.important ? 'currentColor' : 'none'} />
          </Icon>
          <Icon label={'编辑 ' + t.text} onClick={() => c.editTask(t, row.id)}>
            <Pencil />
          </Icon>
          <Icon label={'删除 ' + t.text} onClick={() => void c.removeRow(row, '已删除待办')}>
            <Trash2 />
          </Icon>
        </div>
      )}
    </div>
  )
}

function Calendar({ selected, select }: { selected: string; select: (value: string) => void }) {
  const c = useApp()
  const now = c.now
  const [month, setMonth] = useState(() => fromKey(selected))
  useEffect(() => {
    setMonth(fromKey(selected))
  }, [selected])
  const y = month.getFullYear(),
    m = month.getMonth()
  const first = new Date(y, m, 1, 12)
  const view = Array.from({ length: 42 }, (_, i) => addDays(first, i - ((first.getDay() + 6) % 7)))
  const has = new Set(c.w.tasks.filter((t) => !t.data.done && t.data.date).map((t) => t.data.date))
  const move = (n: number) => setMonth(new Date(y, m + n, 1))
  return (
    <div className="pane calendar">
      <div className="cal-head">
        <strong>
          {y}年{m + 1}月
        </strong>
        <div>
          <Icon label="上个月" onClick={() => move(-1)}>
            <ChevronLeft />
          </Icon>
          <Icon label="下个月" onClick={() => move(1)}>
            <ChevronRight />
          </Icon>
        </div>
      </div>
      <div className="month">
        {[...'一二三四五六日'].map((d) => (
          <small key={d}>{d}</small>
        ))}
        {view.map((d) => {
          const k = dateKey(d)
          return (
            <button
              key={k}
              onClick={() => select(k)}
              className={
                (d.getMonth() !== m ? 'faint ' : '') +
                (k === dateKey(now) ? 'today ' : '') +
                (k === selected ? 'chosen ' : '') +
                (has.has(k) ? 'marked' : '')
              }
              aria-label={k}
              aria-pressed={k === selected}
            >
              {d.getDate()}
            </button>
          )
        })}
      </div>
      <button
        className="subtle small cal-today"
        onClick={() => {
          select(dateKey(now))
          setMonth(now)
        }}
      >
        回到今天
      </button>
    </div>
  )
}
function Tasks() {
  const c = useApp()
  const { w, now, agendaDay, setAgendaDay } = c
  const [filter, setFilter] = useState('day')
  const [q, setQ] = useState('')
  const day = fromKey(agendaDay)
  const tabs = [
    ['day', '当日'],
    ['pending', '全部待办'],
    ['flag', '重要'],
    ['past', '已逾期'],
    ['done', '已完成'],
  ]
  const have = w.tasks.filter((r) => r.data.date === agendaDay)
  const done = have.filter((r) => r.data.done).length
  const list = w.tasks
    .filter(({ data: t }) => {
      if (q) return (t.text + (t.note || '')).toLowerCase().includes(q.trim().toLowerCase())
      switch (filter) {
        case 'pending':
          return !t.done
        case 'past':
          return overdue(t, now)
        case 'flag':
          return t.important && !t.done
        case 'done':
          return t.done
        default:
          return t.date === agendaDay
      }
    })
    .sort(orderTasks)
  const add = () => c.editTask({ ...blankTask, date: agendaDay })
  const pick = (v: string) => {
    setFilter('day')
    setAgendaDay(v)
    setQ('')
  }
  const today = agendaDay === dateKey(now)
  const group = (d: string) => (d ? shortDate(d, c.now) : '未定日期')
  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-head">
          <div>
            <h1>日程与待办</h1>
            <p>
              {fullDate(now)} · 今天还有{' '}
              {w.tasks.filter((r) => !r.data.done && r.data.date === dateKey(now)).length} 项待办
            </p>
          </div>
          <div className="row-buttons">
            <button className="subtle" onClick={() => c.openAgent({ mode: 'brief' })}>
              <Sparkles />
              今日简报
            </button>
            <button className="primary" onClick={add}>
              <Plus />
              新建待办
            </button>
          </div>
        </div>
        <div className="agenda-grid">
          <div className="agenda-column">
            <Calendar selected={agendaDay} select={pick} />
            <div className="pane progress">
              <div className="pane-title">
                {today ? '今天' : group(agendaDay)}的进度{' '}
                <span>
                  {done} / {have.length}
                </span>
              </div>
              <div className="bar">
                <i style={{ width: (have.length ? (done / have.length) * 100 : 0) + '%' }} />
              </div>
              <small>
                {!have.length
                  ? '这天可以自由安排'
                  : done === have.length
                    ? '这天的事项都完成了'
                    : '完成一件，就划掉一件。'}
              </small>
            </div>
            <button className="soft-blue routine-link" onClick={() => c.jobs(true)}>
              <Clock3 size={17} />
              管理定时任务
              <ChevronRight />
            </button>
          </div>
          <section className="pane agenda-list">
            <div className="list-title">
              <h2>
                {group(agendaDay)} <small>{today ? '星期' + days[day.getDay()] : fullDate(day)}</small>
              </h2>
              <SearchField label="搜索全部安排" value={q} setValue={setQ} />
            </div>
            <div className="tabs" role="group" aria-label="筛选待办">
              {tabs.map(([f, label]) => (
                <button
                  key={f}
                  className={f === filter && !q ? 'chosen' : ''}
                  onClick={() => {
                    setQ('')
                    setFilter(f)
                  }}
                >
                  {label}
                  {f === 'past' && w.tasks.some((t) => overdue(t.data, now)) && (
                    <b>{w.tasks.filter((t) => overdue(t.data, now)).length}</b>
                  )}
                </button>
              ))}
            </div>
            {list.length ? (
              <div className="tasks-list">
                {list.map((r, i) => (
                  <div key={r.id}>
                    {(filter !== 'day' || q) && list[i - 1]?.data.date !== r.data.date && (
                      <div className="day-label">{group(r.data.date)}</div>
                    )}
                    <TaskItem row={r} />
                  </div>
                ))}
                <button className="inline-add" onClick={add}>
                  <Plus size={18} />
                  添加待办
                </button>
              </div>
            ) : (
              <Empty
                icon={q ? Search : ListTodo}
                title={
                  q
                    ? '没找到相关安排'
                    : filter === 'past'
                      ? '没有逾期事项'
                      : filter === 'done'
                        ? '还没有已完成的事项'
                        : '这里暂时没有安排'
                }
                desc={q ? '可以试试另外的关键词。' : '也可以对我说「明天下午三点提醒我开会」。'}
              >
                {!q && (
                  <button className="soft-blue" onClick={add}>
                    <Plus />
                    添加待办
                  </button>
                )}
              </Empty>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
export function Memories() {
  const c = useApp()
  const { w, memTab, setMemTab } = c
  const docs = memTab === 'documents'
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('全部')
  const picker = useRef<HTMLInputElement>(null)
  const search = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase())
  const list = w.memories.filter(
    (m) => search(m.data.text) && (filter === '全部' || m.data.category === filter),
  )
  const library = w.documents.filter((d) => search(d.data.name + d.data.text))
  const add = () => (docs ? picker.current?.click() : c.editMemory())
  return (
    <div className="pref-body pref-library">
      <div className="pref-section">
        <div className="spread">
          <h3>记忆与资料</h3>
          <button className="primary small" onClick={add} disabled={c.reading}>
            {c.reading ? <Spinner /> : docs ? <FileUp /> : <Plus />}
            {docs ? '添加资料' : '新建记忆'}
          </button>
        </div>
        <input
          hidden
          ref={picker}
          accept={supported}
          type="file"
          multiple
          onChange={(e) => {
            const list = Array.from(e.target.files ?? [])
            e.target.value = ''
            void c.addFiles(list, true)
          }}
        />
        <div className="row-view">
          <div className="tabs primary-tabs">
            <button
              className={!docs ? 'chosen' : ''}
              onClick={() => {
                setMemTab('memories')
                setQ('')
              }}
            >
              <Brain />
              我的记忆 <small>{w.memories.length}</small>
            </button>
            <button
              className={docs ? 'chosen' : ''}
              onClick={() => {
                setMemTab('documents')
                setQ('')
              }}
            >
              <Library />
              资料库 <small>{w.documents.length}</small>
            </button>
          </div>
          <SearchField label={docs ? '搜索资料' : '搜索记忆'} value={q} setValue={setQ} />
        </div>
        {!docs ? (
          <>
            <div className="memory-note">
              <span className="mini-icon">
                <BrainCircuit />
              </span>
              <div>
                <strong>{w.profile.memory ? '对话记忆已开启' : '对话记忆已关闭'}</strong>
                <p>
                  {w.profile.memory
                    ? '聊天时会参考启用的个人与共享记忆。其他助理不会自动看到这里的内容。'
                    : '对话不再读取长期记忆，已有记录仍保留。执行任务时可以单独授权。'}
                </p>
              </div>
              <Switch
                label="对话记忆"
                value={w.profile.memory}
                set={(memory) => void w.saveProfile({ memory })}
              />
            </div>
            <div className="filter-chips">
              {['全部', ...memoryTypes].map((s) => (
                <button key={s} className={filter === s ? 'active' : ''} onClick={() => setFilter(s)}>
                  {s}
                </button>
              ))}
            </div>
            {list.length ? (
              <div className="memory-grid">
                {list.map((r) => (
                  <article
                    className={'pane memory-card' + (!r.data.active ? ' muted-card' : '')}
                    key={r.id}
                  >
                    <div className="spread">
                      <Badge
                        tone={
                          ['blue', 'purple', 'orange', 'blue', 'green'][
                            memoryTypes.indexOf(r.data.category)
                          ]
                        }
                      >
                        {r.data.category}
                        {r.data.learned ? ' · 自动' : ''}
                      </Badge>
                      <Switch
                        label={'启用记忆 ' + r.data.text}
                        value={r.data.active}
                        set={(active) =>
                          void w.commit({ ...r, data: { ...r.data, active }, expected: r.version })
                        }
                      />
                    </div>
                    <button className="card-text" onClick={() => c.editMemory(r.data, r.id)}>
                      {clip(r.data.text, 155)}
                    </button>
                    <div className="spread">
                      <time>{readableTime(new Date(r.at))}</time>
                      <div className="row-buttons tight">
                        <Icon
                          label="共享这条记忆"
                          onClick={() =>
                            c.setModal({
                              type: 'adopt',
                              scope: 'shared',
                              text: r.data.text,
                              category: r.data.category,
                            })
                          }
                        >
                          <Share2 />
                        </Icon>
                        <Icon label="编辑记忆" onClick={() => c.editMemory(r.data, r.id)}>
                          <Pencil />
                        </Icon>
                        <Icon label="删除记忆" onClick={() => void c.removeRow(r, '记忆已删除')}>
                          <Trash2 />
                        </Icon>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="pane">
                <Empty
                  icon={Brain}
                  title={q ? '没找到相关记忆' : '还没有这类记忆'}
                  desc="可以在聊天里对我说「记住我喜欢简明的回答」。"
                >
                  <button className="soft-blue" onClick={add}>
                    <Plus />
                    新建记忆
                  </button>
                </Empty>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="memory-note">
              <span className="mini-icon">
                <BookPlus />
              </span>
              <div>
                <strong>给任务提供参考资料</strong>
                <p>只保留文件中提取的文字。授权访问资料库后，Agent 可以检索已启用的资料。</p>
              </div>
              <button className="subtle small" onClick={() => c.openAgent({ mode: 'digest' })}>
                整理资料
              </button>
            </div>
            <div className="pane library-pane">
              {library.length ? (
                library.map((r) => (
                  <div className="doc-row" key={r.id}>
                    <span className="mini-icon">
                      <FileText />
                    </span>
                    <button
                      className="doc-main"
                      onClick={() =>
                        c.setModal({
                          type: 'text',
                          title: r.data.name,
                          body: r.data.text,
                          back: 'library',
                        })
                      }
                    >
                      <strong>{r.data.name}</strong>
                      <small>
                        {r.data.text.length.toLocaleString()} 字 · {readableTime(new Date(r.at))}{' '}
                        {r.data.clipped ? ' · 已截取' : ''}
                      </small>
                    </button>
                    <Switch
                      label={'启用资料 ' + r.data.name}
                      value={r.data.active}
                      set={(active) =>
                        void w.commit({ ...r, data: { ...r.data, active }, expected: r.version })
                      }
                    />
                    <Icon
                      label={'交给' + w.profile.name + '整理'}
                      disabled={!r.data.active}
                      onClick={() =>
                        c.openAgent({
                          mode: 'digest',
                          files: [{ name: r.data.name, content: r.data.text, clipped: r.data.clipped }],
                        })
                      }
                    >
                      <Bot />
                    </Icon>
                    <Icon label="删除资料" onClick={() => void c.removeRow(r, '资料已移除')}>
                      <Trash2 />
                    </Icon>
                  </div>
                ))
              ) : (
                <Empty
                  icon={FolderOpen}
                  title={q ? '没有找到资料' : '这里是你的个人资料库'}
                  desc="添加 PDF、DOCX、XLSX、PPTX、Markdown 或文本文件，单个文件不超过 12 MB。"
                >
                  <button className="soft-blue" onClick={add}>
                    <UploadCloud />
                    选择文件
                  </button>
                </Empty>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
function Favorites() {
  const c = useApp()
  const { w } = c
  const [q, setQ] = useState('')
  const list = w.favorites.filter((r) =>
    (r.data.text + r.data.title).toLowerCase().includes(q.trim().toLowerCase()),
  )
  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-head">
          <div>
            <h1>我的收藏</h1>
            <p>共 {w.favorites.length} 条值得回看的内容</p>
          </div>
          <SearchField label="搜索收藏" value={q} setValue={setQ} />
        </div>
        {!list.length ? (
          <div className="pane">
            <Empty
              icon={Star}
              title={q ? '没有匹配的收藏' : '还没有收藏'}
              desc="在回复下方点击星标，就能把有用的文字保存在这里。"
            >
              <button className="soft-blue" onClick={c.talk}>
                <MessageCircle />
                回到对话
              </button>
            </Empty>
          </div>
        ) : (
          list.map((r) => (
            <article key={r.id} className="pane favorite">
              <div className="spread">
                <strong>{r.data.title}</strong>
                <time>{readableTime(new Date(r.at))}</time>
              </div>
              <Markdown text={r.data.text} />
              <div className="spread">
                <button
                  disabled={!c.chat.messages.some((m) => m.id === r.data.messageId)}
                  className="bare small"
                  onClick={() => c.locate(r.data.messageId)}
                >
                  查看原消息
                </button>
                <div className="row-buttons tight">
                  <Icon label="复制内容" onClick={() => void c.copy(r.data.text)}>
                    <Copy />
                  </Icon>
                  <Icon label="导出内容" onClick={() => download(r.data.title + '.md', r.data.text)}>
                    <Download />
                  </Icon>
                  <Icon
                    label="保存为记忆"
                    onClick={() =>
                      c.editMemory({
                        ...blankMemory,
                        category: '其他',
                        text: r.data.text.slice(0, 4000),
                      })
                    }
                  >
                    <BookPlus />
                  </Icon>
                  <Icon
                    label="取消收藏"
                    className="fav"
                    onClick={() => void c.removeRow(r, '已取消收藏')}
                  >
                    <Star fill="currentColor" />
                  </Icon>
                </div>
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  )
}
export function Management() {
  const { route } = useApp()
  return route === 'tasks' ? <Tasks /> : <Favorites />
}
