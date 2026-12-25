import { useThreadFollow } from './useThreadFollow'
import { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ClipboardList,
  Copy,
  FileDown,
  FileText,
  Layers,
  ListChecks,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  UsersRound,
} from 'lucide-react'
import { useApp } from './controller'
import { agentCommand, decodeRow, download, resolveApproval, streamDiscussion } from './api'
import { Face, Stack } from './Faces'
import { CitationBar } from './CompanyView'
import { Icon, Markdown, Spinner } from './ui'
import {
  newRecord,
  uid,
  clip,
  type GroupWorkflow,
  type Round,
  type RoundTask,
  type Stored,
  type Row,
} from './types'
import { shared, sharedUpdate, readRequest } from './company'
import { credentialText } from './mcp'
import { readableTime } from './time'
import { extractGroupArtifacts } from './artifacts'
import { ArtifactsPanel } from './ArtifactsPanel'

type LiveDraft = {
  roundId: string
  member: string
  phase: 'opinion' | 'response' | 'summary' | 'report'
  text: string
}

const DEPTH_PRESETS: { value: number; title: string; desc: string }[] = [
  { value: 3, title: '3 轮 · 快速对齐', desc: '简洁表态并快速推进到总结' },
  { value: 6, title: '6 轮 · 推荐默认', desc: '充分交换意见与多轮追问' },
  { value: 10, title: '10 轮 · 深度碰撞', desc: '展开细节、反例与权衡' },
  { value: 15, title: '15 轮 · 长程研讨', desc: '复杂架构与多方方案评审' },
  { value: 20, title: '20 轮 · 马拉松讨论', desc: '超长连续接力辩论' },
  {
    value: 0,
    title: '自由连聊 · 聊透自动收口',
    desc: '不限固定轮数，主持人自动纠偏并在达成实质共识后收口（可随时提前总结）',
  },
]

const WORKFLOW_PRESETS: { value: GroupWorkflow; short: string; title: string; desc: string }[] = [
  { value: 'discuss', short: '仅讨论', title: '仅讨论', desc: '聊完汇总结论，也可手动点「拆解并分工」' },
  {
    value: 'plan_tasks',
    short: '聊完出分工',
    title: '聊完出分工',
    desc: '讨论完自动生成可编辑任务板，确认后并行执行',
  },
  {
    value: 'auto_execute',
    short: '聊完自动执行',
    title: '聊完自动执行',
    desc: '聊完直接分工并行干活，做完自动回群汇报进度',
  },
]

const CONTINUE_PROMPT = '继续刚才的讨论，深入补充未展开的关键细节和分歧，给出更落地的结论。'

const phases = { opinion: '发言', response: '回应', summary: '总结', report: '进度汇报' }
const taskStatusLabels: Record<RoundTask['status'], string> = {
  planned: '待开始',
  queued: '排队中',
  running: '执行中',
  waiting: '等待确认',
  done: '已完成',
  failed: '失败',
  stopped: '已停止',
}

const isRoundStreaming = (r?: Round) =>
  !!r &&
  (r.status === 'running' ||
    r.taskStage === 'planning' ||
    r.taskStage === 'executing' ||
    r.taskStage === 'reporting')

const minutes = (r: Round) =>
  '# ' +
  r.topic +
  '\n\n' +
  r.posts
    .map(
      (p) =>
        '## ' +
        (r.people.find((m) => m.id === p.member)?.name ?? '成员') +
        ' · ' +
        phases[p.phase] +
        '\n\n' +
        p.text,
    )
    .join('\n\n')
const errorText = (err: unknown) => (err instanceof Error ? err.message : '群聊暂时不可用。')

function GroupTaskBoard({
  groupId,
  item,
  remote,
  onReceive,
  onError,
}: {
  groupId: string
  item: Row<'round'>
  remote: boolean
  onReceive: (row: Stored) => void
  onError: (msg: string) => void
}) {
  const c = useApp()
  const r = item.data
  const stage = r.taskStage ?? 'idle'
  const tasks = r.tasks ?? []
  const [draftTasks, setDraftTasks] = useState<RoundTask[]>(tasks)
  const [submitting, setSubmitting] = useState(false)
  const [approvingId, setApprovingId] = useState('')

  const tasksSig = (r.tasks ?? []).map((t) => t.id).join(',')
  useEffect(() => {
    setDraftTasks(r.tasks ?? [])
  }, [item.id, stage, tasksSig])

  if (stage !== 'planning' && !tasks.length) return null

  const doneCount = tasks.filter((t) => t.status === 'done').length
  const busyTasks = stage === 'executing' || stage === 'reporting'
  const hasRetryable = tasks.some((t) => t.status === 'failed' || t.status === 'stopped')

  const callTaskAction = async (
    action: string,
    extra?: Record<string, unknown>,
  ): Promise<boolean> => {
    setSubmitting(true)
    try {
      const res = await agentCommand<Stored>(
        { action, discussion: { group: groupId, round: item.id, ...extra } },
        remote,
      )
      const decoded = decodeRow(res)
      if (decoded && decoded.kind === 'round' && decoded.scope === groupId) {
        onReceive(decoded)
      }
      return true
    } catch (e) {
      onError(errorText(e))
      return false
    } finally {
      setSubmitting(false)
    }
  }

  const handleApprove = async (task: RoundTask, decision: 'approve' | 'reject') => {
    if (!task.pendingApproval) return
    setApprovingId(task.id)
    try {
      await resolveApproval(task.pendingApproval.id, decision)
      c.toast(decision === 'approve' ? '已允许该成员继续执行' : '已拒绝该操作')
    } catch (e) {
      onError(errorText(e))
    } finally {
      setApprovingId('')
    }
  }

  const cycleMember = (taskId: string, curMemberId: string) => {
    if (!r.people.length) return
    const idx = r.people.findIndex((p) => p.id === curMemberId)
    const next = r.people[(idx + 1) % r.people.length]
    setDraftTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, member: next.id } : t)))
  }

  const stageLabel =
    stage === 'planning'
      ? '正在拆解任务…'
      : stage === 'planned'
        ? `待确认分工（${draftTasks.length} 项）`
        : stage === 'executing'
          ? `并行执行中（${doneCount}/${tasks.length}）`
          : stage === 'reporting'
            ? `成员汇报汇总中（${doneCount}/${tasks.length}）`
            : `已完成 ${doneCount}/${tasks.length}`

  return (
    <div className="group-task-board" aria-label="群聊任务分工板">
      <div className="group-task-head">
        <div className="group-task-title">
          <ListChecks size={15} />
          <strong>任务分工</strong>
          <span className={'group-task-stage ' + stage}>
            {(stage === 'planning' || busyTasks) && <Spinner />}
            <span>{stageLabel}</span>
          </span>
        </div>
        <div className="group-task-actions">
          {stage === 'planned' && (
            <>
              <button
                type="button"
                className="subtle small"
                disabled={submitting}
                onClick={() => void callTaskAction('discussion-plan-tasks')}
              >
                <RefreshCw size={13} />
                重新拆解
              </button>
              <button
                type="button"
                className="subtle small"
                disabled={submitting || !r.people.length}
                onClick={() =>
                  setDraftTasks((prev) => [
                    ...prev,
                    {
                      id: uid('gtask'),
                      member: r.people[prev.length % r.people.length].id,
                      title: '新增子任务',
                      goal: '补充具体目标与预期产出',
                      status: 'planned',
                      progress: '待开始',
                    },
                  ])
                }
              >
                <Plus size={13} />
                加一项
              </button>
              <button
                type="button"
                className="primary small"
                disabled={
                  submitting || !draftTasks.some((t) => t.title.trim() && t.goal.trim())
                }
                onClick={() =>
                  void callTaskAction('discussion-run-tasks', {
                    tasks: draftTasks
                      .filter((t) => t.title.trim() && t.goal.trim())
                      .map((t) => ({
                        id: t.id,
                        member: t.member,
                        title: t.title.trim(),
                        goal: t.goal.trim(),
                      })),
                  })
                }
              >
                <Play size={13} />
                全部开始执行
              </button>
            </>
          )}
          {busyTasks && (
            <button
              type="button"
              className="subtle small"
              disabled={submitting}
              onClick={() => void callTaskAction('discussion-stop-tasks')}
            >
              <Square size={12} />
              停止任务
            </button>
          )}
          {stage === 'done' && hasRetryable && (
            <button
              type="button"
              className="subtle small"
              disabled={submitting}
              onClick={() => void callTaskAction('discussion-run-tasks')}
            >
              <RefreshCw size={13} />
              重试未完成
            </button>
          )}
        </div>
      </div>

      {stage === 'planning' ? (
        <div className="group-task-loading">
          <Spinner />
          <span>主持人正在根据刚才的讨论拆解分工任务…</span>
        </div>
      ) : stage === 'planned' ? (
        <div className="group-task-list">
          {draftTasks.map((task) => {
            const owner = r.people.find((p) => p.id === task.member) ?? r.people[0]
            return (
              <div className="group-task-card editing" key={task.id}>
                <div className="group-task-edit-row">
                  <button
                    type="button"
                    className="group-task-owner-btn"
                    title="点击切换负责人"
                    onClick={() => cycleMember(task.id, task.member)}
                  >
                    <Face avatar={owner?.avatar} size={20} />
                    <span>{owner?.name ?? '成员'}</span>
                  </button>
                  <input
                    aria-label="任务标题"
                    maxLength={80}
                    value={task.title}
                    placeholder="任务标题"
                    onChange={(e) =>
                      setDraftTasks((prev) =>
                        prev.map((t) => (t.id === task.id ? { ...t, title: e.target.value } : t)),
                      )
                    }
                  />
                  <Icon
                    label="移除任务"
                    onClick={() => setDraftTasks((prev) => prev.filter((t) => t.id !== task.id))}
                  >
                    <Trash2 size={14} />
                  </Icon>
                </div>
                <textarea
                  rows={2}
                  aria-label="任务目标"
                  maxLength={1200}
                  value={task.goal}
                  placeholder="具体任务目标与预期产出"
                  onChange={(e) =>
                    setDraftTasks((prev) =>
                      prev.map((t) => (t.id === task.id ? { ...t, goal: e.target.value } : t)),
                    )
                  }
                />
              </div>
            )
          })}
        </div>
      ) : (
        <div className="group-task-list">
          {tasks.map((task) => {
            const owner = r.people.find((p) => p.id === task.member)
            return (
              <div className={'group-task-card ' + task.status} key={task.id}>
                <div className="group-task-card-top">
                  <Face avatar={owner?.avatar} size={24} />
                  <div className="group-task-card-meta">
                    <strong>{task.title}</strong>
                    <small>{owner?.name ?? '成员'}</small>
                  </div>
                  <span className={'group-task-status ' + task.status}>
                    {task.status === 'running' && <Spinner />}
                    {task.status === 'waiting' && <ShieldAlert size={12} />}
                    <span>{taskStatusLabels[task.status]}</span>
                  </span>
                </div>
                {task.progress && <p className="group-task-progress">{task.progress}</p>}
                {task.status === 'waiting' && task.pendingApproval && (
                  <div className="group-task-approval">
                    <span>{task.pendingApproval.title || task.pendingApproval.tool}</span>
                    {task.pendingApproval.summary && <small>{task.pendingApproval.summary}</small>}
                    <div className="group-task-approval-btns">
                      <button
                        type="button"
                        className="primary small"
                        disabled={approvingId === task.id}
                        onClick={() => void handleApprove(task, 'approve')}
                      >
                        允许本次
                      </button>
                      <button
                        type="button"
                        className="subtle small"
                        disabled={approvingId === task.id}
                        onClick={() => void handleApprove(task, 'reject')}
                      >
                        拒绝
                      </button>
                    </div>
                  </div>
                )}
                {(task.threadId || task.result || task.error) && (
                  <div className="group-task-card-foot">
                    {task.threadId && (
                      <button
                        type="button"
                        className="group-task-jump-btn"
                        onClick={() =>
                          void c.openGroupTaskThread(task.member, task.threadId!, task.questionId)
                        }
                      >
                        <span>查看对话过程</span>
                        <ArrowUpRight size={13} />
                      </button>
                    )}
                    {(task.result || task.error) && (
                      <details className="group-task-detail">
                        <summary>
                          查看执行详情
                          {typeof task.tracesCount === 'number' && task.tracesCount > 0
                            ? ` · 已调用工具 ${task.tracesCount} 次`
                            : ''}
                        </summary>
                        {task.error ? (
                          <p className="error">{task.error}</p>
                        ) : (
                          <Markdown text={task.result || ''} />
                        )}
                      </details>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function RoundView({
  groupId,
  item,
  remote,
  liveDraft,
  busy,
  hasRunning,
  onContinue,
  onReceive,
  onError,
}: {
  groupId: string
  item: Row<'round'>
  remote: boolean
  liveDraft: LiveDraft | null
  busy: boolean
  hasRunning: boolean
  onContinue: () => void
  onReceive: (row: Stored) => void
  onError: (msg: string) => void
}) {
  const c = useApp(),
    { w } = c
  const r = item.data
  const [store, setStore] = useState(false)
  const [planning, setPlanning] = useState(false)
  const sharedCopy = w.sharedDocuments.find((v) => v.data.origin === item.id)

  const archive = async () => {
    if (sharedCopy || store) return
    const data = {
      name: clip('群聊纪要 · ' + r.topic, 92),
      text: minutes(r).slice(0, 230000),
      origin: item.id,
      active: true,
      generated: true,
    }
    setStore(true)
    try {
      if (await w.rawCommit({ ...newRecord('document', data, 'document_' + item.id), scope: shared }))
        c.toast('群聊纪要已保存到共享工作空间')
    } finally {
      setStore(false)
    }
  }

  const triggerPlanTasks = async () => {
    if (planning || hasRunning) return
    setPlanning(true)
    try {
      const res = await agentCommand<Stored>(
        { action: 'discussion-plan-tasks', discussion: { group: groupId, round: item.id } },
        remote,
      )
      const decoded = decodeRow(res)
      if (decoded && decoded.kind === 'round' && decoded.scope === groupId) onReceive(decoded)
    } catch (e) {
      onError(errorText(e))
    } finally {
      setPlanning(false)
    }
  }

  const firstReportIdx = r.posts.findIndex((p) => p.phase === 'report')
  const preTaskPosts = firstReportIdx >= 0 ? r.posts.slice(0, firstReportIdx) : r.posts
  const postTaskPosts = firstReportIdx >= 0 ? r.posts.slice(firstReportIdx) : []
  const activeDraft = liveDraft && liveDraft.roundId === item.id ? liveDraft : null
  const activeSpeakerId = activeDraft?.member || r.speaker
  const active = r.people.find((m) => m.id === activeSpeakerId)
  const activePhase = (activeDraft?.phase ?? r.phase) as keyof typeof phases
  const showLiveBubble =
    r.status === 'running' || (r.taskStage === 'executing' && !!activeDraft) || r.taskStage === 'reporting'
  const roundBusy = isRoundStreaming(r)

  const renderPost = (post: Round['posts'][number], key: string) => {
    const speaker = r.people.find((p) => p.id === post.member)
    const linkedTask = post.taskId ? (r.tasks ?? []).find((t) => t.id === post.taskId) : undefined
    return (
      <article className="message assistant group-post" key={key}>
        <Face avatar={speaker?.avatar} size={35} />
        <div className="message-col">
          <div className="speaker-line">
            <strong>{speaker?.name}</strong>
            <span className={'speaker-phase ' + post.phase}>{phases[post.phase]}</span>
            {linkedTask && <small className="speaker-task-tag">{linkedTask.title}</small>}
          </div>
          <Markdown text={post.text} />
          <div className="msg-actions">
            <Icon label="复制发言" onClick={() => void c.copy(post.text)}>
              <Copy />
            </Icon>
            <Icon
              label="提取为记忆或灵魂"
              onClick={() => c.setModal({ type: 'adopt', scope: post.member, text: post.text })}
            >
              <Sparkles />
            </Icon>
            <Icon
              label="从发言创建待办"
              onClick={() =>
                c.setModal({
                  type: 'task',
                  assign: true,
                  scope: post.member,
                  value: {
                    date: '',
                    time: '',
                    done: false,
                    important: false,
                    text: clip(post.text, 160),
                    note: clip('来自群聊 · ' + w.group?.data.name + '\n' + post.text, 3900),
                  },
                })
              }
            >
              <ClipboardList />
            </Icon>
          </div>
        </div>
      </article>
    )
  }

  return (
    <section className="discussion-round">
      <div className="time-gap">
        {readableTime(new Date(r.started))} · {r.mode === 'model' ? '模型群聊' : '本地提纲'}
      </div>
      <div className="message you">
        <div className="message-col">
          {r.cite && <small className="meta">本轮引用 · {r.cite}</small>}
          <div className="user-bubble">{r.topic}</div>
        </div>
      </div>

      {preTaskPosts.map((post, i) => renderPost(post, `pre-${i}`))}

      <GroupTaskBoard
        groupId={groupId}
        item={item}
        remote={remote}
        onReceive={onReceive}
        onError={onError}
      />

      {postTaskPosts.map((post, i) => renderPost(post, `post-${i}`))}

      {showLiveBubble && (
        <article className="message assistant group-post streaming" aria-live="polite">
          <Face avatar={active?.avatar} size={35} />
          <div className="message-col">
            <div className="speaker-line">
              <strong>{active?.name ?? '成员'}</strong>
              <span className={'speaker-phase live ' + activePhase}>
                {activePhase === 'summary'
                  ? '正在总结…'
                  : activePhase === 'report'
                    ? '正在汇报进度…'
                    : '正在输入…'}
                {r.status === 'running'
                  ? r.limit > 0
                    ? ` · ${r.posts.length + 1}/${r.limit}`
                    : ` · 第 ${r.posts.length + 1} 条（自由连聊）`
                  : ''}
              </span>
            </div>
            {activeDraft?.text ? (
              <Markdown text={activeDraft.text} />
            ) : (
              <div className="generating group-typing" aria-label="正在生成回复">
                <div className="loader-dots">
                  <b />
                  <b />
                  <b />
                </div>
              </div>
            )}
          </div>
        </article>
      )}
      {r.error && (
        <p className="error" role="alert">
          {r.error}
        </p>
      )}
      {r.status === 'stopped' && <div className="time-gap">已停止本轮群聊</div>}
      {!roundBusy && !!r.posts.length && (
        <div className="round-tools">
          {r.status === 'done' && !(r.tasks && r.tasks.length) && r.taskStage !== 'planning' && (
            <button
              className="subtle small"
              disabled={planning || hasRunning}
              onClick={() => void triggerPlanTasks()}
            >
              <ListChecks size={14} />
              {planning ? '拆解中…' : '拆解并分工'}
            </button>
          )}
          <button
            className="subtle small"
            disabled={!!sharedCopy || store}
            onClick={() => void archive()}
          >
            {sharedCopy ? <Check /> : <FileText />}
            {sharedCopy ? '已共享纪要' : '保存到共享空间'}
          </button>
          <button
            className="subtle small"
            onClick={() =>
              download(
                '群聊纪要-' + item.id.slice(-6) + '.md',
                minutes(r),
                'text/markdown;charset=utf-8',
              )
            }
          >
            <FileDown />
            下载记录
          </button>
          <button className="subtle small" disabled={busy || hasRunning} onClick={onContinue}>
            <RefreshCw size={14} />
            再来一轮
          </button>
        </div>
      )}
    </section>
  )
}

export function Discussion() {
  const c = useApp(),
    { w, ag, menu, setMenu } = c
  const group = w.group
  const [draft, changeDraft] = useState(() => c.meetingDrafts.current.get(w.room) ?? '')
  const setDraft = (text: string) => {
    if (text) c.meetingDrafts.current.set(w.room, text)
    else c.meetingDrafts.current.delete(w.room)
    changeDraft(text)
  }
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [concluding, setConcluding] = useState(false)
  const [first, setFirst] = useState<string | undefined>()
  const [customDepth, setCustomDepth] = useState('')
  const [liveDraft, setLiveDraft] = useState<LiveDraft | null>(null)
  const feed = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const follow = useThreadFollow(feed, 80)
  const latest = w.rounds.at(-1)
  const running = w.rounds.find((r) => isRoundStreaming(r.data))
  const activeId = running?.id
  const target = group?.id
  const host = running?.data.host
  const remote = host ? host === w.status?.pairedId : ag.remote
  const modeKey = remote
    ? ag.board.key
    : w.session || w.status?.key === 'device' || w.status?.key === 'server'

  useEffect(() => {
    if (!target || !activeId) {
      setLiveDraft(null)
      return
    }
    const ctrl = new AbortController()
    let stale = false
    let retryTimer: number | undefined

    const connect = async () => {
      try {
        await streamDiscussion(target, activeId, ctrl.signal, (ev) => {
          if (stale) return
          if (ev.type === 'snapshot') {
            const record = decodeRow(ev.record)
            if (record && record.kind === 'round' && record.scope === target) w.receive(record)
            if (ev.threadRecords?.length) w.receiveMany(ev.threadRecords)
            if (ev.draft && ev.draft.member) {
              setLiveDraft({
                roundId: activeId,
                member: ev.draft.member,
                phase: ev.draft.phase,
                text: ev.draft.text || '',
              })
            }
            setNote('')
          } else if (ev.type === 'speaker_start') {
            setLiveDraft({
              roundId: activeId,
              member: ev.member,
              phase: ev.phase,
              text: '',
            })
          } else if (ev.type === 'delta') {
            setLiveDraft((prev) =>
              prev && prev.roundId === activeId && prev.member === ev.member
                ? { ...prev, phase: ev.phase, text: prev.text + ev.text }
                : { roundId: activeId, member: ev.member, phase: ev.phase, text: ev.text },
            )
          } else if (ev.type === 'post_done' || ev.type === 'task_update') {
            const record = decodeRow(ev.record)
            if (record && record.kind === 'round' && record.scope === target) w.receive(record)
            if ('threadRecords' in ev && ev.threadRecords?.length) w.receiveMany(ev.threadRecords)
            if (ev.type === 'post_done') setLiveDraft(null)
          } else if (ev.type === 'done') {
            const record = decodeRow(ev.record)
            if (record && record.kind === 'round' && record.scope === target) w.receive(record)
            if (ev.threadRecords?.length) w.receiveMany(ev.threadRecords)
            setLiveDraft(null)
            setConcluding(false)
            void w.refresh()
          }
        })
      } catch (e) {
        if (stale || ctrl.signal.aborted) return
        setNote(errorText(e))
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
  }, [target, activeId, remote])

  useLayoutEffect(() => {
    if (!feed.current || !follow.current) return
    feed.current.scrollTop = feed.current.scrollHeight
  }, [latest?.version, activeId, busy, liveDraft?.text.length])

  const groupArtifacts = useMemo(
    () => extractGroupArtifacts(w.rounds, w.all, w.documents),
    [w.rounds, w.all, w.documents],
  )

  if (!group) return null
  const people = group.data.members.map((id) => w.activePeople.find((p) => p.id === id))
  const validPeople = people.filter((p): p is NonNullable<typeof p> => !!p)
  const line = people.map((p) => p?.profile.name ?? '未同步').join('、')
  const rawDepth = group.data.depth
  const curDepth = rawDepth === 0 ? 0 : Math.max(1, Math.min(99, rawDepth || 6))
  const maxTurns = curDepth === 0 ? 0 : Math.max(2, group.data.members.length) * curDepth + 1
  const curWorkflow: GroupWorkflow = group.data.workflow ?? 'discuss'
  const curWorkflowMeta =
    WORKFLOW_PRESETS.find((item) => item.value === curWorkflow) ?? WORKFLOW_PRESETS[0]
  const chosenSpeaker = first ? validPeople.find((p) => p.id === first) : undefined
  const speakerOpen = menu === 'group-speaker'
  const depthOpen = menu === 'group-depth'
  const wfOpen = menu === 'group-workflow'

  const updateGroupMeta = async (patch: Partial<typeof group.data>, msg: string) => {
    setMenu('')
    const ok = await w.rawCommit({
      id: group.id,
      scope: group.id,
      kind: 'group',
      expected: group.version,
      data: { ...group.data, ...patch },
    })
    if (ok) c.toast(msg)
  }

  const send = async (overrideText?: string) => {
    const isOverride = typeof overrideText === 'string'
    const text = (isOverride ? overrideText : draft).trim()
    const ref = !isOverride && c.citation?.target === target ? c.citation : null
    if (!text || busy || running) return
    if (credentialText.test(text)) {
      setNote('请勿在群聊中粘贴凭据。')
      return
    }
    if (!ref && !isOverride) {
      const intent = readRequest(text, w.activePeople, '@group')
      if (intent) {
        c.cite(intent)
        return
      }
    }
    const mention = validPeople.find((p) => text.startsWith('@' + p.profile.name))
    const id = uid('round')
    const learn = ref || isOverride ? undefined : sharedUpdate(text, w.sharedMemories, id)
    setBusy(true)
    setNote('')
    setConcluding(false)
    setMenu('')
    try {
      if (learn && !(await w.rawCommit(learn))) return
      if (learn) c.toast('已更新团队共享' + (learn.data?.category === '灵魂' ? '灵魂' : '记忆'))
      const item = await agentCommand<Stored>(
        {
          action: 'discuss',
          discussion: {
            group: group.id,
            round: id,
            topic: text,
            first: mention?.id ?? first,
            depth: curDepth,
            workflow: curWorkflow,
            cite: ref?.label,
            excerpt: ref?.excerpt,
          },
        },
        ag.remote,
      )
      if (item.kind !== 'round' || item.scope !== group.id) throw Error('未启动这一轮群聊，请再试一次。')
      follow.current = true
      w.receive(item)
      if (!isOverride && c.meetingDrafts.current.get(w.room) === draft) setDraft('')
      if (ref) c.setCitation((current) => (current === ref ? null : current))
      setFirst(undefined)
    } catch (e) {
      setNote(errorText(e))
    } finally {
      setBusy(false)
      area.current?.focus()
    }
  }

  const control = async (act: 'stop' | 'conclude') => {
    if (!activeId) return
    try {
      await agentCommand(
        { action: 'discussion-' + act, discussion: { group: group.id, round: activeId } },
        remote,
      )
      if (act === 'conclude') setConcluding(true)
    } catch (e) {
      setNote(errorText(e))
    }
  }

  const statusText = running
    ? running.data.taskStage === 'planning'
      ? '正在拆解任务分工…'
      : running.data.taskStage === 'executing'
        ? '成员正在并行执行各自任务…'
        : running.data.taskStage === 'reporting'
          ? '正在汇总全员任务进度…'
          : '成员正在接力回复…'
    : ''

  return (
    <div className={'chat-surface' + (c.artifactsOpen ? ' with-artifacts' : '')}>
      <div className="discussion">
      <div className="group-banner">
        <button type="button" onClick={() => c.company('group', group.id)} aria-label="群设置">
          <Stack avatars={people.map((p) => p?.profile.avatar ?? 'whale')} size={30} />
          <span>{line}</span>
          <Pencil size={13} />
        </button>
        <small className="group-turn-pill">
          {curDepth === 0 ? '不限轮数 · 自由连聊' : `${curDepth} 轮 · 共 ${maxTurns} 次发言`}
        </small>
      </div>
      <div ref={feed} className="messages">
        <div className="thread-width group-thread">
          {!w.rounds.length ? (
            <div className="meeting-empty">
              <Stack avatars={people.map((p) => p?.profile.avatar ?? 'whale')} size={76} />
              <span className="group-scope-tag">
                {group.data.kind === 'project'
                  ? '项目内群聊 · ' + w.projectName(group.data.projectId)
                  : '集体群聊 · 跨项目协同'}
              </span>
              <strong>{group.data.name}</strong>
              <p>
                {group.data.guide ||
                  '直接发消息即可开聊，也可以切换「聊完出分工 / 聊完自动执行」，让助理们分头执行完再回群汇报进度。'}
              </p>
              <button className="subtle small" onClick={() => c.company('group', group.id)}>
                <UsersRound size={15} />
                管理成员与协作
              </button>
            </div>
          ) : (
            w.rounds.map((item) => (
              <RoundView
                groupId={group.id}
                item={item}
                key={item.id}
                remote={remote}
                liveDraft={liveDraft}
                busy={busy}
                hasRunning={!!running}
                onContinue={() => void send(CONTINUE_PROMPT)}
                onReceive={(row) => w.receive(row)}
                onError={(msg) => setNote(msg)}
              />
            ))
          )}
        </div>
      </div>
      <div className="compose-area meeting-compose">
        {note && (
          <p className="error" role="alert">
            {note}
          </p>
        )}
        {!modeKey && !running && (
          <div className="meeting-status">
            <span>未连接模型，当前仅生成本地提纲。</span>
            <button className="text-button" onClick={() => c.settings('model')}>
              连接模型
            </button>
          </div>
        )}
        {running && (
          <div className="meeting-status live">
            <span className="meeting-live-label">
              <Spinner />
              {statusText}
            </span>
            <div className="meeting-status-actions">
              {running.data.status === 'running' && (
                <>
                  <button
                    type="button"
                    className="subtle small"
                    disabled={concluding || running.data.phase === 'summary'}
                    onClick={() => void control('conclude')}
                  >
                    {concluding ? '即将总结' : '提前总结'}
                  </button>
                  <button type="button" className="subtle small" onClick={() => void control('stop')}>
                    <Square size={12} />
                    停止
                  </button>
                </>
              )}
            </div>
          </div>
        )}
        <div className="composer">
          <CitationBar />
          <textarea
            ref={area}
            aria-label="群聊消息"
            rows={2}
            maxLength={6000}
            value={draft}
            placeholder={
              running
                ? '群聊任务进行中，可先输入下一条消息…'
                : '发消息给群里的助理们（支持 @助理名 指定先说）…'
            }
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229 &&
                window.matchMedia('(pointer: fine)').matches
              ) {
                e.preventDefault()
                void send()
              }
            }}
          />
          <div className="compose-actions">
            <div className="tools-left group-chip-row">
              <Icon label="引用上下文" onClick={() => c.cite()}>
                <BookOpen size={18} />
              </Icon>
              <div className="composer-chip-menu" data-menu="">
                <button
                  type="button"
                  className="composer-chip-btn group-chip-btn"
                  aria-label="指定先发言的助理"
                  aria-expanded={speakerOpen}
                  onClick={() => setMenu(speakerOpen ? '' : 'group-speaker')}
                >
                  {chosenSpeaker ? (
                    <Face avatar={chosenSpeaker.profile.avatar} size={16} />
                  ) : (
                    <UsersRound size={13} />
                  )}
                  <span>{chosenSpeaker ? chosenSpeaker.profile.name + '先说' : '默认顺序'}</span>
                  <ChevronDown size={12} />
                </button>
                {speakerOpen && (
                  <div className="popup composer-pop group-pop" role="menu" aria-label="选择先发言的助理">
                    <div className="composer-pop-head">
                      <span>先发言人</span>
                    </div>
                    <div className="composer-pop-scroll">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={!first}
                        className={'composer-pop-option' + (!first ? ' active' : '')}
                        onClick={() => {
                          setFirst(undefined)
                          setMenu('')
                        }}
                      >
                        <UsersRound size={16} />
                        <span className="composer-pop-opt-meta">
                          <strong>默认顺序（主持人先说）</strong>
                          <small>按成员列表顺序轮流接话</small>
                        </span>
                        {!first && <Check size={14} />}
                      </button>
                      {validPeople.map((p) => {
                        const active = first === p.id
                        return (
                          <button
                            key={p.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={'composer-pop-option' + (active ? ' active' : '')}
                            onClick={() => {
                              setFirst(p.id)
                              setMenu('')
                            }}
                          >
                            <Face avatar={p.profile.avatar} size={18} />
                            <span className="composer-pop-opt-meta">
                              <strong>{p.profile.name}先说</strong>
                              {p.profile.role && <small>{p.profile.role}</small>}
                            </span>
                            {active && <Check size={14} />}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
              <div className="composer-chip-menu" data-menu="">
                <button
                  type="button"
                  className="composer-chip-btn group-chip-btn"
                  aria-label="调整发言轮数"
                  aria-expanded={depthOpen}
                  onClick={() => setMenu(depthOpen ? '' : 'group-depth')}
                >
                  <Layers size={13} />
                  <span>
                    {curDepth === 0 ? '不限轮数' : `${curDepth} 轮 · ${maxTurns} 条`}
                  </span>
                  <ChevronDown size={12} />
                </button>
                {depthOpen && (
                  <div className="popup composer-pop group-pop" role="menu" aria-label="选择发言轮数">
                    <div className="composer-pop-head">
                      <span>发言轮数</span>
                    </div>
                    <div className="composer-pop-scroll">
                      {DEPTH_PRESETS.map((opt) => {
                        const active = curDepth === opt.value
                        const est =
                          opt.value === 0 ? 0 : Math.max(2, group.data.members.length) * opt.value + 1
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={'composer-pop-option' + (active ? ' active' : '')}
                            onClick={() => {
                              if (opt.value === curDepth) {
                                setMenu('')
                                return
                              }
                              void updateGroupMeta(
                                { depth: opt.value },
                                opt.value === 0
                                  ? '已切换为不限轮数（自由连聊）'
                                  : `已调整为 ${opt.value} 轮（共 ${est} 次发言）`,
                              )
                            }}
                          >
                            <span className="composer-pop-opt-meta">
                              <strong>{opt.title}</strong>
                              <small>
                                {opt.value === 0 ? opt.desc : `${opt.desc}（共 ${est} 条）`}
                              </small>
                            </span>
                            {active && <Check size={14} />}
                          </button>
                        )
                      })}
                    </div>
                    <form
                      className="group-depth-custom"
                      onSubmit={(e) => {
                        e.preventDefault()
                        const n = Math.floor(Number(customDepth))
                        if (!Number.isFinite(n) || n < 1 || n > 99) return
                        const est = Math.max(2, group.data.members.length) * n + 1
                        setCustomDepth('')
                        void updateGroupMeta(
                          { depth: n },
                          `已调整为 ${n} 轮（共 ${est} 次发言）`,
                        )
                      }}
                    >
                      <input
                        type="number"
                        min={1}
                        max={99}
                        inputMode="numeric"
                        aria-label="自定义发言轮数"
                        placeholder="自定义 1-99 轮"
                        value={customDepth}
                        onChange={(e) => setCustomDepth(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="subtle small"
                        disabled={
                          !customDepth.trim() ||
                          Number(customDepth) < 1 ||
                          Number(customDepth) > 99
                        }
                      >
                        应用
                      </button>
                    </form>
                  </div>
                )}
              </div>
              <div className="composer-chip-menu" data-menu="">
                <button
                  type="button"
                  className="composer-chip-btn group-chip-btn"
                  aria-label="切换协作模式"
                  aria-expanded={wfOpen}
                  onClick={() => setMenu(wfOpen ? '' : 'group-workflow')}
                >
                  <ListChecks size={13} />
                  <span>{curWorkflowMeta.short}</span>
                  <ChevronDown size={12} />
                </button>
                {wfOpen && (
                  <div className="popup composer-pop group-pop" role="menu" aria-label="选择协作模式">
                    <div className="composer-pop-head">
                      <span>聊完后协作方式</span>
                    </div>
                    <div className="composer-pop-scroll">
                      {WORKFLOW_PRESETS.map((opt) => {
                        const active = curWorkflow === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={'composer-pop-option' + (active ? ' active' : '')}
                            onClick={() => {
                              if (opt.value === curWorkflow) {
                                setMenu('')
                                return
                              }
                              void updateGroupMeta({ workflow: opt.value }, `协作模式已切为「${opt.title}」`)
                            }}
                          >
                            <span className="composer-pop-opt-meta">
                              <strong>{opt.title}</strong>
                              <small>{opt.desc}</small>
                            </span>
                            {active && <Check size={14} />}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="tools-right">
              <Icon
                label="发送消息"
                disabled={busy || !!running || !draft.trim()}
                className="send"
                onClick={() => void send()}
              >
                {busy ? <Spinner /> : <ArrowUp size={20} />}
              </Icon>
            </div>
          </div>
        </div>
      </div>
      </div>
      {c.artifactsOpen && <ArtifactsPanel artifacts={groupArtifacts} />}
    </div>
  )
}
