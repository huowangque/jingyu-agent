import { DomesticDialog } from './Domestic'
import { Compose, type Draft } from './Inbox'
import { PagePreview } from './Browser'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Telescope,
  Sunrise,
  ChartNoAxesColumn,
  Mail,
  BellRing,
  AlarmClock,
  Archive,
  Bot,
  Brain,
  CalendarCheck2,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock3,
  Cloud,
  Copy,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Folder,
  FolderArchive,
  FolderOpen,
  Globe,
  KeyRound,
  Library,
  ListChecks,
  Monitor,
  NotebookPen,
  Paperclip,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import { documentProjectId, documentsForProject, SHARED_LIBRARY } from './company'
import { Badge, Dialog, Empty, Field, Icon, Markdown, RowOption, SafeLink, Spinner, Switch } from './ui'
import {
  isActive,
  jobStatus,
  skills,
  type Job,
  type JobSummary,
  type Mode,
  type Output,
  type Routine,
  type StartOption,
  type Work,
  type Grant,
} from './engine'
import { addDays, clock, dateKey, days, readableTime, when } from './time'
import { blankTask, clip, newRecord, type Attachment } from './types'
import { desktop } from './api'
import { readAttachment, supported } from './files'
import { deliver } from './export'
import { goalLimits, inferAgent } from './intent'

const starts = [
  'brief',
  'research',
  'digest',
  'custom',
  'browse',
  'mail',
  'review',
  'reminder',
  'organize',
] as Mode[]
const grantNames: Record<Grant, string> = {
  mail: '邮箱',
  browser: '浏览器',
  agenda: '日程与待办',
  memory: '个人记忆',
  library: '资料库',
  web: '联网检索',
  folder: '工作文件夹',
}
const grantIcons = {
  mail: Mail,
  browser: Globe,
  agenda: CalendarDays,
  memory: Brain,
  library: Library,
  web: Globe,
  folder: FolderOpen,
}
const tone = {
  done: 'green',
  waiting: 'orange',
  failed: 'red',
  queued: 'gray',
  running: 'blue',
  stopped: 'gray',
}
const actions = {
  remember: '新增记忆',
  add_task: '新增待办',
  complete_task: '完成待办',
  reschedule: '改期',
  move: '移动文件',
}
const cadenceLabel = {
  daily: '每天',
  weekdays: '工作日',
  weekly: '每周',
  once: '仅一次',
  watch: '有新资料时',
}
const modeLabel: Record<Mode, string> = {
  mcp: '接入服务',
  domestic: '国内服务',
  mail: '整理收件箱',
  browse: '浏览网页',
  reminder: '定期提醒',
  brief: '生成简报',
  digest: '整理文件',
  review: '每周复盘',
  research: '深度调研',
  custom: '自定义任务',
  organize: '归档本机文件',
}
const modeGoal: Partial<Record<Mode, string>> = {
  reminder: '例如，整理本周费用并提交报销单',
  research: '例如，调研三家候选供应商的最新报价，结合附件中的采购需求，生成对比报告，列出要跟进的问题。',
  custom: '描述你想达成的目标，例如查找近期行业动态，结合我的产品资料整理成一份周报。',
}
const currentZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
const stepLabels = (w: Work) => {
  const parts: string[] = []
  if (w.access.mail) parts.push('检索邮件')
  if (w.access.browser) parts.push('浏览网页')
  if (w.access.web) parts.push('检索网页')
  if (w.files?.length || w.access.library) parts.push('读取资料')
  if (w.mode === 'brief' || w.mode === 'review') parts.push('核对日程')
  if (w.access.folder) parts.push('盘点文件')
  if (!parts.length) parts.push('制定计划')
  parts.push(w.mode === 'organize' ? '预览归档' : '交付结果')
  if (w.archive) parts.push('归档')
  if (w.follow) parts.push('跟进')
  return parts
}

const example: Attachment = {
  name: '示例 · 新品评审会.txt',
  content:
    '海岸系列新品评审会\n结论：首批试制 200 件，包装采用可回收纸盒。\n风险：试制报价的运费尚未确认，最终成本可能变化。\n待办：核对供应商报价和运费。\n行动项：整理样品测试结果，发给设计组评审。',
}
function WorkForm({ option }: { option: StartOption }) {
  const c = useApp()
  const { ag, w } = c
  const close = () => ag.setForm(null)
  const original = option.routine
  const preset = original?.work ?? option.preset
  const [schedule, setSchedule] = useState(!!original || !!option.schedule || option.mode === 'reminder')
  const defaultMode =
    original?.work.mode ??
    (option.schedule && option.mode === 'custom' && !option.goal ? 'brief' : option.mode)
  const [mode, setMode] = useState<Mode>(defaultMode)
  const [assignee, setAssignee] = useState(option.targetScope ?? w.scope)
  const effectiveAssignee = w.activePeople.some((p) => p.id === assignee) ? assignee : w.scope
  const assigneeProfile =
    w.activePeople.find((p) => p.id === effectiveAssignee)?.profile ?? w.profile
  const accounts = ag.board.accounts ?? []
  const [mailAccounts, setMailAccounts] = useState<string[]>(
    preset?.mailAccounts ?? option.mailAccounts ?? [],
  )
  const [mailQuery, setMailQuery] = useState(preset?.mailQuery ?? option.mailQuery ?? '')
  const [unreadMail, setUnreadMail] = useState(preset?.unreadMail ?? option.unreadMail ?? true)
  const [startUrl, setStartUrl] = useState(preset?.startUrl ?? option.startUrl ?? '')
  const [goal, setGoal] = useState(preset?.goal ?? option.goal ?? skills[defaultMode].goal)
  const [files, setFiles] = useState<Attachment[]>(option.files ?? [])
  const [paste, setPaste] = useState('')
  const [pasting, setPasting] = useState(false)
  const [loading, setLoading] = useState(false)
  const canUseKey = ag.remote
    ? ag.board.key
    : (w.session && !schedule) || w.status?.key === 'device' || w.status?.key === 'server'
  const [builtin, setBuiltin] = useState(preset?.builtin ?? false)
  const [auto, setAuto] = useState(preset?.auto ?? true)
  const [archive, setArchive] = useState(
    preset?.archive ?? ['digest', 'research', 'review', 'browse'].includes(defaultMode),
  )
  const [follow, setFollow] = useState(preset?.follow ?? ['digest', 'research'].includes(defaultMode))
  const projectDocs = documentsForProject(w.all, w.people, w.profile.projectId ?? '', true)
  const [grants, setGrants] = useState<Work['access']>(
    preset?.access ?? {
      mail: defaultMode === 'mail',
      browser: defaultMode === 'browse',
      agenda: defaultMode !== 'organize',
      memory: w.profile.memory && ['brief', 'review', 'custom'].includes(defaultMode),
      library:
        (defaultMode === 'digest' &&
          !option.files?.length &&
          projectDocs.some((d) => !d.data.generated && d.data.active)) ||
        /资料库/.test(option.goal ?? ''),
      web: defaultMode === 'research',
      folder: defaultMode === 'organize',
    },
  )
  const [cadence, setCadence] = useState<Routine['cadence']>(
    original?.cadence ?? option.trigger?.cadence ?? 'daily',
  )
  const [startAt, setStartAt] = useState(original?.time ?? option.trigger?.time ?? '08:30')
  const [date, setDate] = useState(
    original?.date || option.trigger?.date || dateKey(addDays(new Date(), 1)),
  )
  const [weekday, setWeekday] = useState(original?.weekday ?? option.trigger?.weekday ?? 1)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const [choose, setChoose] = useState(false)
  const materials = projectDocs.filter((d) => d.data.active)
  const watch = mode === 'digest' && schedule && cadence === 'watch'
  const limits = goalLimits(goal)
  const reminder = mode === 'reminder'
  const mustLocal = /仅(限)?本地|不(?:要|用)?调用模型/.test(goal)
  const localOnly = mode === 'organize' || reminder || !canUseKey || builtin || mustLocal
  const permitsLocal = mode !== 'custom' && mode !== 'research'
  const customRequired = !permitsLocal && !canUseKey && !mustLocal
  const usesMail = mode === 'mail' || (!!grants.mail && !localOnly)
  const allowedAuto =
    reminder || (!usesMail && auto && !limits.confirm && !limits.readOnly && mode !== 'organize')
  const access: Work['access'] = reminder
    ? {
        mail: false,
        browser: false,
        agenda: true,
        memory: false,
        library: false,
        folder: false,
        web: false,
      }
    : mode === 'organize'
      ? {
          mail: false,
          browser: false,
          folder: true,
          agenda: false,
          memory: false,
          library: false,
          web: false,
        }
      : {
          ...grants,
          mail: usesMail,
          browser: !usesMail && !!grants.browser && (mode === 'browse' || !localOnly),
          library: watch || (grants.library && (!localOnly || mode === 'digest')),
          memory: w.profile.memory && grants.memory && (!localOnly || mode !== 'digest'),
          web: !usesMail && !limits.noInternet && grants.web,
          folder: grants.folder && !localOnly && ag.board.folder,
        }
  const pendingFiles =
    pasting && paste.trim()
      ? [...files, { name: '材料 ' + (files.length + 1) + '.txt', content: paste.trim() }]
      : files
  const work: Work = {
    inChat: !!option.inChat && !schedule,
    mailAccounts: usesMail ? mailAccounts : undefined,
    mailQuery: usesMail ? mailQuery.trim() : undefined,
    unreadMail: usesMail ? unreadMail : undefined,
    startUrl: access.browser ? startUrl.trim() : undefined,
    goal: goal.trim(),
    mode,
    zone: original?.work.zone ?? currentZone(),
    files: schedule || mode === 'organize' ? [] : pendingFiles,
    model: assigneeProfile.model,
    effort: assigneeProfile.effort,
    access,
    builtin: permitsLocal && localOnly,
    auto: allowedAuto,
    archive: !reminder && archive && !limits.noArchive,
    follow: !reminder && allowedAuto && follow && access.agenda,
    readOnly: !reminder && limits.readOnly,
  }
  const options = starts.filter(
    (v) => (v !== 'organize' || ag.board.folder) && (v !== 'reminder' || schedule),
  )
  const switchMode = (next: Mode) => {
    const isReport = next === 'research' || next === 'digest'
    if (!goal || goal === skills[mode].goal) setGoal(skills[next].goal)
    if (next !== 'digest' && cadence === 'watch') setCadence('daily')
    setMode(next)
    setError('')
    setArchive(isReport || next === 'review' || next === 'browse')
    setFollow(isReport)
    setGrants({
      mail: next === 'mail',
      browser: next === 'browse',
      agenda: next !== 'organize',
      memory: w.profile.memory && ['custom', 'brief', 'review'].includes(next),
      web: next === 'research',
      folder: next === 'organize',
      library: next === 'digest' && !files.length && !!projectDocs.length,
    })
    setBuiltin(false)
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!work.goal) {
      setError('请先写下你想完成的目标。')
      return
    }
    if (/\bsk-[a-zA-Z0-9_-]{12,}/.test(work.goal)) {
      setError('请在设置里填写密钥，目标中不要包含 API Key。')
      return
    }
    if (work.files && (work.files.length > 6 || JSON.stringify(work.files).length > 240000)) {
      setError('一次最多处理 6 个文件，共 24 万字。请分批处理。')
      return
    }
    if (customRequired) {
      askKey()
      return
    }
    if ((mustLocal && !permitsLocal) || (limits.noInternet && mode === 'research')) {
      setError('目标要求本地处理，请换用「整理文件」或「生成简报」。')
      return
    }
    if (!schedule && reminder) {
      setError('请先设置提醒的时间。')
      return
    }
    if (
      mode === 'digest' &&
      !watch &&
      !work.files?.length &&
      !(
        access.library &&
        projectDocs.some(
          (d) =>
            d.data.active && (!work.builtin || !d.data.generated || work.goal.includes(d.data.name)),
        )
      )
    ) {
      setError('请添加文件、粘贴材料或选择一份原始资料。')
      return
    }
    if (
      access.mail &&
      (!mailAccounts.length || mailAccounts.some((id) => !accounts.some((a) => a.id === id)))
    ) {
      setError('请先连接并勾选本次允许访问的邮箱。')
      return
    }
    if (access.browser && !work.startUrl) {
      setError('请输入允许打开的网页地址。')
      return
    }
    if (work.access.web && localOnly) {
      setError('联网检索需要先连接模型。')
      return
    }
    if (schedule) {
      const routine: Routine = {
        id: original?.id ?? '',
        work,
        cadence,
        weekday,
        date,
        time: startAt,
        enabled: true,
        next: 0,
        last: 0,
      }
      await ag.execute({ action: 'schedule', scope: effectiveAssignee, routine }, () => {
        if (effectiveAssignee !== w.scope) w.chooseMember(effectiveAssignee)
        c.jobs(true)
        if (option.goal === c.draft.trim()) {
          c.setDraft('')
        }
        c.toast(
          effectiveAssignee !== w.scope
            ? '已交给助理「' + assigneeProfile.name + '」并开启定时任务'
            : watch
              ? '已开始关注新资料'
              : '定时任务已开启',
        )
      })
    } else
      await c.runJob({
        action: 'start',
        scope: effectiveAssignee,
        work,
        ...(work.mode === 'browse' &&
        work.startUrl === option.startUrl &&
        effectiveAssignee === w.scope
          ? { panel: option.panel, revision: option.revision }
          : {}),
      })
  }
  const add = async (list: File[]) => {
    if (!list.length) return
    if (list.length + files.length > 6) {
      setError('单次最多选择 6 个文件。')
      return
    }
    setLoading(true)
    try {
      const updated = [...files]
      for (const f of list) updated.push(await readAttachment(f))
      if (JSON.stringify(updated).length > 240000) {
        setError('资料内容较多，请分两次处理。')
        return
      }
      setFiles(updated)
      setGrants((prev) => ({ ...prev, library: false }))
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取文件失败')
    } finally {
      setLoading(false)
    }
  }
  const activeGrants = (Object.keys(grantNames) as Grant[]).filter((k) => {
    if (k === 'memory' && !w.profile.memory) return false
    if (k === 'mail')
      return (
        mode === 'mail' || (!localOnly && !!accounts.length && mode !== 'research' && mode !== 'browse')
      )
    if (usesMail && (k === 'browser' || k === 'web')) return false
    if (k === 'browser') return mode === 'browse' || !localOnly
    if (k === 'folder') return ag.board.folder && (!localOnly || mode === 'organize')
    if (mode === 'organize') return false
    if (localOnly && k === 'web') return mode === 'research'
    if (localOnly && k === 'library' && mode !== 'digest') return false
    if (localOnly && k === 'memory' && mode === 'digest') return false
    return true
  })
  const askKey = () => {
    if (ag.remote) c.toast('请在 Linux 网页版的设置中连接并保存密钥，或在任务中心切换到本机。')
    else c.settings('model')
  }
  return (
    <Dialog
      className="work-form"
      title={
        original
          ? '编辑定时任务'
          : schedule
            ? '新建定时任务'
            : mode === 'custom'
              ? '交给助理执行 · ' + assigneeProfile.name
              : skills[mode].name
      }
      icon={schedule ? CalendarClock : Bot}
      close={close}
      footer={
        <>
          <span className="meta" title={work.zone}>
            <Monitor size={15} />
            本机执行
          </span>
          <button className="subtle" onClick={close}>
            取消
          </button>
          {customRequired ? (
            <button className="primary" onClick={askKey}>
              <KeyRound />
              连接模型
            </button>
          ) : (
            <button type="submit" form="goal-form" className="primary" disabled={loading || ag.pending}>
              {ag.pending ? <Spinner /> : schedule ? <CalendarClock /> : <Play size={15} />}{' '}
              {schedule ? '保存并开启' : '开始执行'}
            </button>
          )}
        </>
      }
    >
      <form id="goal-form" onSubmit={submit}>
        <div className="form-top">
          <select
            aria-label="任务类型"
            value={mode}
            onChange={(e) => switchMode(e.target.value as Mode)}
          >
            {options.map((s) => (
              <option key={s} value={s}>
                {modeLabel[s]}
              </option>
            ))}
          </select>
          {!original && !reminder && (
            <div className="switcher">
              <button aria-pressed={!schedule} type="button" onClick={() => setSchedule(false)}>
                立即执行
              </button>
              <button
                aria-pressed={schedule}
                type="button"
                onClick={() => {
                  if (pendingFiles.length) {
                    setError('请先把附件存入资料库，再创建定时任务。')
                    return
                  }
                  setSchedule(true)
                }}
              >
                定时执行
              </button>
            </div>
          )}
        </div>
        {!original && (
          <Field name="执行助理">
            <select
              aria-label="执行助理"
              value={effectiveAssignee}
              onChange={(e) => setAssignee(e.target.value)}
            >
              {w.activePeople.map((p) => (
                <option key={p.id || '__main__'} value={p.id}>
                  {w.projectName(p.profile.projectId)} · {p.profile.name}（{p.profile.role || '助理'}）
                </option>
              ))}
            </select>
          </Field>
        )}
        {schedule && (
          <>
            <div className="form-line equals">
              <Field name="触发方式">
                <select
                  value={cadence}
                  onChange={(e) => setCadence(e.target.value as Routine['cadence'])}
                >
                  {Object.entries(cadenceLabel)
                    .filter(([k]) => k !== 'watch' || mode === 'digest')
                    .map(([k, s]) => (
                      <option key={k} value={k}>
                        {s}
                      </option>
                    ))}
                </select>
              </Field>
              {cadence === 'weekly' && (
                <Field name="星期">
                  <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                    {[1, 2, 3, 4, 5, 6, 0].map((k) => (
                      <option key={k} value={k}>
                        星期{days[k]}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {cadence === 'once' && (
                <Field name="日期">
                  <input
                    type="date"
                    required
                    value={date}
                    min={dateKey()}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </Field>
              )}
              {!watch && (
                <Field name="执行时间">
                  <input
                    required
                    type="time"
                    value={startAt}
                    onChange={(e) => setStartAt(e.target.value)}
                  />
                </Field>
              )}
            </div>
            <p className="subtext">
              {watch
                ? '自动处理此后新加入资料库的文件。同一内容只处理一次，跳过自动生成的报告。'
                : '按 ' + work.zone + ' 执行。主机休眠时暂停，恢复后补跑一次。'}
            </p>
          </>
        )}
        <Field name={reminder ? '提醒内容' : '任务目标'}>
          <textarea
            data-autofocus={!goal ? true : undefined}
            rows={reminder ? 2 : 3}
            maxLength={reminder ? 300 : 8000}
            placeholder={modeGoal[mode] ?? skills[mode].goal}
            value={goal}
            onChange={(e) => {
              setGoal(e.target.value)
              setError('')
            }}
          />
        </Field>
        {access.mail && (
          <div className="mail-pick">
            <strong>允许读取的邮箱</strong>
            {accounts.length ? (
              <>
                {accounts.map((acc) => (
                  <label className="checkbox" key={acc.id}>
                    <input
                      type="checkbox"
                      checked={mailAccounts.includes(acc.id)}
                      disabled={!mailAccounts.includes(acc.id) && mailAccounts.length >= 3}
                      onChange={(e) =>
                        setMailAccounts(
                          e.target.checked
                            ? [...mailAccounts, acc.id]
                            : mailAccounts.filter((x) => x !== acc.id),
                        )
                      }
                    />
                    {acc.address}
                  </label>
                ))}
                <div className="mail-search">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={unreadMail}
                      onChange={(e) => setUnreadMail(e.target.checked)}
                    />
                    只看未读
                  </label>
                  <input
                    placeholder="限定邮件主题，可选"
                    maxLength={95}
                    aria-label="邮件主题筛选"
                    value={mailQuery}
                    onChange={(e) => setMailQuery(e.target.value)}
                  />
                </div>
                <p className="subtext">
                  {localOnly
                    ? '内置工具汇总主题并摘录最近 3 封来信，不会生成回复。'
                    : '将所选来信的发件人、主题和最多 6 封正文交给模型分析。'}{' '}
                  不改变已读标记，不自动发送。
                </p>
              </>
            ) : (
              <span className="subtext">
                {ag.remote ? (
                  '请在 Linux 网页版的「应用接管」中连接邮箱，或在任务中心选择本机。'
                ) : (
                  <>
                    还没有连接邮箱。
                    <button type="button" className="text-button" onClick={c.openInbox}>
                      去应用接管连接
                    </button>
                  </>
                )}
              </span>
            )}
          </div>
        )}
        {access.browser && (
          <Field name="浏览器起始地址" note="使用独立会话浏览该站点。自动浏览不提交表单，不登录账号。">
            <input
              aria-label="浏览器起始地址"
              placeholder="https://…"
              required
              value={startUrl}
              onChange={(e) => setStartUrl(e.target.value)}
            />
          </Field>
        )}
        {!schedule && mode !== 'organize' && (
          <>
            <div className="file-list">
              <input
                type="file"
                multiple
                hidden
                ref={input}
                accept={supported}
                onChange={(e) => {
                  void add(Array.from(e.target.files ?? []))
                  e.target.value = ''
                }}
              />
              {files.map((f, i) => (
                <span className="file-tag" key={i}>
                  <button
                    type="button"
                    onClick={() => c.setModal({ type: 'text', title: f.name, body: f.content })}
                  >
                    <FileText />
                    <span>
                      {f.name}
                      {f.clipped ? '（已截取）' : ''}
                    </span>
                  </button>
                  <Icon
                    label={'移除 ' + f.name}
                    onClick={() => setFiles(files.filter((_, k) => k !== i))}
                  >
                    <X />
                  </Icon>
                </span>
              ))}
              <button
                type="button"
                className="subtle small"
                disabled={loading}
                onClick={() => input.current?.click()}
              >
                {loading ? <Spinner /> : <Paperclip />}添加文件
              </button>
              <button
                type="button"
                className="bare small"
                onClick={() => {
                  if (pasting && paste.trim()) {
                    setError('请先加入任务或清空已粘贴的材料。')
                    return
                  }
                  setPasting(!pasting)
                  setError('')
                }}
              >
                <NotebookPen />
                粘贴材料
              </button>
              {mode === 'digest' && !pendingFiles.length && (
                <button
                  type="button"
                  className="bare small"
                  onClick={() => {
                    setFiles([example])
                    setGrants({ ...grants, library: false })
                    setPasting(false)
                    setError('')
                  }}
                >
                  <Sparkles />
                  示例材料
                </button>
              )}
              {!!materials.length && (
                <button type="button" className="bare small" onClick={() => setChoose(!choose)}>
                  <Folder />
                  选择资料
                </button>
              )}
            </div>
            {pasting && (
              <div className="paste-box">
                <textarea
                  aria-label="材料正文"
                  placeholder="把会议记录、资料或网页摘录粘贴到这里…"
                  rows={4}
                  maxLength={100000}
                  value={paste}
                  onChange={(e) => setPaste(e.target.value)}
                />
                <button
                  type="button"
                  className="soft-blue small"
                  disabled={!paste.trim() || files.length >= 6}
                  onClick={() => {
                    setFiles([
                      ...files,
                      { name: '材料 ' + (files.length + 1) + '.txt', content: paste.trim() },
                    ])
                    setPaste('')
                    setPasting(false)
                    setGrants({ ...grants, library: false })
                    setError('')
                  }}
                >
                  加入任务
                </button>
              </div>
            )}
            {choose && (
              <div className="mini-picker">
                {materials.map((d) => {
                  const pid = documentProjectId(d, w.people)
                  const label =
                    (pid === SHARED_LIBRARY ? '跨项目共享' : w.projectName(pid)) + ' · ' + d.data.name
                  const attach = () => {
                    setFiles([
                      ...files,
                      { name: clip(label, 210), content: d.data.text, clipped: d.data.clipped },
                    ])
                    setChoose(false)
                    setGrants({ ...grants, library: false })
                    setError('')
                  }
                  return (
                    <button
                      type="button"
                      key={d.id}
                      disabled={files.some((f) => f.content === d.data.text) || files.length >= 6}
                      onClick={attach}
                    >
                      <FileText size={16} />
                      {label}
                    </button>
                  )
                })}
              </div>
            )}
          </>
        )}
        {reminder ? (
          <div className="hint">
            <BellRing size={17} />
            按所选时间在日程中新增提醒。主机休眠后会在恢复时补记最近一次。接收通知需保留 Windows
            托盘程序或打开网页。
          </div>
        ) : (
          <>
            <div className="section-line">
              <strong>本次允许使用</strong>
              {permitsLocal && canUseKey && !mustLocal && mode !== 'organize' && (
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={builtin}
                    onChange={(e) => {
                      setBuiltin(e.target.checked)
                      if (e.target.checked) setGrants({ ...grants, web: false })
                    }}
                  />
                  仅用内置工具
                </label>
              )}
            </div>
            <div className="grant-grid">
              {activeGrants.map((g) => {
                const I = grantIcons[g]
                const locked =
                  (mode === 'mail' && g === 'mail') ||
                  (mode === 'browse' && g === 'browser') ||
                  (mode === 'research' && g === 'web') ||
                  ((mode === 'brief' || mode === 'review') && g === 'agenda') ||
                  (mode === 'organize' && g === 'folder') ||
                  (watch && g === 'library')
                return (
                  <button
                    className={'grant' + (access[g] ? ' active' : '')}
                    key={g}
                    type="button"
                    aria-pressed={access[g]}
                    disabled={locked}
                    onClick={() => setGrants({ ...grants, [g]: !grants[g] })}
                  >
                    <I size={16} />
                    {grantNames[g]}
                    {access[g] && <Check size={14} />}
                  </button>
                )
              })}
            </div>
            {mode === 'organize' ? (
              <div className="hint">
                将文件放进{w.profile.name}的专用文件夹。只盘点该目录，预览并确认后再归档。
                <button
                  type="button"
                  className="text-button"
                  onClick={() => void desktop('folder', w.scope)}
                >
                  打开文件夹
                </button>
              </div>
            ) : (
              <div className="autonomy">
                <RowOption
                  label={limits.readOnly ? '只读日程与记忆' : allowedAuto ? '自主处理' : '逐项确认'}
                  desc={
                    usesMail
                      ? '从来信提取的操作需要你确认。邮箱任务禁用公开网页检索，起草回复不会发信。'
                      : limits.readOnly
                        ? '按目标要求，仅读取已授权资料，不更改日程与记忆。'
                        : limits.confirm
                          ? '目标要求先确认。新增待办也会等你勾选后再执行。'
                          : allowedAuto
                            ? access.agenda
                              ? '最多新增 10 项待办。修改已有记录或写入记忆前会询问。'
                              : '日程权限已关闭，不会新增待办。写入记忆前会询问。'
                            : '写入待办和记忆前，先展示待确认的内容。'
                  }
                >
                  <Switch
                    label="自主处理"
                    value={allowedAuto}
                    set={setAuto}
                    disabled={limits.confirm || limits.readOnly || usesMail}
                  />
                </RowOption>
                <div className="auto-flags">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={work.archive}
                      disabled={limits.noArchive}
                      onChange={(e) => setArchive(e.target.checked)}
                    />
                    报告归档到资料库
                  </label>
                  {allowedAuto && access.agenda && (
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={follow}
                        onChange={(e) => setFollow(e.target.checked)}
                      />
                      安排后续跟进
                    </label>
                  )}
                </div>
                {work.follow && (
                  <p className="subtext">
                    未注明日期的待办会排到下一个有空的工作日。自动创建的记录可以撤销。
                  </p>
                )}
              </div>
            )}
            <div className="flow-preview">
              {stepLabels(work).map((text, i) => (
                <span key={text}>
                  {i > 0 && <ChevronRight size={13} />}
                  {text}
                </span>
              ))}
            </div>
            <p className="subtext">
              {customRequired
                ? '此任务需要配置模型服务商。也可以选择「整理文件」或「生成简报」先试用内置工具。'
                : localOnly && mode === 'browse'
                  ? '在独立浏览器逐屏摘录网页文字，最多 6 屏。连接模型 后可根据目标选择链接和分析页面。'
                  : localOnly
                    ? '使用内置流程' +
                      (mode === 'digest' ? '提取关键原句和明确标注的待办。' : '生成固定格式的结果。') +
                      '不使用开放式推理。'
                    : '会将目标、附件和选用的资料交给当前模型服务商处理，并启用 ReAct 多步工具调用' +
                      (access.web ? '和 6 次联网调用' : '') +
                      '，按账户用量计费。'}
            </p>
            {work.inChat && <p className="subtext">确认后，任务目标和进度会显示在当前对话中。</p>}
            {schedule && w.session && !ag.remote && !ag.board.key && !permitsLocal && (
              <div className="hint">定时调用需要在设置中勾选加密保存密钥。</div>
            )}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  )
}

function JobTag({ job }: { job: JobSummary }) {
  return (
    <Badge tone={tone[job.status]}>
      {job.status === 'running' && <Spinner />}
      {job.handoff ? '已接管' : jobStatus[job.status]}
    </Badge>
  )
}
function TaskCenter() {
  const c = useApp()
  const { ag, w } = c
  const { board, tab } = ag
  const [filter, setFilter] = useState('全部')
  const list = board.jobs.filter(
    (j) =>
      filter === '全部' ||
      (filter === '进行中' && (isActive(j) || j.status === 'waiting')) ||
      (filter === '有文件' && !!j.count) ||
      (filter === '已完成' && j.status === 'done'),
  )
  const runningCount = board.jobs.filter(isActive).length
  const waitingCount = board.jobs.filter((j) => j.status === 'waiting').length
  const routine = tab === 'routines'
  const onNew = () => c.openAgent({ mode: routine ? 'brief' : 'custom', schedule: routine })
  return (
    <div className="page">
      <div className="page-inner agent-board">
        <div className="page-head">
          <div>
            <h1>任务中心</h1>
            {(runningCount > 0 || waitingCount > 0) && (
              <p>
                {[
                  runningCount && runningCount + ' 项进行中',
                  waitingCount && waitingCount + ' 项等你处理',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </div>
          <div className="row-buttons">
            <Icon label="刷新任务" onClick={() => void ag.refresh()}>
              <RefreshCw />
            </Icon>
            <button className="primary" onClick={onNew}>
              <Plus />
              {routine ? '新建定时任务' : '新任务'}
            </button>
          </div>
        </div>
        <div className="starter-grid">
          {(['brief', 'research', 'digest', board.folder ? 'organize' : 'review'] as Mode[]).map((s) => (
            <button
              className="starter"
              key={s}
              onClick={() => c.openAgent({ mode: s, schedule: routine })}
            >
              <span className="starter-mark" aria-hidden="true">
                {s === 'brief' ? (
                  <Sunrise />
                ) : s === 'research' ? (
                  <Telescope />
                ) : s === 'digest' ? (
                  <FileText />
                ) : s === 'review' ? (
                  <ChartNoAxesColumn />
                ) : (
                  <Folder />
                )}
              </span>
              <div>
                <strong>{skills[s].name}</strong>
                <small>{skills[s].description}</small>
              </div>
            </button>
          ))}
        </div>
        <div className="row-view">
          <div className="tabs primary-tabs">
            <button className={routine ? '' : 'chosen'} onClick={() => ag.setTab('jobs')}>
              <ListChecks />
              任务记录<small>{board.jobs.length}</small>
            </button>
            <button className={routine ? 'chosen' : ''} onClick={() => ag.setTab('routines')}>
              <Clock3 />
              定时任务<small>{board.routines.length}</small>
            </button>
          </div>
          {!routine && (
            <select
              className="fit"
              aria-label="筛选任务"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              {['全部', '进行中', '已完成', '有文件'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          )}
        </div>
        {ag.fault ? (
          <div className="pane">
            <Empty icon={CircleAlert} title="连接异常" desc={ag.fault}>
              <button className="subtle" onClick={() => void ag.refresh()}>
                重试
              </button>
            </Empty>
          </div>
        ) : (
          <div className="pane execution-list">
            {routine ? (
              board.routines.length ? (
                board.routines.map((r) => <RoutineRow key={r.id} item={r} />)
              ) : (
                <Empty
                  icon={CalendarClock}
                  title="还没有定时任务"
                  desc={'可以让' + c.profile.name + '每天早晨生成简报，或在资料库加入新文件时自动整理。'}
                >
                  <button className="soft-blue" onClick={onNew}>
                    <Plus />
                    新建定时任务
                  </button>
                </Empty>
              )
            ) : list.length ? (
              list.map((j) => (
                <button className="job-line" key={j.id} onClick={() => c.openJob(j.id)}>
                  <span className="mini-icon">
                    {j.schedule ? <Clock3 /> : <Bot />}
                    {j.unread && <b />}
                  </span>
                  <div className="job-line-main">
                    <strong>{j.goal}</strong>
                    <span>
                      {j.info} · {readableTime(new Date(j.started))}
                      {!!j.count && ' · ' + j.count + ' 份文件'}
                    </span>
                  </div>
                  <JobTag job={j} />
                  <ChevronRight size={17} />
                </button>
              ))
            ) : (
              <Empty
                icon={Bot}
                title={filter === '全部' ? '交给' + c.profile.name + '第一项任务' : '没有匹配的任务'}
                desc={
                  '从整理一份会议记录开始。' + c.profile.name + '会提炼行动项、生成报告，并安排跟进。'
                }
              >
                <button className="soft-blue" onClick={() => c.openAgent({ mode: 'digest' })}>
                  <FolderOpen />
                  整理资料
                </button>
              </Empty>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function RoutineRow({ item: r }: { item: Routine }) {
  const c = useApp()
  const { ag } = c
  const span =
    r.cadence === 'weekly'
      ? '每周' + days[r.weekday]
      : r.cadence === 'once'
        ? r.date
        : cadenceLabel[r.cadence]
  const cmd = (action: string) => void ag.execute({ id: r.id, action: 'routine-' + action })
  return (
    <article className="routine-row">
      <span className="mini-icon">
        <AlarmClock />
      </span>
      <div className="job-line-main">
        <strong>{r.work.goal}</strong>
        <span>
          {span} {r.cadence !== 'watch' && r.time} ·{' '}
          {r.enabled ? (r.next ? '下次 ' + readableTime(new Date(r.next)) : '监听中') : '已停用'}
        </span>
      </div>
      <div className="row-buttons tight">
        <Switch label="启用定时任务" disabled={ag.pending} value={r.enabled} set={() => cmd('toggle')} />
        {r.cadence !== 'watch' && (
          <Icon label="立即执行一次" onClick={() => void c.runJob({ action: 'routine-run', id: r.id })}>
            <Play />
          </Icon>
        )}
        <Icon label="编辑定时任务" onClick={() => c.openAgent({ mode: r.work.mode, routine: r })}>
          <Pencil />
        </Icon>
        <Icon
          label="删除定时任务"
          onClick={() =>
            c.setModal({
              type: 'confirm',
              title: '删除定时任务',
              body: '将停止后续触发，过去的执行记录会保留。',
              ok: '删除',
              run: () => cmd('delete'),
              danger: true,
            })
          }
        >
          <Trash2 />
        </Icon>
      </div>
    </article>
  )
}

function Pending({ job: j }: { job: Job }) {
  const c = useApp()
  const [answer, setAnswer] = useState('')
  const [selected, setSelected] = useState<number[]>(() => j.pending?.changes?.map((_, i) => i) ?? [])
  const [dates, setDates] = useState(
    () =>
      j.pending?.changes?.map((c, i) => ({ index: i, date: c.date ?? '', time: c.time ?? '' })) ?? [],
  )
  if (!j.pending) return null
  const question = j.pending
  const changing = !!question.changes?.length
  const respond = (accept: boolean) =>
    void c.ag.execute({
      action: 'answer',
      id: j.id,
      pauseId: question.id,
      accept,
      answer,
      selected: changing ? selected : undefined,
      deadlines: accept
        ? dates.filter((d) => selected.includes(d.index) && question.changes?.[d.index].checkTime)
        : undefined,
    })
  return (
    <section className="pane pending">
      <h2>
        <ShieldCheck />
        等你确认
      </h2>
      <p>{question.question}</p>
      {question.remote && (
        <div className="mcp-call">
          <strong>
            {question.remote.service} · {question.remote.label}
          </strong>
          <p>
            {question.remote.host} · {question.remote.call.name}
          </p>
          <p>{question.remote.description}</p>
          <pre className="plain-preview">{JSON.stringify(question.remote.call.args, null, 2)}</pre>
          <small>
            {question.remote.read ? '查询工具' : '可能产生外部变更或费用'} · 确认仅本次有效，到{' '}
            {clock(new Date(question.remote.expires))} 失效
          </small>
        </div>
      )}
      {changing && (
        <div className="check-changes">
          {question.changes?.map((item, i) => (
            <div key={i} className="proposed-line">
              <label>
                <input
                  type="checkbox"
                  aria-label={'允许' + actions[item.action] + ' ' + item.text}
                  checked={selected.includes(i)}
                  onChange={(e) =>
                    setSelected(e.target.checked ? [...selected, i] : selected.filter((k) => k !== i))
                  }
                />
                <Badge tone="orange">{actions[item.action]}</Badge>
                <span>
                  {item.text}
                  <small>
                    {[
                      item.from && item.action === 'reschedule' ? '原定 ' + item.from : '',
                      !item.checkTime && item.date,
                      !item.checkTime && item.time,
                      item.to,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  </small>
                </span>
              </label>
              {item.checkTime && selected.includes(i) && (
                <div className="correct-time">
                  <input
                    aria-label={'待办日期 ' + (i + 1)}
                    type="date"
                    value={dates[i].date}
                    onChange={(e) =>
                      setDates(
                        dates.map((v, k) =>
                          k === i
                            ? { ...v, date: e.target.value, time: e.target.value ? v.time : '' }
                            : v,
                        ),
                      )
                    }
                  />
                  <input
                    aria-label={'待办时间 ' + (i + 1)}
                    type="time"
                    disabled={!dates[i].date}
                    value={dates[i].time}
                    onChange={(e) =>
                      setDates(dates.map((v, k) => (k === i ? { ...v, time: e.target.value } : v)))
                    }
                  />
                  <button
                    type="button"
                    className="bare small"
                    onClick={() =>
                      setDates(dates.map((v, k) => (k === i ? { ...v, date: '', time: '' } : v)))
                    }
                  >
                    不设日期
                  </button>
                  {!dates[i].date && <small>留空将保存为未定期待办</small>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {!changing && !question.remote && (
        <textarea
          rows={3}
          placeholder={'补充信息，让' + c.profile.name + '继续…'}
          aria-label="补充信息"
          maxLength={2500}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
        />
      )}
      <div className="row-buttons">
        <button
          className="primary"
          disabled={
            c.ag.pending ||
            (question.remote
              ? c.now.getTime() >= question.remote.expires
              : changing
                ? !selected.length
                : !answer.trim())
          }
          onClick={() => respond(true)}
        >
          {c.ag.pending ? <Spinner /> : <Check />}
          {question.remote
            ? '确认调用一次'
            : changing
              ? '确认执行 ' + selected.length + ' 项'
              : '发送并继续'}
        </button>
        <button className="subtle" disabled={c.ag.pending} onClick={() => respond(false)}>
          {question.remote ? '取消本次调用' : '跳过这一步'}
        </button>
      </div>
    </section>
  )
}

function OutputFiles({ job: j }: { job: Job }) {
  const c = useApp()
  return (
    <section className="pane result-files">
      <h2>
        <FileCheck2 />
        交付文件 <small>{j.outputs.length}</small>
      </h2>
      {j.outputs.map((o, i) => (
        <div className="doc-row" key={i}>
          <span className="mini-icon">
            <FileText />
          </span>
          <button className="doc-main" onClick={() => c.ag.setOutput(o)}>
            <strong>{o.name}</strong>
            <small>
              {o.format === 'csv' ? 'CSV' : o.format === 'markdown' ? 'Markdown · Word' : 'TXT'} ·{' '}
              {o.content.length.toLocaleString()} 字符
            </small>
          </button>
          <Icon label="预览文件" onClick={() => c.ag.setOutput(o)}>
            <Eye />
          </Icon>
          <Icon label="下载文件" onClick={() => deliver(o)}>
            <Download />
          </Icon>
        </div>
      ))}
    </section>
  )
}

function Receipts({ job: j }: { job: Job }) {
  const c = useApp()
  return (
    <section className="pane receipts">
      <div className="spread">
        <h2>
          <CheckCheck />
          已自动处理
        </h2>
        <button
          className="bare small"
          onClick={() =>
            c.setModal({
              type: 'confirm',
              title: '撤销本次自动写入',
              body: '仅移除本次自动归档和新增的待办。报告仍留在任务里，之后你修改过的记录会保留。',
              ok: '撤销',
              run: () =>
                void c.ag.execute({ action: 'undo-delivery', id: j.id }, () =>
                  c.toast('已核对并撤销自动写入'),
                ),
            })
          }
        >
          <Undo2 />
          撤销
        </button>
      </div>
      {j.receipts?.map((r) => (
        <button
          key={r.id}
          className="receipt"
          onClick={() => (r.kind === 'task' ? c.tasks(r.date || dateKey()) : c.memories(true))}
        >
          {r.kind === 'task' ? <CalendarCheck2 size={18} /> : <FolderArchive size={18} />}
          <span>
            {r.label}
            <small>
              {r.kind === 'task'
                ? '待办 · ' + when({ date: r.date || '', time: r.time || '' })
                : '已归档至资料库'}
            </small>
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
    </section>
  )
}

function JobDetails() {
  const c = useApp()
  const { ag } = c
  const j = ag.job
  const [all, setAll] = useState(false)
  const [followup, setFollowup] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  useEffect(() => {
    if (j && j.status === 'done') void c.w.refresh()
  }, [j?.id, j?.status])
  if (!j)
    return (
      <div className="page">
        <div className="page-inner">
          <button className="bare" onClick={() => c.jobs()}>
            <ChevronLeft />
            任务中心
          </button>
          {ag.fault ? (
            <Empty icon={CircleAlert} title="暂时无法打开任务" desc={ag.fault} />
          ) : (
            <Spinner />
          )}
        </div>
      </div>
    )
  const active = isActive(j)
  const events = all || j.events.length < 9 ? j.events : [...j.events.slice(0, 2), ...j.events.slice(-5)]
  const hasPaused = j.status === 'waiting' && !!j.pending
  const rerun = () =>
    j.work.readSpace !== undefined
      ? c.show('space')
      : j.work.mcp
        ? c.settings('connections', j.work.mcp.id)
        : c.openAgent({ mode: j.mode, goal: j.work.goal, files: j.work.files, preset: j.work })
  const resume = () => {
    if (!followup.trim()) return
    const files: Attachment[] = j.outputs
      .slice(0, 4)
      .map((o) => ({ name: o.name + '.md', content: o.content.slice(0, 53000) }))
    if (!files.length && j.result)
      files.push({ name: '上次任务结果.txt', content: j.result.slice(0, 50000) })
    c.openAgent({ mode: inferAgent(followup, !!files.length) ?? 'custom', goal: followup, files })
  }
  return (
    <div className="page">
      <div className="page-inner job-detail">
        <div className="job-controls">
          <button className="back-link" onClick={() => c.jobs()}>
            <ChevronLeft />
            全部任务
          </button>
          <div className="row-buttons tight">
            {active || hasPaused || j.handoff ? (
              <button
                className="subtle small"
                disabled={ag.pending}
                onClick={() => void ag.execute({ action: 'stop', id: j.id })}
              >
                <Square size={14} />
                停止
              </button>
            ) : (
              <>
                <button className="subtle small" onClick={rerun}>
                  <Pencil />
                  {j.work.readSpace !== undefined
                    ? '重新选择工作空间'
                    : j.work.mcp
                      ? '管理接入'
                      : '调整目标'}
                </button>
                {j.work.readSpace === undefined && !j.inFlight && (
                  <button
                    className="subtle small"
                    disabled={ag.pending}
                    onClick={() => void c.runJob({ action: 'retry', id: j.id })}
                  >
                    <RefreshCw />
                    再次执行
                  </button>
                )}
                <Icon
                  label="删除任务记录"
                  onClick={() =>
                    c.setModal({
                      type: 'confirm',
                      title: '删除任务记录',
                      body: '本次记录、附件及交付文件将被删除。已归档的资料和日程中的待办不受影响。',
                      ok: '删除',
                      danger: true,
                      run: () => void ag.execute({ action: 'delete', id: j.id }, () => c.jobs()),
                    })
                  }
                >
                  <Trash2 />
                </Icon>
              </>
            )}
          </div>
        </div>
        <div className="job-title">
          <div className="row-buttons">
            <JobTag job={j} />
            <span className="meta">
              {skills[j.mode].name} ·{' '}
              {j.driver === 'model' ? 'Agent 模型' : j.driver === 'local' ? '内置工具' : c.profile.name}{' '}
              · {readableTime(new Date(j.started))}
            </span>
          </div>
          <h1>{j.work.goal}</h1>
          <div className="grant-list">
            {j.work.readSpace !== undefined && (
              <span>
                本次只读 ·{' '}
                {j.work.readSpace === 'shared'
                  ? '团队共享'
                  : (c.w.people.find((m) => m.id === j.work.readSpace)?.profile.name ?? '授权空间')}
              </span>
            )}
            <span>{j.work.readOnly ? '只读' : j.work.auto ? '自主处理' : '逐项确认'}</span>
            {(Object.keys(j.work.access) as Grant[]).map(
              (k) => j.work.access[k] && <span key={k}>{grantNames[k]}</span>,
            )}
            {j.work.files?.map((f, i) => (
              <button
                key={i}
                title="查看输入资料"
                onClick={() => c.setModal({ type: 'text', title: f.name, body: f.content })}
              >
                <Paperclip size={14} />
                {clip(f.name, 36)}
              </button>
            ))}
          </div>
        </div>
        <div className="job-grid">
          <div className="job-main">
            {j.browsing && (active || j.handoff) && (
              <section className="pane spread">
                <div>
                  <h3>{j.handoff ? '你已接管浏览器' : c.profile.name + '正在浏览'}</h3>
                  <p className="subtext">
                    {j.handoff
                      ? '可手动翻页、查找，再将页面交给' + c.profile.name + '。'
                      : '查看当前页面或随时接管。'}
                  </p>
                </div>
                <button className="soft-blue small" onClick={() => c.openBrowser(j.id)}>
                  打开浏览器
                </button>
              </section>
            )}
            {hasPaused && <Pending key={j.pending?.id} job={j} />}
            {j.error && (
              <section className="pane run-error">
                <h2>
                  <CircleAlert />
                  任务暂时未完成
                </h2>
                <p>{j.error}</p>
                <div className="row-buttons">
                  {j.error.includes('模型') && (
                    <button className="soft-blue small" onClick={() => c.settings('model')}>
                      <KeyRound />
                      模型设置
                    </button>
                  )}
                  <button className="subtle small" onClick={rerun}>
                    {j.work.mcp ? '检查接入' : '修改后重试'}
                  </button>
                </div>
              </section>
            )}
            {!!j.drafts?.length && (
              <section className="pane">
                <h2>
                  <Mail />
                  邮件草稿 · 尚未发送
                </h2>
                {j.drafts.map((d, i) => (
                  <button key={i} className="doc-row" onClick={() => setDraft(d)}>
                    <Mail />
                    <span className="doc-main">
                      <strong>{d.subject}</strong>
                      <small>{d.to}</small>
                    </span>
                    <ChevronRight />
                  </button>
                ))}
              </section>
            )}
            {draft && (
              <Compose
                draft={draft}
                close={() => setDraft(null)}
                readonly={
                  ag.remote || !ag.board.accounts?.some((a) => a.id === draft.account && a.canSend)
                }
              />
            )}
            {!!j.outputs.length && <OutputFiles job={j} />}
            {!!j.receipts?.length && <Receipts job={j} />}
            {!!j.moved?.length && (
              <section className="pane receipts">
                <div className="spread">
                  <h2>已归档 {j.moved.length} 个文件</h2>
                  <button
                    className="subtle small"
                    onClick={() => void ag.execute({ action: 'undo', id: j.id })}
                  >
                    <Undo2 />
                    撤销归档
                  </button>
                </div>
              </section>
            )}
            {active && (
              <section className="pane">
                <div className="progress-head">
                  <Spinner />
                  <strong>{j.info}</strong>
                </div>
                <p className="subtext">
                  {ag.remote || c.w.status?.mode !== 'desktop'
                    ? '可以离开本页，主机运行时任务会继续。'
                    : '可以收起到托盘，让' + c.profile.name + '在后台继续执行。'}
                </p>
                {j.plan.length > 0 && (
                  <ol className="plan">
                    {j.plan.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ol>
                )}
              </section>
            )}
            {!!j.vendorReceipts?.length && (
              <section className="pane vendor-response">
                <h2>
                  <ShieldCheck />
                  服务回执
                </h2>
                {j.vendorReceipts.map((r, i) => (
                  <details key={i}>
                    <summary>
                      {r.service} · {r.label} · {r.name}
                    </summary>
                    <div className="spread">
                      <small className="meta">{readableTime(new Date(r.at))}</small>
                      <Icon label="复制服务回执" onClick={() => void c.copy(r.received)}>
                        <Copy />
                      </Icon>
                    </div>
                    <strong>发送的参数</strong>
                    <pre>{JSON.stringify(r.sent, null, 2)}</pre>
                    <strong>服务返回</strong>
                    <pre>{r.received}</pre>
                  </details>
                ))}
              </section>
            )}
            {j.result && (
              <section className="pane result-body">
                <div className="spread">
                  <h2>
                    <Sparkles />
                    {j.work.mcp
                      ? j.work.builtin
                        ? '服务回执'
                        : c.profile.name + '整理的结果'
                      : '任务结果'}
                  </h2>
                  <div className="row-buttons tight">
                    <Icon label="转为应用草稿" onClick={() => c.openSoftware({ value: j.result })}>
                      <Monitor />
                    </Icon>
                    <Icon label="复制结果" onClick={() => void c.copy(j.result)}>
                      <Copy />
                    </Icon>
                    <Icon
                      label="下载 Word 结果"
                      onClick={() =>
                        deliver({ name: j.goal, format: 'markdown', content: j.result }, true)
                      }
                    >
                      <Download />
                    </Icon>
                  </div>
                </div>
                <Markdown text={j.result} />
              </section>
            )}
            {j.status === 'stopped' && (
              <div className="pane">
                <h2>已停止这项任务</h2>
                <p className="subtext">未执行的步骤已经取消，已交付的内容仍可以下载。</p>
              </div>
            )}
            {j.status === 'done' && (
              <section className="pane next-job">
                <strong>继续处理这份结果</strong>
                <div>
                  <input
                    aria-label="后续任务"
                    value={followup}
                    placeholder="例如，结合最新资料做一份对比表…"
                    onChange={(e) => setFollowup(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) resume()
                    }}
                  />
                  <button disabled={!followup.trim()} className="soft-blue" onClick={resume}>
                    继续
                  </button>
                </div>
                <div className="row-buttons">
                  <button
                    className="bare small"
                    onClick={() =>
                      c.editTask({
                        ...blankTask,
                        date: dateKey(addDays(new Date(), 1)),
                        text: '跟进：' + clip(j.goal, 65),
                      })
                    }
                  >
                    <CalendarClock />
                    添加跟进
                  </button>
                  <button
                    className="bare small"
                    onClick={() => c.openSoftware({ value: j.result || j.outputs[0]?.content })}
                  >
                    <Monitor />
                    转为应用草稿
                  </button>
                  {j.work.readSpace === undefined && !j.work.mcp && (
                    <button
                      className="bare small"
                      onClick={() =>
                        c.openAgent({ mode: j.mode, goal: j.work.goal, schedule: true, preset: j.work })
                      }
                    >
                      <Clock3 />
                      定期执行
                    </button>
                  )}
                </div>
              </section>
            )}
          </div>
          <div className="job-side">
            <section className="pane event-log">
              <div className="spread">
                <h2>执行过程</h2>
                <Badge tone="gray">{j.events.length} 条</Badge>
              </div>
              {events.map((ev, i) => (
                <div key={ev.at + ' ' + i} className={'event' + (ev.bad ? ' failed' : '')}>
                  {!all && j.events.length >= 9 && i === 2 && (
                    <button className="more-events" onClick={() => setAll(true)}>
                      展示全部步骤
                    </button>
                  )}
                  <span>
                    <CheckCircle2 />
                  </span>
                  <div>
                    <strong>{ev.title}</strong>
                    <time>{clock(new Date(ev.at))}</time>
                    <p>{ev.detail}</p>
                  </div>
                </div>
              ))}
            </section>
            {j.page && <PagePreview view={j.page} />}
            {!!j.sources.length && (
              <section className="pane sources">
                <h2>参考来源</h2>
                {j.sources.map((src, i) => (
                  <SafeLink href={src.url} key={src.url + i}>
                    {src.title || src.url}
                  </SafeLink>
                ))}
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function OutputDialog({ output: o }: { output: Output }) {
  const c = useApp()
  const close = () => c.ag.setOutput(null)
  const curPid = c.w.profile.projectId ?? ''
  const inLibrary = documentsForProject(c.w.all, c.w.people, curPid, false).some(
    (r) => r.data.text === o.content,
  )
  const archive = async () => {
    const record = newRecord('document', {
      name: o.name + '.' + (o.format === 'markdown' ? 'md' : o.format === 'csv' ? 'csv' : 'txt'),
      text: o.content,
      projectId: curPid,
      generated: true,
      active: true,
    })
    if (await c.w.commit(record)) c.toast('已归档至资料库')
  }
  return (
    <Dialog
      title={o.name}
      close={close}
      icon={FileText}
      className="output-dialog"
      footer={
        <>
          <button
            className="bare small archive-action"
            disabled={inLibrary}
            onClick={() => void archive()}
          >
            <Archive />
            {inLibrary ? '已归档' : '归档'}
          </button>
          <button className="subtle small" onClick={() => deliver(o)}>
            <Download />
            下载 {o.format === 'markdown' ? 'Markdown' : o.format === 'csv' ? 'CSV' : 'TXT'}
          </button>
          {o.format !== 'csv' && (
            <button className="primary small" onClick={() => deliver(o, true)}>
              <Download />
              下载 Word
            </button>
          )}
        </>
      }
    >
      {o.format === 'markdown' ? (
        <Markdown text={o.content} />
      ) : (
        <pre className="plain-preview">{o.content}</pre>
      )}
    </Dialog>
  )
}
export function AgentPages() {
  const { route } = useApp()
  const { ag } = useApp()
  return route === 'job' ? <JobDetails key={ag.current} /> : <TaskCenter />
}
export function AgentDialogs() {
  const { ag } = useApp()
  return (
    <>
      {ag.form &&
        (ag.form.mode === 'domestic' ? (
          <DomesticDialog option={ag.form} />
        ) : (
          <WorkForm option={ag.form} />
        ))}
      {ag.output && <OutputDialog output={ag.output} />}
    </>
  )
}
