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
import { blankTask, blankMemory, clip, rows, type Row } from './types'
import { documentProjectId, shared, SHARED_LIBRARY } from './company'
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
  const { w } = c
  const [q, setQ] = useState('')
  const [filterPid, setFilterPid] = useState<string>('__all__')
  const picker = useRef<HTMLInputElement>(null)
  const uploadTargetRef = useRef<string>(w.profile.projectId ?? '')
  const keyword = q.trim().toLowerCase()
  const matches = (d: Row<'document'>) =>
    !keyword || (d.data.name + d.data.text).toLowerCase().includes(keyword)
  const allDocs = rows(w.all, 'document')

  const buckets: { id: string; label: string; desc: string }[] = [
    { id: '', label: '默认项目', desc: '仅默认项目内助理可见' },
    ...w.activeProjects.map((p) => ({
      id: p.id,
      label: p.data.name,
      desc: '仅该项目内助理可见',
    })),
  ]
  const knownIds = new Set([...buckets.map((b) => b.id), SHARED_LIBRARY])
  for (const d of allDocs) {
    const pid = documentProjectId(d, w.people)
    if (!knownIds.has(pid)) {
      knownIds.add(pid)
      buckets.push({
        id: pid,
        label: w.projectName(pid),
        desc: '历史项目资料',
      })
    }
  }
  buckets.push({ id: SHARED_LIBRARY, label: '跨项目共享', desc: '所有项目助理均可读取' })

  const docsByPid = new Map<string, Row<'document'>[]>()
  for (const b of buckets) docsByPid.set(b.id, [])
  for (const d of allDocs) {
    const pid = documentProjectId(d, w.people)
    const list = docsByPid.get(pid)
    if (list) list.push(d)
  }

  const pickFor = (pid: string) => {
    uploadTargetRef.current = pid
    picker.current?.click()
  }
  const add = () => pickFor(filterPid === '__all__' ? (w.profile.projectId ?? '') : filterPid)
  const moveOptions = [
    { id: '', label: '默认项目' },
    ...w.activeProjects.map((p) => ({ id: p.id, label: p.data.name })),
    { id: SHARED_LIBRARY, label: '跨项目共享' },
  ]
  const moveDoc = (r: Row<'document'>, nextPid: string) => {
    if (documentProjectId(r, w.people) === nextPid) return
    const data = { ...r.data }
    if (nextPid === SHARED_LIBRARY && r.scope === shared) {
      delete data.projectId
    } else {
      data.projectId = nextPid
    }
    void w.rawCommit({ ...r, scope: r.scope ?? '', data, expected: r.version }).then((ok) => {
      if (ok) {
        const dest = nextPid === SHARED_LIBRARY ? '跨项目共享' : w.projectName(nextPid)
        c.toast(`已将「${r.data.name}」移至「${dest}」`)
      }
    })
  }

  const selectedBuckets =
    filterPid === '__all__' ? buckets : buckets.filter((b) => b.id === filterPid)
  const visibleBuckets = keyword
    ? selectedBuckets.filter((b) => (docsByPid.get(b.id) ?? []).some(matches))
    : selectedBuckets
  const totalMatched = visibleBuckets.reduce(
    (sum, b) => sum + (docsByPid.get(b.id) ?? []).filter(matches).length,
    0,
  )

  return (
    <div className="pref-body pref-library">
      <div className="pref-section">
        <div className="spread">
          <h3>资料库</h3>
          <button className="primary small" onClick={add} disabled={c.reading}>
            {c.reading ? <Spinner /> : <FileUp />}
            添加资料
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
            void c.addFiles(list, true, uploadTargetRef.current)
          }}
        />
        <div className="soul-scope-bar" role="tablist" aria-label="按项目筛选资料库">
          <button
            type="button"
            role="tab"
            aria-selected={filterPid === '__all__'}
            className={'soul-scope-pill' + (filterPid === '__all__' ? ' active' : '')}
            onClick={() => setFilterPid('__all__')}
          >
            全部
            <small>{allDocs.length}</small>
          </button>
          {buckets.map((b) => (
            <button
              key={b.id || '__default__'}
              type="button"
              role="tab"
              aria-selected={filterPid === b.id}
              className={'soul-scope-pill' + (filterPid === b.id ? ' active' : '')}
              onClick={() => setFilterPid(b.id)}
            >
              {b.label}
              <small>{(docsByPid.get(b.id) ?? []).length}</small>
            </button>
          ))}
        </div>
        <div className="row-view">
          <SearchField label="搜索资料" value={q} setValue={setQ} />
        </div>
        <div className="memory-note">
          <span className="mini-icon">
            <BookPlus />
          </span>
          <div>
            <strong>资料库按项目隔离</strong>
            <p>
              每个项目仅能读取本项目及「跨项目共享」中的资料。记忆与灵魂请在左侧「记忆与灵魂」中统一管理。
            </p>
          </div>
          <button className="subtle small" onClick={() => c.openAgent({ mode: 'digest' })}>
            整理资料
          </button>
        </div>
        {keyword && totalMatched === 0 ? (
          <div className="pane library-pane">
            <Empty
              icon={FolderOpen}
              title="没有找到资料"
              desc="可以尝试其他关键词，或切换项目筛选。"
            />
          </div>
        ) : (
          <div className="lib-buckets">
            {visibleBuckets.map((b) => {
              const items = (docsByPid.get(b.id) ?? []).filter(matches)
              return (
                <section
                  key={b.id || '__default__'}
                  className="pane lib-bucket"
                  aria-label={`${b.label} 资料库`}
                >
                  <div className="spread lib-bucket-head">
                    <div className="lib-bucket-title">
                      <strong>{b.label}</strong>
                      <small>
                        {items.length} 份 · {b.desc}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="subtle small"
                      disabled={c.reading}
                      onClick={() => pickFor(b.id)}
                    >
                      <Plus size={14} />
                      添加资料
                    </button>
                  </div>
                  {items.length ? (
                    items.map((r) => {
                      const docPid = documentProjectId(r, w.people)
                      const selectOptions = moveOptions.some((o) => o.id === docPid)
                        ? moveOptions
                        : [{ id: docPid, label: w.projectName(docPid) }, ...moveOptions]
                      return (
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
                              {r.data.text.length.toLocaleString()} 字 · {readableTime(new Date(r.at))}
                              {r.data.clipped ? ' · 已截取' : ''}
                            </small>
                          </button>
                          <select
                            className="lib-project-select"
                            aria-label={`资料 ${r.data.name} 所属项目`}
                            value={docPid}
                            onChange={(e) => moveDoc(r, e.target.value)}
                          >
                            {selectOptions.map((opt) => (
                              <option key={opt.id || '__default__'} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          <Switch
                            label={'启用资料 ' + r.data.name}
                            value={r.data.active}
                            set={(active) =>
                              void w.rawCommit({
                                ...r,
                                scope: r.scope ?? '',
                                data: { ...r.data, active },
                                expected: r.version,
                              })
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
                      )
                    })
                  ) : (
                    <Empty
                      icon={FolderOpen}
                      title={`「${b.label}」暂无资料`}
                      desc="添加 PDF、DOCX、XLSX、PPTX、Markdown 或文本文件，单个文件不超过 12 MB。"
                    >
                      <button className="soft-blue" onClick={() => pickFor(b.id)}>
                        <UploadCloud />
                        选择文件
                      </button>
                    </Empty>
                  )}
                </section>
              )
            })}
          </div>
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
