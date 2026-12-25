import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Download,
  Eye,
  FileCode2,
  FolderUp,
  Globe,
  MessageSquarePlus,
  PackagePlus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import { download, skillOp } from './api'
import { Empty, Field, Markdown, Spinner, Switch } from './ui'

export type SkillItem = {
  id: string
  name: string
  description: string
  enabled: boolean
  body: string
  raw?: string
  path: string
  readonly?: boolean
  source?: string
  updatedAt?: number
  charCount?: number
}

export type SkillTemplate = {
  id: string
  name: string
  category: string
  description: string
  installed: boolean
}

type SkillsResponse = {
  skills: SkillItem[]
  templates?: SkillTemplate[]
  skill?: SkillItem
}

type FilterMode = 'all' | 'enabled' | 'disabled'
type InstallTab = 'templates' | 'file' | 'url'

const SKILLS_CHANGE_EVENT = 'oc-skills-change'

export function notifySkillsChanged(skills: SkillItem[]) {
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent<SkillItem[]>(SKILLS_CHANGE_EVENT, { detail: skills }))
  }
}

export function subscribeSkillsChanged(listener: (skills: SkillItem[]) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onEvt = (e: Event) => {
    const detail = (e as CustomEvent<SkillItem[]>).detail
    if (Array.isArray(detail)) listener(detail)
  }
  window.addEventListener(SKILLS_CHANGE_EVENT, onEvt)
  return () => window.removeEventListener(SKILLS_CHANGE_EVENT, onEvt)
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

const BLANK_DRAFT = {
  id: '',
  name: '',
  description: '',
  body: '# 技能执行步骤\n\n1. 明确任务目标与输入材料。\n2. 按步骤调用所需工具并核对事实。\n3. 先给结论，再列出关键依据与下一步建议。',
  enabled: true,
}

export function SkillsCenter({ embedded = false }: { embedded?: boolean }) {
  const c = useApp()
  const [skills, setSkills] = useState<SkillItem[]>([])
  const [templates, setTemplates] = useState<SkillTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterMode>('all')
  const [selectedId, setSelectedId] = useState('')
  const [confirmUninstallId, setConfirmUninstallId] = useState('')

  // Editor state: null means read-only detail view.
  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null)
  const [editorPreview, setEditorPreview] = useState(false)
  const [draft, setDraft] = useState(BLANK_DRAFT)

  // Install drawer state.
  const [installOpen, setInstallOpen] = useState(false)
  const [installTab, setInstallTab] = useState<InstallTab>('templates')
  const [installUrl, setInstallUrl] = useState('')
  const [installCustomId, setInstallCustomId] = useState('')
  const filePickerRef = useRef<HTMLInputElement>(null)

  const syncList = useCallback((res: SkillsResponse, selectSkillId?: string) => {
    const nextSkills = res.skills ?? []
    setSkills(nextSkills)
    if (res.templates) setTemplates(res.templates)
    notifySkillsChanged(nextSkills)
    setSelectedId((prev) => {
      if (selectSkillId && nextSkills.some((s) => s.id === selectSkillId)) return selectSkillId
      if (prev && nextSkills.some((s) => s.id === prev)) return prev
      return nextSkills[0]?.id ?? ''
    })
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const res = await skillOp<SkillsResponse>({ op: 'list' })
      syncList(res)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载技能列表失败')
    } finally {
      setLoading(false)
    }
  }, [syncList])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const counts = useMemo(() => {
    const enabled = skills.filter((s) => s.enabled).length
    return { total: skills.length, enabled, disabled: skills.length - enabled }
  }, [skills])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return skills.filter((s) => {
      if (filter === 'enabled' && !s.enabled) return false
      if (filter === 'disabled' && s.enabled) return false
      if (!q) return true
      return (
        s.id.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      )
    })
  }, [skills, query, filter])

  const selected = useMemo(
    () => skills.find((s) => s.id === selectedId) ?? filtered[0] ?? null,
    [skills, selectedId, filtered],
  )

  const openCreate = () => {
    setInstallOpen(false)
    setEditorMode('create')
    setEditorPreview(false)
    setDraft({ ...BLANK_DRAFT })
    setErr('')
  }

  const openEdit = (sk: SkillItem) => {
    setInstallOpen(false)
    setEditorMode('edit')
    setEditorPreview(false)
    setDraft({
      id: sk.id,
      name: sk.name,
      description: sk.description,
      body: sk.body,
      enabled: sk.enabled,
    })
    setErr('')
  }

  const handleToggle = async (sk: SkillItem, nextEnabled: boolean) => {
    setErr('')
    // Optimistically reflect switch state immediately.
    setSkills((prev) => prev.map((item) => (item.id === sk.id ? { ...item, enabled: nextEnabled } : item)))
    try {
      const res = await skillOp<SkillsResponse>({ op: 'toggle', id: sk.id, enabled: nextEnabled })
      syncList(res, sk.id)
      c.toast(nextEnabled ? `已启用技能「${sk.name}」` : `已停用技能「${sk.name}」`)
    } catch (e) {
      setSkills((prev) => prev.map((item) => (item.id === sk.id ? { ...item, enabled: sk.enabled } : item)))
      setErr(e instanceof Error ? e.message : '切换技能状态失败')
    }
  }

  const handleSave = async () => {
    const sid = draft.id.trim()
    if (!sid) {
      setErr('请填写技能 ID（仅允许英文、数字、下划线或连字符）')
      return
    }
    setBusy(true)
    setErr('')
    try {
      const res = await skillOp<SkillsResponse>({
        op: 'save',
        id: sid,
        name: draft.name.trim() || sid,
        description: draft.description.trim(),
        body: draft.body,
        enabled: draft.enabled,
      })
      const savedId = res.skill?.id || sid
      syncList(res, savedId)
      setEditorMode(null)
      c.toast(editorMode === 'create' ? `已创建技能「${res.skill?.name || savedId}」` : '技能修改已保存')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存技能失败')
    } finally {
      setBusy(false)
    }
  }

  const handleUninstall = async (sk: SkillItem) => {
    setBusy(true)
    setErr('')
    try {
      const res = await skillOp<SkillsResponse>({ op: 'delete', id: sk.id })
      syncList(res)
      setConfirmUninstallId('')
      if (editorMode === 'edit' && draft.id === sk.id) setEditorMode(null)
      c.toast(`已卸载技能「${sk.name}」`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '卸载技能失败')
    } finally {
      setBusy(false)
    }
  }

  const handleInstallTemplate = async (tpl: SkillTemplate) => {
    setBusy(true)
    setErr('')
    try {
      const res = await skillOp<SkillsResponse>({ op: 'install', mode: 'template', templateId: tpl.id })
      syncList(res, res.skill?.id || tpl.id)
      c.toast(`已安装技能「${tpl.name}」`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '安装模板技能失败')
    } finally {
      setBusy(false)
    }
  }

  const handleInstallFile = async (file: File) => {
    setBusy(true)
    setErr('')
    try {
      const lower = file.name.toLowerCase()
      let res: SkillsResponse
      if (lower.endsWith('.zip')) {
        const b64 = arrayBufferToBase64(await file.arrayBuffer())
        res = await skillOp<SkillsResponse>({
          op: 'install',
          mode: 'zip',
          zipBase64: b64,
          id: installCustomId.trim(),
          filename: file.name,
        })
      } else if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) {
        const raw = await file.text()
        res = await skillOp<SkillsResponse>({
          op: 'install',
          mode: 'raw',
          raw,
          id: installCustomId.trim(),
          filename: file.name,
        })
      } else {
        throw new Error('请选择 SKILL.md、.md 或包含 SKILL.md 的 .zip 压缩包')
      }
      syncList(res, res.skill?.id)
      setInstallCustomId('')
      setInstallOpen(false)
      setEditorMode(null)
      c.toast(`已从本地文件安装技能「${res.skill?.name || res.skill?.id || file.name}」`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '导入本地技能失败')
    } finally {
      setBusy(false)
    }
  }

  const handleInstallUrl = async () => {
    if (!installUrl.trim()) {
      setErr('请输入 SKILL.md 链接或 GitHub 仓库地址')
      return
    }
    setBusy(true)
    setErr('')
    try {
      const res = await skillOp<SkillsResponse>({
        op: 'install',
        mode: 'url',
        url: installUrl.trim(),
        id: installCustomId.trim(),
      })
      syncList(res, res.skill?.id)
      setInstallUrl('')
      setInstallCustomId('')
      setInstallOpen(false)
      setEditorMode(null)
      c.toast(`已安装技能「${res.skill?.name || res.skill?.id || ''}」`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '从链接安装技能失败')
    } finally {
      setBusy(false)
    }
  }

  const useInChat = (sk: SkillItem) => {
    if (!sk.enabled) {
      c.toast('该技能当前已停用，请先启用后再调用')
      return
    }
    const token = `@skill:${sk.id} `
    c.setDraft(c.draft ? `${c.draft.trimEnd()} ${token}` : token)
    if (embedded) c.setModal(null)
    c.talk()
    c.focus()
  }

  const exportSkill = (sk: SkillItem) => {
    const content =
      sk.raw ||
      `---\nname: ${sk.name}\ndescription: ${sk.description}\nenabled: ${sk.enabled ? 'true' : 'false'}\n---\n${sk.body}\n`
    download(`${sk.id}-SKILL.md`, content, 'text/markdown;charset=utf-8')
  }

  const content = (
    <div className={'skills-inner' + (embedded ? ' is-embedded' : ' page-inner')}>
      <header className="skills-head">
          <div className="skills-head-copy">
            <div className="skills-eyebrow">
              <span className="desk-seal-mark" aria-hidden="true" />
              <span>SKILL STUDIO · 工作流扩展</span>
            </div>
            <h1>技能中心</h1>
            <p className="subtext">
              查看与管理当前 Agent 的全部技能。启用中的技能会自动挂载到系统提示词，并可在对话中输入{' '}
              <code>@skill:名称</code> 显式调用。
            </p>
          </div>
          <div className="skills-head-actions">
            <button
              type="button"
              className={'skills-action-btn' + (installOpen ? ' active' : '')}
              onClick={() => {
                setInstallOpen((v) => !v)
                setErr('')
              }}
            >
              <PackagePlus size={15} />
              <span>安装技能</span>
            </button>
            <button type="button" className="primary skills-create-btn" onClick={openCreate}>
              <Plus size={15} />
              <span>创建技能</span>
            </button>
          </div>
        </header>

        <section className="skills-stats-strip" aria-label="技能概览与筛选">
          <div className="skills-filter-tabs" role="tablist" aria-label="状态筛选">
            {(
              [
                ['all', `全部 ${counts.total}`],
                ['enabled', `已启用 ${counts.enabled}`],
                ['disabled', `已停用 ${counts.disabled}`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={'skills-filter-tab' + (filter === key ? ' active' : '')}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="skills-search-wrap">
            <Search size={14} />
            <input
              type="search"
              aria-label="搜索技能"
              placeholder="按名称、ID 或描述搜索技能…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" className="skills-search-clear" aria-label="清空搜索" onClick={() => setQuery('')}>
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="button"
            className="skills-refresh-btn"
            aria-label="刷新技能列表"
            title="刷新技能列表"
            disabled={loading}
            onClick={() => void loadAll()}
          >
            <RefreshCw size={14} className={loading ? 'brand-drop-ico spin' : ''} />
          </button>
        </section>

        {err && (
          <div className="error skills-error-banner" role="alert">
            <span>{err}</span>
            <button type="button" aria-label="关闭错误提示" onClick={() => setErr('')}>
              <X size={14} />
            </button>
          </div>
        )}

        {installOpen && (
          <section className="skills-install-panel" aria-label="安装技能面板">
            <div className="skills-install-head">
              <div className="skills-install-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={installTab === 'templates'}
                  className={installTab === 'templates' ? 'active' : ''}
                  onClick={() => setInstallTab('templates')}
                >
                  <Sparkles size={13} />
                  <span>预设技能库</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={installTab === 'file'}
                  className={installTab === 'file' ? 'active' : ''}
                  onClick={() => setInstallTab('file')}
                >
                  <FolderUp size={13} />
                  <span>导入本地文件</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={installTab === 'url'}
                  className={installTab === 'url' ? 'active' : ''}
                  onClick={() => setInstallTab('url')}
                >
                  <Globe size={13} />
                  <span>从 URL / GitHub 安装</span>
                </button>
              </div>
              <button
                type="button"
                className="skills-install-close"
                aria-label="收起安装面板"
                onClick={() => setInstallOpen(false)}
              >
                <X size={15} />
              </button>
            </div>

            {installTab === 'templates' && (
              <div className="skills-tpl-grid">
                {templates.map((tpl) => (
                  <div className="skills-tpl-card" key={tpl.id}>
                    <div className="skills-tpl-meta">
                      <span className="skills-tpl-cat">{tpl.category}</span>
                      <code>{tpl.id}</code>
                    </div>
                    <strong>{tpl.name}</strong>
                    <p>{tpl.description}</p>
                    <div className="skills-tpl-foot">
                      {tpl.installed ? (
                        <span className="skills-tpl-installed">
                          <Check size={13} />
                          已安装
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="primary small"
                          disabled={busy}
                          onClick={() => void handleInstallTemplate(tpl)}
                        >
                          {busy ? <Spinner /> : '一键安装'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {installTab === 'file' && (
              <div className="skills-install-form">
                <Field name="自定义技能 ID（可选，留空自动提取）">
                  <input
                    value={installCustomId}
                    placeholder="例如: control-review"
                    onChange={(e) => setInstallCustomId(e.target.value)}
                  />
                </Field>
                <input
                  ref={filePickerRef}
                  hidden
                  type="file"
                  accept=".md,.markdown,.txt,.zip"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void handleInstallFile(f)
                  }}
                />
                <button
                  type="button"
                  className="skills-drop-btn"
                  disabled={busy}
                  onClick={() => filePickerRef.current?.click()}
                >
                  <FolderUp size={18} />
                  <span>
                    <strong>选择本地 SKILL.md 或 .zip 技能包</strong>
                    <small>自动解析 YAML frontmatter（name / description / enabled）与流程正文</small>
                  </span>
                </button>
              </div>
            )}

            {installTab === 'url' && (
              <div className="skills-install-form">
                <div className="skills-url-grid">
                  <Field name="SKILL.md 链接或 GitHub 地址">
                    <input
                      value={installUrl}
                      placeholder="https://github.com/owner/repo/blob/main/skills/my-skill/SKILL.md"
                      onChange={(e) => setInstallUrl(e.target.value)}
                    />
                  </Field>
                  <Field name="自定义技能 ID（可选）">
                    <input
                      value={installCustomId}
                      placeholder="留空自动推断"
                      onChange={(e) => setInstallCustomId(e.target.value)}
                    />
                  </Field>
                </div>
                <div className="skills-install-submit">
                  <button
                    type="button"
                    className="primary small"
                    disabled={busy || !installUrl.trim()}
                    onClick={() => void handleInstallUrl()}
                  >
                    {busy ? <Spinner /> : '拉取并安装'}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {loading && !skills.length ? (
          <div className="skills-loading-box">
            <Spinner />
            <span>正在读取本地技能目录…</span>
          </div>
        ) : (
          <div className="skills-workbench">
            <section className="skills-list-col" aria-label="已安装技能列表">
              {filtered.length === 0 ? (
                <Empty
                  icon={Sparkles}
                  title={skills.length ? '没有匹配的技能' : '还没有安装技能'}
                  desc={
                    skills.length
                      ? '调整筛选条件或清空搜索词试试。'
                      : '点击上方「安装技能」从预设库导入，或点击「创建技能」编写专属工作流。'
                  }
                >
                  {!skills.length && (
                    <button type="button" className="primary small" onClick={() => setInstallOpen(true)}>
                      浏览预设技能库
                    </button>
                  )}
                </Empty>
              ) : (
                filtered.map((sk) => {
                  const active = !editorMode && selected?.id === sk.id
                  return (
                    <div
                      key={sk.id}
                      className={'skill-card' + (active ? ' active' : '') + (!sk.enabled ? ' is-disabled' : '')}
                      onClick={() => {
                        setEditorMode(null)
                        setConfirmUninstallId('')
                        setSelectedId(sk.id)
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setEditorMode(null)
                          setConfirmUninstallId('')
                          setSelectedId(sk.id)
                        }
                      }}
                    >
                      <div className="skill-card-top">
                        <div className="skill-card-titles">
                          <strong>{sk.name}</strong>
                          <code className="skill-id-tag">@skill:{sk.id}</code>
                        </div>
                        <div
                          className="skill-card-switch"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          <Switch
                            label={(sk.enabled ? '停用 ' : '启用 ') + sk.name}
                            value={sk.enabled}
                            set={(v) => void handleToggle(sk, v)}
                          />
                        </div>
                      </div>
                      <p className="skill-card-desc">{sk.description || '暂无技能说明'}</p>
                      <div className="skill-card-foot">
                        <span className={'skill-status-pill ' + (sk.enabled ? 'on' : 'off')}>
                          {sk.enabled ? '已启用' : '已停用'}
                        </span>
                        <span className="skill-source-pill">
                          {sk.source === 'project' ? '项目内置' : '用户技能'}
                        </span>
                        {typeof sk.charCount === 'number' && (
                          <small className="skill-char-count">{sk.charCount} 字</small>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
            </section>

            <section className="skills-detail-col" aria-label="技能详情与编辑器">
              {editorMode ? (
                <div className="skill-editor-card">
                  <div className="skill-detail-head">
                    <div>
                      <h2>{editorMode === 'create' ? '创建新技能' : `修改技能 · ${draft.id}`}</h2>
                      <small>技能保存为标准 SKILL.md 文件，支持 YAML frontmatter 与 Markdown 流程说明</small>
                    </div>
                    <button
                      type="button"
                      className="subtle small"
                      onClick={() => {
                        setEditorMode(null)
                        setErr('')
                      }}
                    >
                      取消
                    </button>
                  </div>

                  <div className="skill-editor-grid">
                    <Field name="技能 ID（英文、数字、下划线或连字符）">
                      <input
                        aria-label="技能 ID"
                        disabled={editorMode === 'edit'}
                        value={draft.id}
                        placeholder="例如: control-review"
                        onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                      />
                    </Field>
                    <Field name="技能名称">
                      <input
                        aria-label="技能名称"
                        value={draft.name}
                        placeholder="例如: 控制算法审稿核查"
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      />
                    </Field>
                  </div>

                  <Field name="技能描述（决定 Agent 何时自动触发）">
                    <input
                      aria-label="技能描述"
                      value={draft.description}
                      placeholder="简述该技能的适用场景、输入和预期产出"
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    />
                  </Field>

                  <div className="skill-editor-toggle-row">
                    <span>保存后立即启用</span>
                    <Switch
                      label="保存后立即启用"
                      value={draft.enabled}
                      set={(v) => setDraft({ ...draft, enabled: v })}
                    />
                  </div>

                  <div className="skill-body-bar">
                    <span className="skill-body-label">技能执行指令 (Markdown)</span>
                    <div className="skill-body-mode">
                      <button
                        type="button"
                        className={!editorPreview ? 'active' : ''}
                        onClick={() => setEditorPreview(false)}
                      >
                        <FileCode2 size={12} />
                        源码
                      </button>
                      <button
                        type="button"
                        className={editorPreview ? 'active' : ''}
                        onClick={() => setEditorPreview(true)}
                      >
                        <Eye size={12} />
                        预览
                      </button>
                    </div>
                  </div>

                  {editorPreview ? (
                    <div className="skill-md-preview">
                      <Markdown text={draft.body || '*暂无正文内容*'} />
                    </div>
                  ) : (
                    <textarea
                      aria-label="技能正文"
                      className="skill-body-textarea"
                      rows={12}
                      value={draft.body}
                      onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                    />
                  )}

                  <div className="skill-editor-actions">
                    <button
                      type="button"
                      className="subtle"
                      onClick={() => {
                        setEditorMode(null)
                        setErr('')
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !draft.id.trim()}
                      onClick={() => void handleSave()}
                    >
                      {busy ? <Spinner /> : editorMode === 'create' ? '创建并保存' : '保存修改'}
                    </button>
                  </div>
                </div>
              ) : selected ? (
                <div className="skill-detail-card">
                  <div className="skill-detail-head">
                    <div className="skill-detail-titles">
                      <div className="skill-detail-title-row">
                        <h2>{selected.name}</h2>
                        <span className={'skill-status-pill ' + (selected.enabled ? 'on' : 'off')}>
                          {selected.enabled ? '已启用' : '已停用'}
                        </span>
                      </div>
                      <div className="skill-detail-sub">
                        <code className="skill-id-tag">@skill:{selected.id}</code>
                        <span>{selected.source === 'project' ? '项目目录内置' : '用户目录技能'}</span>
                        {selected.path && <span title={selected.path}>{selected.path}</span>}
                      </div>
                    </div>
                    <Switch
                      label={(selected.enabled ? '停用 ' : '启用 ') + selected.name}
                      value={selected.enabled}
                      set={(v) => void handleToggle(selected, v)}
                    />
                  </div>

                  {selected.description && <p className="skill-detail-desc">{selected.description}</p>}

                  <div className="skill-detail-toolbar">
                    <button
                      type="button"
                      className="primary small"
                      disabled={!selected.enabled}
                      onClick={() => useInChat(selected)}
                    >
                      <MessageSquarePlus size={13} />
                      <span>在对话中使用</span>
                    </button>
                    <button type="button" className="subtle small" onClick={() => openEdit(selected)}>
                      <Pencil size={13} />
                      <span>修改技能</span>
                    </button>
                    <button type="button" className="subtle small" onClick={() => exportSkill(selected)}>
                      <Download size={13} />
                      <span>导出 SKILL.md</span>
                    </button>
                    {!selected.readonly && (
                      <button
                        type="button"
                        className="subtle small skill-uninstall-btn"
                        disabled={busy}
                        onClick={() =>
                          setConfirmUninstallId((cur) => (cur === selected.id ? '' : selected.id))
                        }
                      >
                        <Trash2 size={13} />
                        <span>卸载</span>
                      </button>
                    )}
                  </div>

                  {confirmUninstallId === selected.id && (
                    <div className="skill-uninstall-confirm" role="alert">
                      <span>
                        确定彻底卸载技能 <strong>{selected.name}</strong>（{selected.id}）？卸载后可随时重新安装。
                      </span>
                      <div className="skill-uninstall-confirm-actions">
                        <button
                          type="button"
                          className="subtle small"
                          disabled={busy}
                          onClick={() => setConfirmUninstallId('')}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="danger small"
                          disabled={busy}
                          onClick={() => void handleUninstall(selected)}
                        >
                          {busy ? <Spinner /> : '确认卸载'}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="skill-detail-section-label">执行流程与规则 (SKILL.md)</div>
                  <div className="skill-md-preview detail-mode">
                    <Markdown text={selected.body || '*该技能暂无正文说明*'} />
                  </div>
                </div>
              ) : (
                <div className="skill-detail-empty">
                  <Empty
                    icon={Sparkles}
                    title="选择一项技能查看详情"
                    desc="在这里可查看完整 SKILL.md 指令、启停开关、修改正文、导出或卸载技能。"
                  />
                </div>
              )}
            </section>
          </div>
        )}
      </div>
  )

  if (embedded) {
    return <div className="pref-body skills-embedded">{content}</div>
  }
  return <main className="page skills-page">{content}</main>
}
