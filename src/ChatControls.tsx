import { useEffect, useState } from 'react'
import { Check, ChevronDown, Settings2, SlidersHorizontal } from 'lucide-react'
import { useApp } from './controller'
import { providerOp } from './api'
import type { Effort, ExecMode } from './types'
import type { AutoPauseMode } from './pauseControl'

type ProviderOption = {
  id: string
  name: string
  kind?: string
  defaultModel: string
  models?: string[]
  ready?: boolean
}

type ProviderSnap = {
  activeProviderId: string
  activeModel: string
  providers: ProviderOption[]
}

const effortOptions: { value: Effort; short: string; label: string }[] = [
  { value: 'none', short: '极速', label: '极速' },
  { value: 'low', short: '轻思考', label: '轻思考' },
  { value: 'high', short: '标准', label: '标准' },
  { value: 'max', short: '深度', label: '深度' },
]

const modeOptions: { id: ExecMode; short: string; label: string }[] = [
  { id: 'auto', short: '自主', label: '自主' },
  { id: 'plan', short: '规划', label: '规划' },
  { id: 'yolo', short: '全自动', label: '全自动' },
  { id: 'ask', short: '问答', label: '仅问答' },
]

const pauseOptions: { id: AutoPauseMode; label: string }[] = [
  { id: 'key_decisions', label: '关键点' },
  { id: 'every_step', label: '每步' },
  { id: 'manual', label: '仅手动' },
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

  const activePid = c.activeProviderId || snap.activeProviderId || ''
  const activeProv = snap.providers.find((item) => item.id === activePid)
  const displayModel =
    c.activeModelId || snap.activeModel || activeProv?.defaultModel || ''
  const displayProvider = activeProv?.name || activePid || (w.readyForModel ? '已连接' : '未连接')
  const readyProviders = snap.providers.filter((p) => p.ready !== false && (p.models?.length || p.defaultModel))
  const modelInList = readyProviders.some((p) => {
    const list = p.models?.length ? p.models : p.defaultModel ? [p.defaultModel] : []
    return p.id === activePid && list.includes(displayModel)
  })

  const modelOpen = menu === 'model'

  const handleModelChange = async (pid: string, model: string) => {
    if (!pid || !model) return
    setMenu('')
    setSwitching(true)
    try {
      await c.switchConversationModel(pid, model)
    } catch (e) {
      toast(e instanceof Error ? e.message : '切换模型失败')
    } finally {
      setSwitching(false)
    }
  }

  return (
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
            <span>当前对话模型</span>
            <button
              type="button"
              className="composer-pop-link"
              onClick={() => {
                setMenu('')
                c.settings('model')
              }}
            >
              <Settings2 size={12} />
              <span>配置</span>
            </button>
          </div>
          <div className="model-pop-note">自由切换模型，自动保留本对话全部上下文与工具记录</div>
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
              const kindBadge =
                prov.kind === 'cli_subscription' ? '订阅' : prov.kind === 'ollama' ? '本地' : 'API'
              return (
                <div className="composer-pop-group" key={prov.id}>
                  <div className="composer-pop-group-label">
                    <span>{prov.name}</span>
                    <em className={'model-kind-pill ' + (prov.kind === 'cli_subscription' ? 'sub' : 'api')}>
                      {kindBadge}
                    </em>
                  </div>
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
                  <strong>连接模型服务商</strong>
                  <small>添加 API Key 或本地 Ollama</small>
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function ComposerRunConfigMenu() {
  const c = useApp()
  const { w, menu, setMenu } = c
  const curMode: ExecMode = c.profile.execMode ?? (c.profile.agent ? 'auto' : 'ask')
  const activeMode = modeOptions.find((m) => m.id === curMode) ?? modeOptions[0]
  const curEffort = effortOptions.find((o) => o.value === w.profile.effort) ?? effortOptions[2]
  const open = menu === 'exec'

  return (
    <div className="composer-chip-menu" data-menu="">
      <button
        type="button"
        className={'composer-chip-btn run-config-btn' + (open ? ' active' : '')}
        aria-label="运行配置"
        aria-expanded={open}
        title={`执行方式：${activeMode.label} · 推理强度：${curEffort.label}`}
        onClick={() => setMenu(open ? '' : 'exec')}
      >
        <SlidersHorizontal size={12} />
        <span className="run-config-label">
          {activeMode.short} · {curEffort.short}
        </span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="popup composer-pop run-config-pop" role="dialog" aria-label="运行配置">
          <div className="run-config-section">
            <span className="run-config-title">执行方式</span>
            <div className="run-config-seg cols-4" role="group" aria-label="任务执行方式">
              {modeOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={curMode === opt.id ? 'active' : ''}
                  aria-pressed={curMode === opt.id}
                  onClick={() => void c.setExecMode(opt.id)}
                >
                  {opt.short}
                </button>
              ))}
            </div>
          </div>

          <div className="run-config-section">
            <span className="run-config-title">推理强度</span>
            <div className="run-config-seg cols-4" role="group" aria-label="推理强度">
              {effortOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={w.profile.effort === opt.value ? 'active' : ''}
                  aria-pressed={w.profile.effort === opt.value}
                  onClick={() => void w.saveProfile({ effort: opt.value })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="run-config-section">
            <span className="run-config-title">自动暂停</span>
            <div className="run-config-seg cols-3" role="group" aria-label="自动暂停策略">
              {pauseOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={c.pausePolicy.mode === opt.id ? 'active' : ''}
                  aria-pressed={c.pausePolicy.mode === opt.id}
                  onClick={() => c.updatePausePolicy({ mode: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="run-config-section">
            <span className="run-config-title">运行中发送</span>
            <div className="run-config-seg cols-2" role="group" aria-label="运行中发送方式">
              <button
                type="button"
                className={c.prefs.sendMode === 'queue' ? 'active' : ''}
                aria-pressed={c.prefs.sendMode === 'queue'}
                onClick={() => c.updatePrefs({ sendMode: 'queue' })}
              >
                排队
              </button>
              <button
                type="button"
                className={c.prefs.sendMode === 'steer' ? 'active' : ''}
                aria-pressed={c.prefs.sendMode === 'steer'}
                onClick={() => c.updatePrefs({ sendMode: 'steer' })}
              >
                引导
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
