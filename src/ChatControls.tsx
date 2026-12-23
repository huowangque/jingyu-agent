import { useEffect, useState } from 'react'
import {
  AlarmClock,
  ArrowUpRight,
  Brain,
  CalendarDays,
  Check,
  ChevronDown,
  Circle,
  Database,
  Plus,
  Settings2,
  Wrench,
} from 'lucide-react'
import { useApp } from './controller'
import { documentsForProject } from './company'
import { providerOp, ragOp, skillOp, sshOp } from './api'
import { blankTask, type Effort } from './types'
import { dateKey, fullDate, orderTasks, overdue, when } from './time'

type ProviderOption = {
  id: string
  name: string
  defaultModel: string
  models?: string[]
  ready?: boolean
}

type ProviderSnap = {
  activeProviderId: string
  activeModel: string
  providers: ProviderOption[]
}

type QuickTelemetry = {
  fileCount: number
  chunkCount: number
  sshCount: number
  skillCount: number
}

const emptyTelemetry: QuickTelemetry = {
  fileCount: 0,
  chunkCount: 0,
  sshCount: 0,
  skillCount: 0,
}

const effortOptions: { value: Effort; short: string; label: string; desc: string }[] = [
  { value: 'none', short: '极速', label: '极速 (关闭思考)', desc: '跳过推理步骤，响应最快' },
  { value: 'low', short: '轻思考', label: '轻思考 (Low)', desc: '轻量推理，平衡速度与质量' },
  { value: 'high', short: '标准', label: '标准 (High)', desc: '常规深度思考，适合多数任务' },
  { value: 'max', short: '深度', label: '深度 (Max)', desc: '最大化推理投入，适合复杂工程' },
]

export function ComposerModelControls() {
  const c = useApp()
  const { w, toast, menu, setMenu } = c
  const [snap, setSnap] = useState<ProviderSnap>({ activeProviderId: '', activeModel: '', providers: [] })
  const [switching, setSwitching] = useState(false)
  const modalOpen = !!c.modal

  const loadProviders = () => {
    providerOp<ProviderSnap>({ op: 'list' })
      .then((res) => {
        if (!res) return
        setSnap({
          activeProviderId: res.activeProviderId || '',
          activeModel: res.activeModel || '',
          providers: res.providers || [],
        })
      })
      .catch(() => {})
  }

  useEffect(() => {
    if (modalOpen) return
    loadProviders()
  }, [w.scope, modalOpen])

  const activePid = w.profile.provider || snap.activeProviderId || w.status?.activeProvider || ''
  const activeProv = snap.providers.find((item) => item.id === activePid)
  const displayModel =
    w.profile.model || snap.activeModel || activeProv?.defaultModel || w.status?.activeModel || ''
  const displayProvider = activeProv?.name || w.status?.activeProvider || (w.readyForModel ? '已连接' : '未连接')
  const readyProviders = snap.providers.filter((p) => p.ready !== false && (p.models?.length || p.defaultModel))
  const modelInList = readyProviders.some((p) => {
    const list = p.models?.length ? p.models : p.defaultModel ? [p.defaultModel] : []
    return p.id === activePid && list.includes(displayModel)
  })

  const curEffort = effortOptions.find((o) => o.value === w.profile.effort) ?? effortOptions[2]
  const modelOpen = menu === 'model'
  const effortOpen = menu === 'effort'

  const handleModelChange = async (pid: string, model: string) => {
    if (!pid || !model) return
    setMenu('')
    setSwitching(true)
    try {
      const next = await providerOp<ProviderSnap>({ op: 'activate', id: pid, model })
      setSnap({
        activeProviderId: next.activeProviderId || pid,
        activeModel: next.activeModel || model,
        providers: next.providers || snap.providers,
      })
      await w.saveProfile({ provider: pid, model })
      await w.refresh()
      toast('已切换模型：' + model)
    } catch (e) {
      toast(e instanceof Error ? e.message : '切换模型失败')
    } finally {
      setSwitching(false)
    }
  }

  return (
    <>
      <div className="composer-chip-menu" data-menu="">
        <button
          type="button"
          className="composer-chip-btn model-pick-btn"
          aria-label="切换模型"
          aria-expanded={modelOpen}
          disabled={switching}
          title={displayModel ? `${displayProvider} · ${displayModel}（点击切换）` : '选择或配置模型'}
          onClick={() => {
            if (!modelOpen) loadProviders()
            setMenu(modelOpen ? '' : 'model')
          }}
        >
          <i className={'model-dot ' + (w.readyForModel ? 'ok' : 'warn')} />
          <span className="model-pick-label">{displayModel || '选择模型'}</span>
          <ChevronDown size={12} />
        </button>
        {modelOpen && (
          <div className="popup composer-pop model-pop" role="menu" aria-label="切换模型">
            <div className="composer-pop-head">
              <span>模型与服务商</span>
              <button
                type="button"
                className="composer-pop-link"
                onClick={() => {
                  setMenu('')
                  c.settings('model')
                }}
              >
                <Settings2 size={12} />
                <span>配置…</span>
              </button>
            </div>
            <div className="composer-pop-scroll">
              {!modelInList && activePid && displayModel && (
                <div className="composer-pop-group">
                  <div className="composer-pop-group-label">{displayProvider}</div>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={true}
                    className="composer-pop-option active"
                    onClick={() => setMenu('')}
                  >
                    <span className="composer-pop-opt-meta">
                      <strong>{displayModel}</strong>
                    </span>
                    <Check size={14} />
                  </button>
                </div>
              )}
              {readyProviders.map((prov) => {
                const list = prov.models?.length ? prov.models : prov.defaultModel ? [prov.defaultModel] : []
                return (
                  <div className="composer-pop-group" key={prov.id}>
                    <div className="composer-pop-group-label">{prov.name}</div>
                    {list.map((m) => {
                      const selected = prov.id === activePid && m === displayModel
                      return (
                        <button
                          key={`${prov.id}::${m}`}
                          type="button"
                          role="menuitemradio"
                          aria-checked={selected}
                          className={'composer-pop-option' + (selected ? ' active' : '')}
                          onClick={() => void handleModelChange(prov.id, m)}
                        >
                          <span className="composer-pop-opt-meta">
                            <strong>{m}</strong>
                          </span>
                          {selected && <Check size={14} />}
                        </button>
                      )
                    })}
                  </div>
                )
              })}
              {readyProviders.length === 0 && !displayModel && (
                <button
                  type="button"
                  className="composer-pop-option composer-pop-empty-cta"
                  onClick={() => {
                    setMenu('')
                    c.settings('model')
                  }}
                >
                  <Settings2 size={14} />
                  <span className="composer-pop-opt-meta">
                    <strong>连接模型服务商…</strong>
                    <small>添加 API Key 或本地 Ollama</small>
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="composer-chip-menu" data-menu="">
        <button
          type="button"
          className="composer-chip-btn effort-pick-btn"
          aria-label="选择推理强度"
          aria-expanded={effortOpen}
          title={`推理强度：${curEffort.label}（点击切换）`}
          onClick={() => setMenu(effortOpen ? '' : 'effort')}
        >
          <Brain size={13} />
          <span className="effort-pick-label">{curEffort.short}</span>
          <ChevronDown size={12} />
        </button>
        {effortOpen && (
          <div className="popup composer-pop effort-pop" role="menu" aria-label="选择推理强度">
            <div className="composer-pop-head">
              <span>推理强度</span>
            </div>
            {effortOptions.map((opt) => {
              const selected = opt.value === w.profile.effort
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={'composer-pop-option' + (selected ? ' active' : '')}
                  onClick={() => {
                    setMenu('')
                    void w.saveProfile({ effort: opt.value })
                  }}
                >
                  <span className="composer-pop-opt-meta">
                    <strong>{opt.label}</strong>
                    <small>{opt.desc}</small>
                  </span>
                  {selected && <Check size={14} />}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </>
  )
}

export function StageQuickControls() {
  const c = useApp()
  const { w, ag, now, menu, setMenu } = c
  const [tel, setTel] = useState<QuickTelemetry>(emptyTelemetry)
  const modalOpen = !!c.modal
  const agendaOpen = menu === 'agenda'
  const toolsOpen = menu === 'tools'

  const loadTelemetry = () => {
    Promise.allSettled([
      ragOp<{ fileCount?: number; chunkCount?: number }>({ op: 'status' }),
      sshOp<{ hosts?: unknown[] }>({ op: 'list' }),
      skillOp<{ skills?: { enabled?: boolean }[] }>({ op: 'list' }),
    ]).then(([ragRes, sshRes, skillRes]) => {
      setTel((prev) => {
        const next = { ...prev }
        if (ragRes.status === 'fulfilled' && ragRes.value) {
          next.fileCount = ragRes.value.fileCount ?? 0
          next.chunkCount = ragRes.value.chunkCount ?? 0
        }
        if (sshRes.status === 'fulfilled' && sshRes.value) {
          next.sshCount = sshRes.value.hosts?.length ?? 0
        }
        if (skillRes.status === 'fulfilled' && skillRes.value) {
          const list = skillRes.value.skills ?? []
          next.skillCount = list.filter((s) => s.enabled !== false).length
        }
        return next
      })
    })
  }

  useEffect(() => {
    if (modalOpen) return
    loadTelemetry()
  }, [w.scope, modalOpen])

  useEffect(() => {
    if (toolsOpen) loadTelemetry()
  }, [toolsOpen])

  const todayKey = dateKey(now)
  const pendingTasks = w.tasks
    .filter((t) => !t.data.done && (t.data.date === todayKey || overdue(t.data, now)))
    .sort(orderTasks)
  const topTasks = pendingTasks.slice(0, 4)
  const activeRoutines = ag.board.routines.filter((r) => r.enabled).length
  const activeMcp = ag.board.connections?.filter((x) => x.active).length ?? 0
  const runningJobs = ag.board.jobs.filter((j) => j.status === 'running' || j.status === 'waiting').length
  const projectDocs = documentsForProject(w.all, w.people, w.profile.projectId ?? '', true)
  const ragValue = tel.chunkCount > 0 ? tel.chunkCount : projectDocs.length
  const ragUnit = tel.chunkCount > 0 ? '切片' : '文档'
  const ragCaption =
    tel.chunkCount > 0 ? `${tel.fileCount} 文件 · FTS5+Vec` : `${projectDocs.length} 份资料 · 待建索引`

  return (
    <div className="stage-quick-group">
      <div className="stage-chip-menu" data-menu="">
        <button
          type="button"
          className={'stage-chip-btn' + (agendaOpen ? ' active' : '')}
          aria-label="今日待办与定时任务"
          aria-expanded={agendaOpen}
          title={`${fullDate(now)} · 待办 ${pendingTasks.length} · 定时 ${activeRoutines}`}
          onClick={() => setMenu(agendaOpen ? '' : 'agenda')}
        >
          <CalendarDays size={13} />
          <span>今日</span>
          {pendingTasks.length > 0 && <b className="stage-chip-count">{pendingTasks.length}</b>}
        </button>
        {agendaOpen && (
          <div className="popup stage-pop agenda-pop" role="dialog" aria-label="今日焦点与调度">
            <div className="stage-pop-head">
              <div>
                <strong>今日焦点</strong>
                <small>
                  {fullDate(now)} · 待办 {pendingTasks.length}
                </small>
              </div>
              <button
                type="button"
                className="stage-pop-mini-btn"
                onClick={() => {
                  setMenu('')
                  c.editTask({ ...blankTask, date: todayKey })
                }}
              >
                <Plus size={13} />
                <span>新建</span>
              </button>
            </div>
            {topTasks.length > 0 ? (
              <div className="stage-task-list">
                {topTasks.map((row) => {
                  const late = overdue(row.data, now)
                  return (
                    <div className={'stage-task-item' + (late ? ' late' : '')} key={row.id}>
                      <button
                        type="button"
                        className="stage-task-check"
                        aria-label={'完成 ' + row.data.text}
                        onClick={() => void c.toggleTask(row)}
                      >
                        {row.data.done ? <Check size={12} /> : <Circle size={14} />}
                      </button>
                      <button
                        type="button"
                        className="stage-task-text"
                        onClick={() => {
                          setMenu('')
                          c.editTask(row.data, row.id)
                        }}
                      >
                        <strong>{row.data.text}</strong>
                        <small>
                          {when(row.data, now)}
                          {late ? ' · 逾期' : ''}
                        </small>
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="stage-pop-empty">今日暂无待办，可点击新建或直接在对话中安排。</div>
            )}
            <div className="stage-pop-foot">
              <button
                type="button"
                className="stage-pop-pill"
                onClick={() => {
                  setMenu('')
                  c.jobs(true)
                }}
              >
                <AlarmClock size={13} />
                <span>定时任务 {activeRoutines} 启用</span>
                <ArrowUpRight size={12} />
              </button>
              <button
                type="button"
                className="stage-pop-text-link"
                onClick={() => {
                  setMenu('')
                  c.tasks()
                }}
              >
                全部日程
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="stage-chip-menu" data-menu="">
        <button
          type="button"
          className={'stage-chip-btn' + (toolsOpen ? ' active' : '')}
          aria-label="知识库与工具能力"
          aria-expanded={toolsOpen}
          title={`RAG ${ragValue}${ragUnit} · SSH ${tel.sshCount} · MCP ${activeMcp} · 技能 ${tel.skillCount}`}
          onClick={() => setMenu(toolsOpen ? '' : 'tools')}
        >
          <Wrench size={13} />
          <span>能力</span>
          {runningJobs > 0 && <i className="stage-live-dot" aria-hidden="true" />}
        </button>
        {toolsOpen && (
          <div className="popup stage-pop tools-pop" role="dialog" aria-label="知识库与工具状态">
            {runningJobs > 0 && (
              <button
                type="button"
                className="stage-live-banner"
                onClick={() => {
                  setMenu('')
                  c.jobs()
                }}
              >
                <i className="stage-live-dot" aria-hidden="true" />
                <span>{runningJobs} 个后台任务执行中</span>
                <ArrowUpRight size={13} />
              </button>
            )}
            <button
              type="button"
              className="stage-rag-card"
              onClick={() => {
                setMenu('')
                c.settings('agent')
              }}
            >
              <div className="stage-rag-top">
                <Database size={14} />
                <span>本地知识库</span>
                <ArrowUpRight size={13} className="stage-rag-arrow" />
              </div>
              <div className="stage-rag-value">
                {ragValue}
                <span>{ragUnit}</span>
              </div>
              <small>{ragCaption}</small>
            </button>
            <div className="stage-cap-grid">
              <button
                type="button"
                className="stage-cap-tile"
                onClick={() => {
                  setMenu('')
                  c.settings('ssh')
                }}
              >
                <b>{tel.sshCount}</b>
                <span>SSH</span>
              </button>
              <button
                type="button"
                className="stage-cap-tile"
                onClick={() => {
                  setMenu('')
                  c.settings('connections')
                }}
              >
                <b>{activeMcp}</b>
                <span>MCP</span>
              </button>
              <button
                type="button"
                className="stage-cap-tile"
                onClick={() => {
                  setMenu('')
                  c.settings('agent')
                }}
              >
                <b>{tel.skillCount}</b>
                <span>技能</span>
              </button>
            </div>
            <div className="stage-pop-foot">
              <button
                type="button"
                className="stage-pop-text-link"
                onClick={() => {
                  setMenu('')
                  c.settings('voice')
                }}
              >
                插件管理
              </button>
              <button
                type="button"
                className="stage-pop-text-link"
                onClick={() => {
                  setMenu('')
                  c.settings('model')
                }}
              >
                模型服务商
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
