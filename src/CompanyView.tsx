import { useState, type FormEvent } from 'react'
import {
  Archive,
  ArrowLeft,
  BookOpen,
  Brain,
  Check,
  ChevronRight,
  Clipboard,
  FolderClosed,
  History,
  Link2,
  LockKeyhole,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  UserRoundPlus,
  UsersRound,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import { Face, Stack, faces } from './Faces'
import { Dialog, Empty, Field, Icon, Switch } from './ui'
import {
  uid,
  clip,
  rows,
  newRecord,
  defaultCommon,
  defaultSoul,
  memoryTypes,
  type Memory,
  type Group,
  type Citation,
  type Modal,
} from './types'
import { profileKey, createProfile, personaSoul, projectMember, scopeOf, sourceMaterials, shared } from './company'
import { credentialText } from './mcp'
import { readableTime } from './time'
import './company.css'

type Pane = Extract<Modal, { type: 'company' }>
type Cite = Extract<Modal, { type: 'cite' }>
type Adopt = Extract<Modal, { type: 'adopt' }>
const titles = {
  assistant: '个人助理',
  group: '讨论群',
  project: '项目',
  list: '我的团队',
  shared: '共享记忆与灵魂',
  common: '团队设置',
  archive: '已归档',
}
const templates = [
  ['研究助理', '专注资料检索、证据核对与数据分析。'],
  ['项目助理', '拆分目标，跟进日程、风险与交付。'],
  ['创意助理', '负责文案、创意策划和表达。'],
  ['生活助理', '负责出行、饮食、健康习惯和生活安排。'],
] as const
function CompanyList({ archive = false, compact = false }: { archive?: boolean; compact?: boolean }) {
  const c = useApp(),
    { w } = c
  const people = w.people.filter((p) => !!p.profile.archived === archive)
  const rooms = w.groups.filter((p) => !!p.data.archived === archive)
  const projRooms = rooms.filter((r) => r.data.kind === 'project')
  const collectiveRooms = rooms.filter((r) => r.data.kind !== 'project')
  const archivedTotal =
    w.archivedThreads.length + w.archivedPeople.length + w.archivedGroups.length
  const current = c.route === 'group' ? w.group?.id : w.scope
  const space = () => c.show('space')
  const renderRoom = (r: (typeof rooms)[number]) => {
    const members = r.data.members.map((id) => w.people.find((p) => p.id === id))
    return (
      <div className={'person-line' + (current === r.id ? ' here' : '')} key={r.id}>
        <button
          className="person-choice"
          aria-label={'打开' + r.data.name}
          onClick={() => (archive ? c.company('group', r.id) : c.switchDesk(r.id, true))}
        >
          <Stack avatars={members.map((p) => p?.profile.avatar ?? 'whale')} />
          <span>
            <strong>{r.data.name}</strong>
            <small>
              {r.data.kind === 'project' ? w.projectName(r.data.projectId) + ' · ' : '跨项目 · '}
              {members.map((p) => p?.profile.name || '已删除助理').join('、')}
            </small>
          </span>
          {current === r.id && <Check size={16} />}
        </button>
        {!archive && (
          <Icon label={'归档' + r.data.name} onClick={() => c.archiveGroup(r.id)}>
            <Archive />
          </Icon>
        )}
        <Icon label={'管理' + r.data.name} onClick={() => c.company('group', r.id)}>
          <Pencil />
        </Icon>
      </div>
    )
  }
  const archivePage = (
    <>
      <div className="company-section-title">
        已归档会话 <span>{w.archivedThreads.length}</span>
      </div>
      <div className="company-items">
        {w.archivedThreads.map((th) => {
          const ownerScope = scopeOf(th)
          const owner = w.people.find((p) => p.id === ownerScope)
          const turnCount = projectMember(w.all, ownerScope).turns.filter(
            (tr) => (tr.data.threadId ?? '') === th.id,
          ).length
          return (
            <div className="person-line archive-item-line" key={th.id}>
              <div className="person-choice static">
                {owner ? <Face avatar={owner.profile.avatar} size={32} /> : <MessageSquare size={22} />}
                <span>
                  <strong>{th.data.title}</strong>
                  <small>
                    {owner?.profile.name || '未知助理'}
                    {owner?.profile.archived ? '（助理已归档）' : ''} · {turnCount} 轮 ·{' '}
                    {readableTime(new Date(th.data.updated))}
                  </small>
                </span>
              </div>
              <div className="archive-row-actions">
                <button
                  type="button"
                  className="archive-op-btn"
                  aria-label={'恢复会话 ' + th.data.title}
                  onClick={() => void c.restoreThread(th.id, ownerScope, true)}
                >
                  <RotateCcw size={13} />
                  恢复
                </button>
                <button
                  type="button"
                  className="archive-op-btn danger"
                  aria-label={'彻底删除会话 ' + th.data.title}
                  onClick={() => c.deleteArchivedThread(th.id, ownerScope, { returnToArchive: true })}
                >
                  <Trash2 size={13} />
                  删除
                </button>
              </div>
            </div>
          )
        })}
        {!w.archivedThreads.length && <p className="subtext">没有已归档的会话。</p>}
      </div>

      <div className="company-section-title">
        已归档助理 <span>{w.archivedPeople.length}</span>
      </div>
      <div className="company-items">
        {w.archivedPeople.map(({ id, profile: p }) => {
          const data = projectMember(w.all, id)
          return (
            <div className="person-line archive-item-line" key={id}>
              <button
                type="button"
                className="person-choice"
                aria-label={'查看' + p.name}
                onClick={() => c.company('assistant', id)}
              >
                <Face avatar={p.avatar} size={38} />
                <span>
                  <strong>{p.name}</strong>
                  <small>
                    {w.projectName(p.projectId)} · {p.role || '个人助理'} · {data.threads.length} 会话 /{' '}
                    {data.memories.length} 记忆
                  </small>
                </span>
              </button>
              <div className="archive-row-actions">
                <button
                  type="button"
                  className="archive-op-btn"
                  aria-label={'恢复助理 ' + p.name}
                  onClick={() => void c.restoreAssistant(id, false)}
                >
                  <RotateCcw size={13} />
                  恢复
                </button>
                <button
                  type="button"
                  className="archive-op-btn danger"
                  aria-label={'彻底删除助理 ' + p.name}
                  onClick={() => c.deleteArchivedAssistant(id, { returnToArchive: true })}
                >
                  <Trash2 size={13} />
                  删除
                </button>
              </div>
            </div>
          )
        })}
        {!w.archivedPeople.length && <p className="subtext">没有已归档的助理。</p>}
      </div>

      <div className="company-section-title">
        已归档群聊 <span>{rooms.length}</span>
      </div>
      <div className="company-items">
        {rooms.map((r) => {
          const members = r.data.members.map((id) => w.people.find((p) => p.id === id))
          const roundCount = rows(w.all, 'round').filter((rd) => rd.scope === r.id).length
          return (
            <div className="person-line archive-item-line" key={r.id}>
              <button
                type="button"
                className="person-choice"
                aria-label={'查看群聊 ' + r.data.name}
                onClick={() => c.company('group', r.id)}
              >
                <Stack avatars={members.map((p) => p?.profile.avatar ?? 'whale')} />
                <span>
                  <strong>{r.data.name}</strong>
                  <small>
                    {r.data.kind === 'project' ? w.projectName(r.data.projectId) + ' · ' : '跨项目 · '}
                    {members.map((p) => p?.profile.name || '已删除助理').join('、')} · {roundCount} 轮
                  </small>
                </span>
              </button>
              <div className="archive-row-actions">
                <button
                  type="button"
                  className="archive-op-btn"
                  aria-label={'恢复群聊 ' + r.data.name}
                  onClick={() => void c.restoreGroup(r.id, false)}
                >
                  <RotateCcw size={13} />
                  恢复
                </button>
                <button
                  type="button"
                  className="archive-op-btn danger"
                  aria-label={'彻底删除群聊 ' + r.data.name}
                  onClick={() => c.deleteArchivedGroup(r.id, { returnToArchive: true })}
                >
                  <Trash2 size={13} />
                  删除
                </button>
              </div>
            </div>
          )
        })}
        {!rooms.length && <p className="subtext">没有已归档的群聊。</p>}
      </div>
    </>
  )
  const page = archive ? archivePage : (
    <>
      {!archive && (
        <div className="company-links three-col">
          <button onClick={() => c.company('project')}>
            <FolderClosed size={17} />
            新建项目
          </button>
          <button onClick={() => c.company('assistant')}>
            <UserRoundPlus size={17} />
            添加助理
          </button>
          <button onClick={() => c.company('group')}>
            <MessagesSquare size={17} />
            创建讨论群
          </button>
        </div>
      )}
      {!archive && w.activeProjects.length > 0 && (
        <>
          <div className="company-section-title">
            项目空间 <span>{w.activeProjects.length + 1}</span>
          </div>
          <div className="company-items">
            <div className="person-line">
              <div className="person-choice static">
                <span>
                  <strong>默认项目</strong>
                  <small>
                    {people.filter((p) => !(p.profile.projectId ?? '')).length} 位助理
                  </small>
                </span>
              </div>
            </div>
            {w.activeProjects.map((proj) => (
              <div className="person-line" key={proj.id}>
                <button
                  className="person-choice"
                  onClick={() => c.company('project', proj.id)}
                >
                  <span>
                    <strong>{proj.data.name}</strong>
                    <small>
                      {people.filter((p) => p.profile.projectId === proj.id).length} 位助理
                      {proj.data.description ? ' · ' + proj.data.description : ''}
                    </small>
                  </span>
                </button>
                <Icon label={'编辑' + proj.data.name} onClick={() => c.company('project', proj.id)}>
                  <Pencil />
                </Icon>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="company-section-title">
        项目助理 <span>{people.length}</span>
      </div>
      <div className="company-items">
        {people.map(({ id, profile: p }) => (
          <div className={'person-line' + (current === id ? ' here' : '')} key={id}>
            <button
              className="person-choice"
              aria-label={(archive ? '查看' : '切换到') + p.name}
              onClick={() => (archive ? c.company('assistant', id) : c.switchDesk(id))}
            >
              <Face avatar={p.avatar} size={42} />
              <span>
                <strong>{p.name}</strong>
                <small>
                  {w.projectName(p.projectId)} · {p.role || '个人助理'}
                </small>
              </span>
              {current === id && <Check size={16} />}
            </button>
            {id !== '' && (
              <Icon label={'归档' + p.name} onClick={() => c.archiveAssistant(id)}>
                <Archive />
              </Icon>
            )}
            <Icon label={'编辑' + p.name} onClick={() => c.company('assistant', id)}>
              <Pencil />
            </Icon>
          </div>
        ))}
        {archive && !people.length && <p className="subtext">没有归档的助理。</p>}
      </div>
      <div className="company-section-title">
        项目内群聊 <span>{projRooms.length}</span>
      </div>
      <div className="company-items">
        {projRooms.map(renderRoom)}
        {!projRooms.length && (
          <button className="company-new" onClick={() => c.company('group', undefined, undefined, 'project')}>
            <UsersRound size={17} />
            发起项目内群聊
            <ChevronRight size={15} />
          </button>
        )}
      </div>
      <div className="company-section-title">
        集体群聊（跨项目） <span>{collectiveRooms.length}</span>
      </div>
      <div className="company-items">
        {collectiveRooms.map(renderRoom)}
        {!collectiveRooms.length && !archive && (
          <button className="company-new" onClick={() => c.company('group', undefined, undefined, 'collective')}>
            <UsersRound size={17} />
            邀请跨项目助理共同讨论
            <ChevronRight size={15} />
          </button>
        )}
      </div>
      {!archive && (
        <>
          <div className="company-section-title">共同使用</div>
          <div className="company-items">
            <button className="company-new" onClick={space}>
              <FolderClosed size={17} />
              工作空间
              <ChevronRight size={15} />
            </button>
            <button className="company-new" onClick={() => c.company('shared')}>
              <Brain size={17} />
              共享记忆与灵魂
              <ChevronRight size={15} />
            </button>
            <button className="company-new" onClick={() => c.company('common')}>
              <UsersRound size={17} />
              团队设置
              <ChevronRight size={15} />
            </button>
          </div>
          {archivedTotal > 0 && (
            <button className="bare small" onClick={() => c.company('archive')}>
              <Archive />
              已归档 ({archivedTotal})
            </button>
          )}
        </>
      )}
    </>
  )
  if (compact)
    return (
      <div className="pref-body">
        <div className="pref-section">
          <h3>{w.common.name}</h3>
          {page}
        </div>
      </div>
    )
  return <div className="company-list">{page}</div>
}
export function CompanySettings() {
  return <CompanyList compact />
}

function PersonEditor({ edit, defaultProjectId = '' }: { edit?: string; defaultProjectId?: string }) {
  const c = useApp(),
    { w } = c
  const old = w.people.find((p) => p.id === edit)
  const p = old?.profile
  const [name, setName] = useState(p?.name ?? '')
  const [role, setRole] = useState(p?.role ?? '')
  const [projectId, setProjectId] = useState(p?.projectId ?? defaultProjectId)
  const [avatar, setAvatar] = useState<string>(
    p?.avatar ?? faces.find((f) => !w.activePeople.some((v) => v.profile.avatar === f[0]))?.[0] ?? 'fox',
  )
  const [custom, setCustom] = useState(p?.soul ?? '')
  const [mountVoicePlugin, setMountVoicePlugin] = useState(p?.plugins?.['desktop-voice'] !== false)
  const [mountCodegraphPlugin, setMountCodegraphPlugin] = useState(p?.plugins?.codegraph !== false)
  const [mountHumanizerPlugin, setMountHumanizerPlugin] = useState(p?.plugins?.humanizer !== false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const clean = name.trim()
  const task = role.trim() || '个人助理'
  const save = async (e?: FormEvent, archive = p?.archived ?? false) => {
    e?.preventDefault()
    if (!clean || /[\n\r\t@＠]/.test(clean) || credentialText.test(clean + task + custom)) {
      setError('请检查助理名称和分工，勿填入凭据。')
      return
    }
    if (
      w.people.some(
        (v) => v.id !== edit && v.profile.name.toLocaleLowerCase() === clean.toLocaleLowerCase(),
      )
    ) {
      setError('这位助理已经存在，请换一个名字。')
      return
    }
    if (busy) return
    setBusy(true)
    const id = old?.id ?? uid('a')
    const automatic =
      p &&
      custom === p.soul &&
      (custom === personaSoul(p.name, p.role) || custom === defaultSoul) &&
      (clean !== p.name || task !== p.role)
    const profile = {
      ...(p ?? createProfile(clean, task, avatar)),
      name: clean,
      role: task,
      avatar,
      projectId,
      soul: automatic ? personaSoul(clean, task) : custom.trim() || personaSoul(clean, task),
      plugins: {
        ...(p?.plugins ?? {}),
        'desktop-voice': mountVoicePlugin,
        codegraph: mountCodegraphPlugin,
        humanizer: mountHumanizerPlugin,
      },
      archived: archive,
    }
    try {
      if (
        !(await w.rawCommit({
          id: profileKey(id),
          kind: 'profile',
          scope: id,
          expected: old?.version ?? '',
          data: profile,
        }))
      )
        return
      if (archive && id === w.scope) c.switchDesk('')
      else if (archive) c.company()
      else if (!old || p?.archived) c.switchDesk(id)
      else c.company()
      c.toast(
        archive
          ? '已归档，私有记录会保留'
          : p?.archived
            ? '已恢复助理'
            : old
              ? '已更新助理'
              : clean + ' 已加入' + w.common.name,
      )
    } finally {
      setBusy(false)
    }
  }
  const archive = () => {
    if (!old || !edit) return
    if (p?.archived) {
      void save(undefined, false)
      return
    }
    const room = w.openGroups.find((r) => r.data.members.includes(edit))
    if (room) {
      setError('请先在「' + room.data.name + '」中移除这位助理，或归档该群。')
      return
    }
    c.setModal({
      type: 'confirm',
      title: '归档' + p?.name,
      body: '已保存的记忆、成果和私聊仍会保留，定时任务将暂停。进行中的工作可在任务中心先停止。',
      ok: '归档',
      run: () => void save(undefined, true),
    })
  }
  return (
    <form className="person-editor" onSubmit={(e) => void save(e)}>
      <div className="identity-form">
        <Face avatar={avatar} size={72} />
        <Field name="助理名字">
          <input
            data-autofocus
            aria-label="助理名字"
            value={name}
            maxLength={20}
            onChange={(e) => setName(e.target.value)}
            required
            autoComplete="off"
            placeholder="例如，知夏"
          />
        </Field>
      </div>
      <div className="avatar-options">
        {faces.map(([id, title]) => (
          <button
            key={id}
            type="button"
            aria-label={title}
            aria-pressed={avatar === id}
            onClick={() => setAvatar(id)}
          >
            <Face avatar={id} size={38} />
          </button>
        ))}
      </div>
      <Field name="所属项目" note="每个项目可配置一位或多位专属助理，支持多个隔离对话。">
        <select
          aria-label="所属项目"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
        >
          <option value="">默认项目</option>
          {w.activeProjects.map((proj) => (
            <option key={proj.id} value={proj.id}>
              {proj.data.name}
            </option>
          ))}
        </select>
      </Field>
      <Field name="分工" note="讨论时其他成员可以看到这段分工。">
        <textarea
          aria-label="助理分工"
          value={role}
          onChange={(e) => setRole(e.target.value)}
          rows={2}
          maxLength={160}
          placeholder="擅长什么，希望它负责哪些事？"
        />
      </Field>
      <div className="role-chips">
        {templates.map(([title, text]) => (
          <button type="button" key={title} onClick={() => setRole(title + ' · ' + text)}>
            {title}
          </button>
        ))}
      </div>
      <details className="company-details">
        <summary>个人灵魂</summary>
        <textarea
          rows={4}
          maxLength={3000}
          aria-label="个人灵魂"
          placeholder={personaSoul(clean || '新助理', task)}
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
        />
        <p>用于这位助理的私聊。群讨论只使用公开分工和共享信息。</p>
      </details>
      <div className="spread" style={{ gap: 12, padding: '8px 2px' }}>
        <div>
          <strong style={{ fontSize: 13.5 }}>挂载「电脑操作与实时语音」插件</strong>
          <small style={{ display: 'block', color: 'var(--muted)' }}>
            关闭后，该助理在对话中不会主动调用电脑操控或唤起实时语音栏。
          </small>
        </div>
        <Switch
          label="挂载电脑操作与实时语音插件"
          value={mountVoicePlugin}
          set={setMountVoicePlugin}
        />
      </div>
      <div className="spread" style={{ gap: 12, padding: '8px 2px' }}>
        <div>
          <strong style={{ fontSize: 13.5 }}>挂载「代码图谱 (CodeGraph)」插件</strong>
          <small style={{ display: 'block', color: 'var(--muted)' }}>
            启用 AST 符号检索、调用链追踪与影响分析工具。
          </small>
        </div>
        <Switch
          label="挂载代码图谱插件"
          value={mountCodegraphPlugin}
          set={setMountCodegraphPlugin}
        />
      </div>
      <div className="spread" style={{ gap: 12, padding: '8px 2px' }}>
        <div>
          <strong style={{ fontSize: 13.5 }}>挂载「说人话 (Humanizer)」插件</strong>
          <small style={{ display: 'block', color: 'var(--muted)' }}>
            自动减少 AI 套话并启用文本去 AI 味审计工具。
          </small>
        </div>
        <Switch
          label="挂载说人话插件"
          value={mountHumanizerPlugin}
          set={setMountHumanizerPlugin}
        />
      </div>
      <p className="company-hint">
        <LockKeyhole size={15} />
        独立的私聊、记忆、灵魂与工作空间。模型密钥和已接入的服务由执行设备管理。
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="person-actions">
        {edit && (
          <div className="person-actions-left">
            <button type="button" className="bare small" onClick={archive}>
              {p?.archived ? (
                <>
                  <RotateCcw />
                  恢复
                </>
              ) : (
                <>
                  <Archive />
                  归档
                </>
              )}
            </button>
            {p?.archived && (
              <button
                type="button"
                className="bare small danger-inline"
                onClick={() => c.deleteArchivedAssistant(edit, { returnToArchive: true })}
              >
                <Trash2 />
                彻底删除
              </button>
            )}
          </div>
        )}
        <button type="submit" className="primary" disabled={busy || !clean}>
          {old ? '保存修改' : '创建助理'}
        </button>
      </div>
    </form>
  )
}
function ProjectEditor({ edit }: { edit?: string }) {
  const c = useApp(),
    { w } = c
  const old = w.projects.find((p) => p.id === edit)
  const [name, setName] = useState(old?.data.name ?? '')
  const [description, setDescription] = useState(old?.data.description ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async (e?: FormEvent, archived = false) => {
    e?.preventDefault()
    if (busy) return
    const clean = name.trim()
    if (!clean) {
      setError('请填写项目名称。')
      return
    }
    if (credentialText.test(clean + description)) {
      setError('请勿填入凭据。')
      return
    }
    if (w.projects.some((p) => p.id !== edit && !p.data.archived && p.data.name === clean)) {
      setError('项目名称已存在。')
      return
    }
    setBusy(true)
    const id = old?.id ?? uid('project')
    try {
      if (
        await w.rawCommit({
          id,
          scope: shared,
          kind: 'project',
          expected: old?.version ?? '',
          data: {
            name: clean,
            description: description.trim(),
            archived,
            created: old?.data.created ?? Date.now(),
          },
        })
      ) {
        if (!archived) w.setProjectFilter(id)
        else if (w.projectFilter === id) w.setProjectFilter('all')
        c.company()
        c.toast(archived ? '项目已归档' : old ? '已更新项目' : '已创建项目「' + clean + '」')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="person-editor" onSubmit={(e) => void save(e)}>
      <Field name="项目名称">
        <input
          data-autofocus
          required
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如，毕业论文 / 量化研究"
        />
      </Field>
      <Field name="项目简介（选填）">
        <textarea
          rows={3}
          maxLength={500}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="简述该项目目标，会作为项目内助理与群聊的上下文提示。"
        />
      </Field>
      {error && <p className="error">{error}</p>}
      <div className="person-actions">
        {old && !old.data.archived && (
          <button type="button" className="bare small" onClick={() => void save(undefined, true)}>
            <Archive />
            归档
          </button>
        )}
        <button className="primary" type="submit" disabled={busy || !name.trim()}>
          {old ? '保存项目' : '创建项目'}
        </button>
      </div>
    </form>
  )
}

function RoomEditor({ edit, defaultKind }: { edit?: string; defaultKind?: 'project' | 'collective' }) {
  const c = useApp(),
    { w } = c
  const old = w.groups.find((g) => g.id === edit)
  const [name, setName] = useState(old?.data.name ?? '')
  const [guide, setGuide] = useState(old?.data.guide ?? '')
  const [depth, setDepth] = useState(old?.data.depth ?? 6)
  const [workflow, setWorkflow] = useState<'discuss' | 'plan_tasks' | 'auto_execute'>(
    old?.data.workflow ?? 'discuss',
  )
  const [groupKind, setGroupKind] = useState<'project' | 'collective'>(
    old?.data.kind ?? defaultKind ?? 'collective',
  )
  const [projectId, setProjectId] = useState(old?.data.projectId ?? w.profile.projectId ?? '')
  const candidatePeople =
    groupKind === 'project'
      ? w.activePeople.filter((m) => (m.profile.projectId ?? '') === projectId)
      : w.activePeople
  const [ids, setIds] = useState(() =>
    old
      ? old.data.members.filter((id) => w.activePeople.some((m) => m.id === id))
      : [
          w.scope,
          ...w.activePeople
            .map((m) => m.id)
            .filter((id) => id !== w.scope)
            .slice(0, 1),
        ],
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const validIds =
    groupKind === 'project'
      ? ids.filter((id) => candidatePeople.some((p) => p.id === id))
      : ids
  const save = async (e?: FormEvent, archived = false) => {
    e?.preventDefault()
    if (busy) return
    if (!name.trim() || (!archived && (validIds.length < 2 || validIds.length > 8))) {
      setError(
        groupKind === 'project'
          ? '项目内群聊需要从该项目下至少选择 2 位助理（或切换为集体群聊）。'
          : '给群起个名字，再选择 2 至 8 位助理。',
      )
      return
    }
    if (credentialText.test(name + guide)) {
      setError('请勿填入凭据。')
      return
    }
    if (!archived && w.openGroups.some((g) => g.id !== edit && g.data.name === name.trim())) {
      setError('请使用不同的群名。')
      return
    }
    const id = old?.id ?? uid('group')
    const data: Group = {
      name: name.trim(),
      members: archived && old ? old.data.members : validIds,
      guide: guide.trim(),
      depth,
      workflow,
      archived,
      kind: groupKind,
      projectId: groupKind === 'project' ? projectId : undefined,
    }
    setBusy(true)
    try {
      if (!(await w.rawCommit({ id, scope: id, kind: 'group', data, expected: old?.version ?? '' })))
        return
      if (archived) {
        w.chooseGroup('')
        c.talk()
      } else c.switchDesk(id, true)
      c.toast(archived ? '讨论群已归档' : old ? '已更新讨论群' : '已创建讨论群')
    } finally {
      setBusy(false)
    }
  }
  if (!old && w.activePeople.length < 2)
    return (
      <Empty icon={UserRoundPlus} title="还需要一位助理" desc="两位以上的助理就能开始讨论。">
        <button className="primary" onClick={() => c.company('assistant')}>
          添加助理
        </button>
      </Empty>
    )
  return (
    <form className="person-editor" onSubmit={(e) => void save(e)}>
      <Field name="群名">
        <input
          data-autofocus
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={30}
          placeholder="例如，产品小组 / 集体例会"
        />
      </Field>
      <div className="spread">
        <strong>群聊类型</strong>
        <div className="depth-picker">
          <button
            type="button"
            aria-pressed={groupKind === 'project'}
            onClick={() => setGroupKind('project')}
          >
            项目内群聊
          </button>
          <button
            type="button"
            aria-pressed={groupKind === 'collective'}
            onClick={() => setGroupKind('collective')}
          >
            集体群聊（跨项目）
          </button>
        </div>
      </div>
      {groupKind === 'project' && (
        <Field name="所属项目">
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">默认项目</option>
            {w.activeProjects.map((proj) => (
              <option key={proj.id} value={proj.id}>
                {proj.data.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <div className="spread">
        <strong>选择助理</strong>
        <span className="meta">{ids.filter((id) => candidatePeople.some((p) => p.id === id)).length} / 8</span>
      </div>
      <div className="member-checks">
        {candidatePeople.map(({ id, profile: p }) => {
          const checked = ids.includes(id)
          return (
            <button
              key={id}
              type="button"
              disabled={!checked && ids.length >= 8}
              className={'person-choice' + (checked ? ' on' : '')}
              aria-pressed={checked}
              onClick={() => setIds(checked ? ids.filter((v) => v !== id) : [...ids, id])}
            >
              <Face avatar={p.avatar} />
              <span>
                <strong>{p.name}</strong>
                <small>
                  {ids[0] === id ? '主持 · ' : ''}
                  {groupKind === 'collective' ? w.projectName(p.projectId) + ' · ' : ''}
                  {p.role}
                </small>
              </span>
              {checked && <Check size={16} />}
            </button>
          )
        })}
        {groupKind === 'project' && candidatePeople.length < 2 && (
          <p className="subtext">该项目下不足 2 位助理，请先添加助理或切换为「集体群聊」。</p>
        )}
      </div>
      <Field name="群聊定位（选填）">
        <textarea
          rows={2}
          value={guide}
          maxLength={800}
          placeholder="这个群平时主要一起聊什么、各自侧重什么？"
          onChange={(e) => setGuide(e.target.value)}
        />
      </Field>
      <div className="spread">
        <strong>发言轮数</strong>
        <div className="depth-picker">
          {[
            [3, '3 轮'],
            [6, '6 轮'],
            [10, '10 轮'],
            [15, '15 轮'],
            [20, '20 轮'],
            [0, '不限轮数'],
          ].map(([val, label]) => (
            <button
              type="button"
              key={val}
              aria-pressed={depth === val}
              onClick={() => setDepth(Number(val))}
            >
              {label}
            </button>
          ))}
          <input
            type="number"
            min={1}
            max={99}
            aria-label="自定义轮数"
            className="depth-custom-input"
            placeholder="自填"
            value={depth > 0 ? depth : ''}
            onChange={(e) => {
              const raw = e.target.value
              if (!raw) return
              const n = Math.max(1, Math.min(99, Math.floor(Number(raw) || 1)))
              setDepth(n)
            }}
          />
        </div>
      </div>
      <div className="spread">
        <strong>协作模式</strong>
        <div className="depth-picker">
          {(
            [
              ['discuss', '仅讨论'],
              ['plan_tasks', '聊完出分工'],
              ['auto_execute', '聊完自动执行'],
            ] as const
          ).map(([val, label]) => (
            <button
              type="button"
              key={val}
              aria-pressed={workflow === val}
              onClick={() => setWorkflow(val)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="subtext">
        {depth === 0
          ? '不限固定轮数，持续围绕主题深入并在达成实质共识后自动收口（也可随时点击「提前总结」或「停止」）。'
          : `每位助理依次发言 ${depth} 次 + 主持人总结，共 ${Math.max(2, ids.length) * depth + 1} 次发言。`}
        {workflow === 'auto_execute'
          ? '讨论结束后将自动拆解任务、并行执行并回到群里逐个汇报。'
          : workflow === 'plan_tasks'
            ? '讨论结束后将自动生成可编辑分工看板，确认后并行执行并回群汇报。'
            : '群成员会持续记住群聊上下文，聊完也可随时点「拆解并分工」让成员各自去执行。'}
      </p>
      {error && <p className="error">{error}</p>}
      <div className="person-actions">
        {old && (
          <div className="person-actions-left">
            {!old.data.archived ? (
              <button
                type="button"
                className="bare small"
                onClick={() => c.archiveGroup(old.id)}
              >
                <Archive />
                归档
              </button>
            ) : (
              <button
                type="button"
                className="bare small danger-inline"
                onClick={() => c.deleteArchivedGroup(old.id, { returnToArchive: true })}
              >
                <Trash2 />
                彻底删除
              </button>
            )}
          </div>
        )}
        <button className="primary" disabled={busy || !name.trim() || validIds.length < 2} type="submit">
          {old ? (old.data.archived ? '恢复讨论群' : '保存群设置') : '创建讨论群'}
        </button>
      </div>
    </form>
  )
}

function CommonEditor({ settings }: { settings: boolean }) {
  const c = useApp(),
    { w } = c
  const [name, setName] = useState(w.common.name)
  const [soul, setSoul] = useState(w.common.soul)
  const [enabled, setEnabled] = useState(w.common.enabled)
  const [query, setQuery] = useState('')
  const list = w.sharedMemories.filter((m) => m.data.text.toLowerCase().includes(query.toLowerCase()))
  const save = async () => {
    if (credentialText.test(soul + name)) {
      c.toast('请勿在这里填写密码或凭据。')
      return
    }
    if (
      await w.rawCommit({
        id: 'common',
        kind: 'common',
        scope: shared,
        data: { name: name.trim(), soul: soul.trim(), enabled },
        expected: w.commonVersion,
      })
    ) {
      c.toast('已更新' + (settings ? '团队设置' : '共享灵魂'))
      if (settings) c.company()
    }
  }
  if (settings)
    return (
      <div className="person-editor">
        <Field name="团队名称">
          <input data-autofocus value={name} maxLength={30} onChange={(e) => setName(e.target.value)} />
        </Field>
        <p className="subtext">
          你拥有 {w.activePeople.length} 位助理，{w.openGroups.length}{' '}
          个讨论群。每位助理始终只有一条私聊。归档后可以恢复原有记录。
        </p>
        <button className="company-new" onClick={() => c.company('archive')}>
          <Archive size={16} />
          管理归档
          <ChevronRight />
        </button>
        <button className="company-new" onClick={() => c.settings('data')}>
          <Clipboard size={16} />
          导出团队数据
          <ChevronRight />
        </button>
        <div className="person-actions">
          <button
            className="primary"
            onClick={() => void save()}
            disabled={!name.trim() || name.trim() === w.common.name}
          >
            保存名称
          </button>
        </div>
      </div>
    )
  return (
    <div className="person-editor">
      <div className="spread">
        <strong>共享灵魂</strong>
        <Switch label="使用共享灵魂" value={enabled} set={setEnabled} />
      </div>
      <textarea
        rows={4}
        maxLength={3000}
        aria-label="共享灵魂"
        value={soul}
        onChange={(e) => setSoul(e.target.value)}
        placeholder="所有助理都遵循的交流方式和工作习惯"
      />
      <div className="spread">
        <button className="text-button" onClick={() => setSoul(defaultCommon.soul)}>
          还原默认内容
        </button>
        <button
          className="primary small"
          disabled={soul.trim() === w.common.soul && enabled === w.common.enabled}
          onClick={() => void save()}
        >
          保存共享灵魂
        </button>
      </div>
      <div className="spread">
        <strong>共享记忆与交流偏好</strong>
        <button
          className="soft-blue small"
          onClick={() => c.setModal({ type: 'adopt', scope: shared, text: '' })}
        >
          <Plus />
          新建
        </button>
      </div>
      <p className="subtext">
        你可以在私聊或群里说「大家都记住，我周五不安排会」或「你们以后回答先给结论」。助理自动学习的其他内容留在各自私聊。
      </p>
      {w.sharedMemories.length >= 5 && (
        <input
          type="search"
          aria-label="筛选共享记忆"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="筛选共享记忆"
        />
      )}
      <div className="company-items">
        {list.map((m) => (
          <div key={m.id} className="shared-fact">
            <div className="spread">
              <small className="meta">
                {m.data.category === '灵魂' ? '共享交流偏好' : m.data.category} ·{' '}
                {readableTime(new Date(m.at))}
              </small>
              <Switch
                value={m.data.active}
                label={'启用 ' + m.data.text}
                set={(active) =>
                  void w.rawCommit({ ...m, expected: m.version, data: { ...m.data, active } })
                }
              />
            </div>
            <p>{m.data.text}</p>
            <div className="row-buttons tight">
              <button
                className="bare small"
                onClick={() =>
                  c.setModal({
                    type: 'adopt',
                    scope: shared,
                    text: m.data.text,
                    category: m.data.category,
                    id: m.id,
                  })
                }
              >
                <Pencil />
                编辑
              </button>
              {m.data.learned?.previous && (
                <button
                  className="bare small"
                  onClick={() =>
                    void w.rawCommit({
                      ...m,
                      expected: m.version,
                      data: {
                        ...m.data,
                        text: m.data.learned!.previous!,
                        learned: { ...m.data.learned!, previous: undefined },
                      },
                    })
                  }
                >
                  <RotateCcw />
                  恢复上一版
                </button>
              )}
              <Icon label="删除共享记忆" onClick={() => void c.removeRow(m)}>
                <Trash2 />
              </Icon>
            </div>
          </div>
        ))}
        {!list.length && (
          <p className="company-hint">
            {query ? '没有匹配的内容。' : '还没有共享记忆。可以从任意一位助理的记忆中选一条共享。'}
          </p>
        )}
      </div>
    </div>
  )
}
export function CompanyDialog({ dialog }: { dialog: Pane }) {
  const c = useApp(),
    { w } = c
  const sub = dialog.sub ?? 'list',
    isEdit = dialog.edit !== undefined
  const title =
    sub === 'list'
      ? w.common.name
      : sub === 'assistant' || sub === 'group' || sub === 'project'
        ? (isEdit ? '编辑' : sub === 'assistant' ? '添加' : '创建') + titles[sub]
        : titles[sub]
  return (
    <Dialog
      key={sub + (dialog.edit ?? '') + (dialog.groupKind ?? '')}
      className="company-modal"
      title={title}
      icon={
        sub === 'group'
          ? UsersRound
          : sub === 'assistant'
            ? UserRoundPlus
            : sub === 'project'
              ? FolderClosed
              : sub === 'shared'
                ? Brain
                : UsersRound
      }
      close={() => c.setModal(null)}
    >
      {sub !== 'list' && (
        <button className="back-link company-back" onClick={() => c.company()}>
          <ArrowLeft size={15} />
          {w.common.name}
        </button>
      )}
      {sub === 'list' || sub === 'archive' ? (
        <CompanyList archive={sub === 'archive'} />
      ) : sub === 'assistant' ? (
        <PersonEditor edit={dialog.edit} defaultProjectId={dialog.projectId} />
      ) : sub === 'project' ? (
        <ProjectEditor edit={dialog.edit} />
      ) : sub === 'group' ? (
        <RoomEditor edit={dialog.edit} defaultKind={dialog.groupKind} />
      ) : (
        <CommonEditor settings={sub === 'common'} />
      )}
    </Dialog>
  )
}
export function AdoptDialog({ dialog: d }: { dialog: Adopt }) {
  const c = useApp(),
    { w } = c
  const [text, setText] = useState(d.text.slice(0, 4000))
  const [category, setCategory] = useState<Memory['category']>(d.category ?? '其他')
  const [scope, setScope] = useState(d.scope)
  const [error, setError] = useState('')
  const existing = d.id ? w.inspect(d.id) : undefined
  const save = async () => {
    if (
      !text.trim() ||
      credentialText.test(text) ||
      /(?:私钥|验证码|银行卡号|身份证号|口令|密码|密钥)[：:= ]\s*\S{4}/.test(text)
    ) {
      setError('请勿在记忆中保存凭据。')
      return
    }
    if (
      w.all.some(
        (r) =>
          r.kind === 'memory' &&
          (r.scope ?? '') === scope &&
          r.id !== d.id &&
          r.data &&
          'text' in r.data &&
          r.data.text === text.trim(),
      )
    ) {
      setError('这里已经有这条记忆。')
      return
    }
    const row = {
      ...newRecord('memory', { text: text.trim(), active: true, category }, d.id),
      scope,
      expected: existing?.version ?? '',
    }
    if (await w.rawCommit(row)) {
      c.toast(scope === shared ? '已保存到共享层' : '已保存到个人记忆')
      if (scope === shared) c.company('shared')
      else c.setModal(null)
    }
  }
  return (
    <Dialog
      title={d.id ? '编辑共享记忆' : '保存为记忆'}
      icon={Brain}
      close={() => c.setModal(null)}
      footer={
        <>
          <button className="subtle" onClick={() => c.setModal(null)}>
            取消
          </button>
          <button className="primary" disabled={!text.trim()} onClick={() => void save()}>
            {scope === shared ? '确认共享' : '保存'}
          </button>
        </>
      }
    >
      <div className="person-editor">
        <Field name="保存到">
          <select
            aria-label="记忆归属"
            disabled={!!d.id}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value={shared}>团队共享 · 所有成员</option>
            {w.activePeople.map((p) => (
              <option key={p.id} value={p.id}>
                {p.profile.name} · 仅本人
              </option>
            ))}
          </select>
        </Field>
        <Field name="记忆类型">
          <select value={category} onChange={(e) => setCategory(e.target.value as Memory['category'])}>
            {memoryTypes.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>
        <Field name="记忆内容">
          <textarea
            data-autofocus
            rows={6}
            maxLength={4000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        <p className="company-hint">
          {scope === shared
            ? '所有启用记忆的助理和群都可以参考这条内容。'
            : '只供所选助理使用，不会加入群讨论。'}
          {category === '灵魂' && '这条偏好会影响后续的交流风格。'}
        </p>
        {error && <p className="error">{error}</p>}
      </div>
    </Dialog>
  )
}
const materialNames = {
  conversation: '私聊',
  memory: '记忆',
  soul: '灵魂',
  document: '文件',
  task: '待办',
  group: '群讨论',
}
export function CiteDialog({ dialog: d }: { dialog: Cite }) {
  const c = useApp(),
    { w } = c
  const choices = [
    ...w.activePeople.map((m) => ({
      id: m.id,
      name: m.profile.name + (m.id === w.scope ? '（当前 · 跨对话）' : ''),
    })),
    { id: shared, name: '共享工作空间' },
    ...w.openGroups
      .filter((g) => g.id !== d.target)
      .map((g) => ({
        id: g.id,
        name: g.data.name + (g.data.kind === 'project' ? ' · 项目群' : ' · 集体群'),
      })),
  ]
  const [id, setId] = useState(d.scope ?? choices[0]?.id ?? shared)
  const kinds: Citation['kind'][] =
    id === shared
      ? ['document', 'task']
      : id.startsWith('group_')
        ? ['group']
        : ['conversation', 'document', 'task', 'memory', 'soul']
  const [tab, selectTab] = useState<Citation['kind']>(d.kind ?? kinds[0])
  const kind = kinds.includes(tab) ? tab : kinds[0]
  const [threadPick, setThreadPick] = useState<string>('all')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [edit, setEdit] = useState<string | null>(null)
  const source = choices.find((v) => v.id === id)?.name ?? ''
  const owner = d.target
    ? (w.groups.find((g) => g.id === d.target)?.data.name ?? '讨论群')
    : w.profile.name
  const sourceThreads =
    !id.startsWith('group_') && id !== shared
      ? w.all
          .filter((r) => r.kind === 'thread' && (r.scope ?? '') === id && r.data && 'title' in r.data)
          .map((r) => {
            const td = r.data as { title: string; status?: string }
            return {
              id: r.id,
              title: td.title + (td.status === 'archived' ? '（已归档）' : ''),
            }
          })
      : []
  const records = sourceMaterials(
    w.all,
    id,
    kind,
    kind === 'conversation' && threadPick !== 'all' ? threadPick : undefined,
  )
  const visible = records.filter((i) => (i.title + i.body).toLowerCase().includes(query.toLowerCase()))
  const selected = records.filter((i) => picked.includes(i.id))
  const body = selected
    .slice()
    .reverse()
    .map((i) => i.body)
    .join('\n\n')
  const clear = () => {
    setPicked([])
    setQuery('')
    setEdit(null)
  }
  const excerpt = edit ?? body
  const valid = excerpt.trim() && excerpt.length <= 12000 && !credentialText.test(excerpt) && !!source
  const add = () => {
    if (!valid) return
    const citation: Citation = {
      target: d.target,
      scope: id,
      label: source + ' · ' + materialNames[kind] + ' ' + selected.length + ' 条',
      kind,
      excerpt: excerpt.trim(),
    }
    c.setCitation(citation)
    c.setModal(null)
    if (!d.target && c.route !== 'chat') c.talk()
    c.focus()
  }
  return (
    <Dialog
      title="引用上下文"
      icon={BookOpen}
      close={() => c.setModal(null)}
      className="company-modal cite-dialog"
      footer={
        <>
          <button className="subtle" onClick={() => (edit === null ? c.setModal(null) : setEdit(null))}>
            {edit === null ? '取消' : '返回选择'}
          </button>
          {edit === null ? (
            <button
              className="primary"
              disabled={!selected.length}
              onClick={() => setEdit(body.slice(0, 12000))}
            >
              预览引用 · {selected.length}
            </button>
          ) : (
            <button className="primary" disabled={!valid} onClick={add}>
              仅本次引用
            </button>
          )}
        </>
      }
    >
      <div className="person-editor">
        <div className="company-hint">
          <LockKeyhole size={15} />
          只把选中的片段交给{owner}。
          {d.target ? '本群成员可能在发言中复述片段。' : '回答中可能提到片段。'}
          原文不会存入聊天或自动变成记忆。
        </div>
        {edit === null ? (
          <>
            <Field name="来源">
              <select
                aria-label="引用来源"
                value={id}
                onChange={(e) => {
                  setId(e.target.value)
                  setThreadPick('all')
                  clear()
                }}
              >
                {choices.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="depth-picker source-kinds">
              {kinds.map((k) => (
                <button
                  key={k}
                  aria-pressed={k === kind}
                  onClick={() => {
                    selectTab(k)
                    clear()
                  }}
                >
                  {materialNames[k]}
                </button>
              ))}
            </div>
            {kind === 'conversation' && sourceThreads.length > 0 && (
              <Field name="对话范围">
                <select value={threadPick} onChange={(e) => setThreadPick(e.target.value)}>
                  <option value="all">全部对话（带标题标记）</option>
                  <option value="">助理会话</option>
                  {sourceThreads.map((th) => (
                    <option key={th.id} value={th.id}>
                      {th.title}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <input
              value={query}
              aria-label="搜索可引用内容"
              placeholder="搜索可引用内容"
              onChange={(e) => setQuery(e.target.value)}
            />
            {visible.length > 0 && (
              <div className="spread">
                <button
                  className="text-button"
                  onClick={() => setPicked(visible.slice(0, 5).map((i) => i.id))}
                >
                  选择最近 {Math.min(5, visible.length)} 条
                </button>
                <button className="text-button" disabled={!picked.length} onClick={() => setPicked([])}>
                  清空选择
                </button>
              </div>
            )}
            <div className="cite-records">
              {visible.slice(0, 100).map((m) => (
                <label key={m.id}>
                  <input
                    type="checkbox"
                    checked={picked.includes(m.id)}
                    onChange={(e) =>
                      setPicked(e.target.checked ? [...picked, m.id] : picked.filter((k) => k !== m.id))
                    }
                  />
                  <span>
                    <strong>{m.title}</strong>
                    <small>{clip(m.body, 130)}</small>
                  </span>
                </label>
              ))}
              {!visible.length && (
                <Empty icon={History} title="没有可引用的内容" desc="可切换来源，选择其他资料或私聊。" />
              )}
            </div>
          </>
        ) : (
          <>
            <Field
              name={source + ' · 已选片段'}
              note="你可以删减这段内容。只有此处预览的文字会传入本轮。"
            >
              <textarea
                value={edit}
                rows={10}
                maxLength={12000}
                onChange={(e) => setEdit(e.target.value)}
              />
            </Field>
            {body.length > 12000 && (
              <p className="error">内容较长，已保留前 12,000 字，请核对后再引用。</p>
            )}
            <span className="meta">{edit.length.toLocaleString()} / 12,000 字</span>
          </>
        )}
      </div>
    </Dialog>
  )
}
export function CitationBar() {
  const c = useApp()
  if (!c.citation || (c.route === 'group' ? c.w.group?.id : undefined) !== c.citation.target) return null
  return (
    <div className="citation-bar">
      <button
        onClick={() => c.setModal({ type: 'text', title: c.citation!.label, body: c.citation!.excerpt })}
      >
        <Link2 size={14} />
        {c.citation.label} · 本次
      </button>
      <Icon label="取消本次引用" onClick={() => c.setCitation(null)}>
        <X />
      </Icon>
    </div>
  )
}
