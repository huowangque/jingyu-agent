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
  newRecord,
  defaultCommon,
  defaultSoul,
  memoryTypes,
  type Memory,
  type Group,
  type Citation,
  type Modal,
} from './types'
import { profileKey, createProfile, personaSoul, sourceMaterials, shared } from './company'
import { credentialText } from './mcp'
import { readableTime } from './time'
import './company.css'

type Pane = Extract<Modal, { type: 'company' }>
type Cite = Extract<Modal, { type: 'cite' }>
type Adopt = Extract<Modal, { type: 'adopt' }>
const titles = {
  assistant: '个人助理',
  group: '讨论群',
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
  const current = c.route === 'group' ? w.group?.id : w.scope
  const space = () => c.show('space')
  const page = (
    <>
      {!archive && (
        <div className="company-links">
          <button onClick={() => c.company('assistant')}>
            <UserRoundPlus size={18} />
            添加助理
          </button>
          <button onClick={() => c.company('group')}>
            <MessagesSquare size={18} />
            创建讨论群
          </button>
        </div>
      )}
      <div className="company-section-title">
        个人助理 <span>{people.length}</span>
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
                <small>{p.role || '个人助理'}</small>
              </span>
              {current === id && <Check size={16} />}
            </button>
            <Icon label={'编辑' + p.name} onClick={() => c.company('assistant', id)}>
              <Pencil />
            </Icon>
          </div>
        ))}
        {archive && !people.length && <p className="subtext">没有归档的助理。</p>}
      </div>
      <div className="company-section-title">
        讨论群 <span>{rooms.length}</span>
      </div>
      <div className="company-items">
        {rooms.map((r) => {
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
                  <small>{members.map((p) => p?.profile.name || '待同步').join('、')}</small>
                </span>
                {current === r.id && <Check size={16} />}
              </button>
              <Icon label={'管理' + r.data.name} onClick={() => c.company('group', r.id)}>
                <Pencil />
              </Icon>
            </div>
          )
        })}
        {!rooms.length &&
          (archive ? (
            <p className="subtext">没有归档的群。</p>
          ) : (
            <button className="company-new" onClick={() => c.company('group')}>
              <UsersRound size={17} />
              邀请助理一起讨论
              <ChevronRight size={15} />
            </button>
          ))}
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
          {(w.people.some((p) => p.profile.archived) || w.groups.some((r) => r.data.archived)) && (
            <button className="bare small" onClick={() => c.company('archive')}>
              <Archive />
              已归档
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

function PersonEditor({ edit }: { edit?: string }) {
  const c = useApp(),
    { w } = c
  const old = w.people.find((p) => p.id === edit)
  const p = old?.profile
  const [name, setName] = useState(p?.name ?? '')
  const [role, setRole] = useState(p?.role ?? '')
  const [avatar, setAvatar] = useState<string>(
    p?.avatar ?? faces.find((f) => !w.activePeople.some((v) => v.profile.avatar === f[0]))?.[0] ?? 'fox',
  )
  const [custom, setCustom] = useState(p?.soul ?? '')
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
      soul: automatic ? personaSoul(clean, task) : custom.trim() || personaSoul(clean, task),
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
        )}
        <button type="submit" className="primary" disabled={busy || !clean}>
          {old ? '保存修改' : '创建助理'}
        </button>
      </div>
    </form>
  )
}
function RoomEditor({ edit }: { edit?: string }) {
  const c = useApp(),
    { w } = c
  const old = w.groups.find((g) => g.id === edit)
  const [name, setName] = useState(old?.data.name ?? '')
  const [guide, setGuide] = useState(old?.data.guide ?? '')
  const [depth, setDepth] = useState(old?.data.depth ?? 2)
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
  const save = async (e?: FormEvent, archived = false) => {
    e?.preventDefault()
    if (busy) return
    if (!name.trim() || (!archived && (ids.length < 2 || ids.length > 8))) {
      setError('给群起个名字，再选择 2 至 8 位助理。')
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
      members: archived && old ? old.data.members : ids,
      guide: guide.trim(),
      depth,
      archived,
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
  if (w.activePeople.length < 2)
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
          placeholder="例如，产品小组"
        />
      </Field>
      <div className="spread">
        <strong>选择助理</strong>
        <span className="meta">{ids.length} / 8</span>
      </div>
      <div className="member-checks">
        {w.activePeople.map(({ id, profile: p }) => {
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
                  {p.role}
                </small>
              </span>
              {checked && <Check size={16} />}
            </button>
          )
        })}
      </div>
      <Field name="讨论目标（选填）">
        <textarea
          rows={2}
          value={guide}
          maxLength={800}
          placeholder="这个群经常要一起解决什么？"
          onChange={(e) => setGuide(e.target.value)}
        />
      </Field>
      <div className="spread">
        <strong>讨论深度</strong>
        <div className="depth-picker">
          {['简短', '充分', '深入'].map((t, i) => (
            <button type="button" key={t} aria-pressed={depth === i + 1} onClick={() => setDepth(i + 1)}>
              {t}
            </button>
          ))}
        </div>
      </div>
      <p className="subtext">
        每轮每人先给观点，{depth > 1 ? '再主动回应 ' + (depth - 1) + ' 次，' : ''}主持人总结。最多{' '}
        {ids.length + depth} 次发言。群成员可以看到此群历史和共享信息。
      </p>
      {error && <p className="error">{error}</p>}
      <div className="person-actions">
        {old && !old.data.archived && (
          <button
            type="button"
            className="bare small"
            onClick={() =>
              c.setModal({
                type: 'confirm',
                title: '归档讨论群',
                body: '保留群记录，随时可以恢复。',
                ok: '归档',
                run: () => void save(undefined, true),
              })
            }
          >
            <Archive />
            归档
          </button>
        )}
        <button className="primary" disabled={busy || !name.trim() || ids.length < 2} type="submit">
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
      : sub === 'assistant' || sub === 'group'
        ? (isEdit ? '编辑' : sub === 'assistant' ? '添加' : '创建') + titles[sub]
        : titles[sub]
  return (
    <Dialog
      key={sub + (dialog.edit ?? '')}
      className="company-modal"
      title={title}
      icon={
        sub === 'group'
          ? UsersRound
          : sub === 'assistant'
            ? UserRoundPlus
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
        <PersonEditor edit={dialog.edit} />
      ) : sub === 'group' ? (
        <RoomEditor edit={dialog.edit} />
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
    ...w.activePeople
      .filter((m) => d.target || m.id !== w.scope)
      .map((m) => ({ id: m.id, name: m.profile.name })),
    { id: shared, name: '共享工作空间' },
    ...w.openGroups
      .filter((g) => g.id !== d.target)
      .map((g) => ({ id: g.id, name: g.data.name + ' · 群' })),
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
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [edit, setEdit] = useState<string | null>(null)
  const source = choices.find((v) => v.id === id)?.name ?? ''
  const owner = d.target
    ? (w.groups.find((g) => g.id === d.target)?.data.name ?? '讨论群')
    : w.profile.name
  const records = sourceMaterials(w.all, id, kind)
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
