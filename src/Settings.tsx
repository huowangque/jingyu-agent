import { Face } from './Faces'
import { CompanySettings } from './CompanyView'
import { SkillsCenter } from './SkillsCenter'
import { personaSoul, projectMember, shared } from './company'
import { Connections } from './Connections'
import { Usage } from './Usage'
import { useState, useRef, useEffect } from 'react'
import {
  Activity,
  Library,
  Plug,
  UsersRound,
  Brain,
  Check,
  ClipboardCopy,
  Cloud,
  Copy,
  Database,
  Download,
  FolderOpen,
  KeyRound,
  Link2,
  Lock,
  LogOut,
  Mic,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings2,
  Share2,
  Sparkles,
  Terminal,
  Trash2,
  Unlink,
  Upload,
  User,
  Zap,
} from 'lucide-react'
import { useApp } from './controller'
import { Badge, Dialog, Field, RowOption, Spinner, Switch } from './ui'
import { call, codegraphOp, copyText, desktop, desktopOp, download, pluginOp, providerOp, agentConfigOp, sshOp, ragOp, voiceOp, sendSystemNotification } from './api'
import { Memories } from './Management'
import { formatTokens, modelContextWindow } from './contextUsage'
import { exportCompany, prepareRestore } from './backup'
import {
  blankMemory,
  memoryTypes,
  models,
  defaultSoul,
  type Effort,
  type Edit,
  type Member,
  type Row,
  type SettingsTab,
  type Status,
} from './types'
import { deliverTaskNotification, type NotifyMode, type SendMode } from './prefs'
import {
  M3_SEEDS,
  UI_FONT_PRESETS,
  applyTheme,
  loadTheme,
  subscribeTheme,
  type M3Mode,
  type M3Seed,
  type UIFontPreset,
} from './theme'
import {
  loadThinkingView,
  saveThinkingView,
  subscribeThinkingView,
  type ThinkingViewPref,
} from './thinkingGraph'
import {
  loadPausePolicy,
  savePausePolicy,
  subscribePausePolicy,
  type AutoPauseMode,
  type PausePolicy,
} from './pauseControl'
import { dateKey, readableTime } from './time'
import { buildICS } from './export'

type ProviderEntry = {
  id: string
  name: string
  kind: string
  baseUrl: string
  models: string[]
  defaultModel: string
  hasKey?: boolean
  keyPreview?: string
  ready?: boolean
  contextWindow?: number
  modelContextWindows?: Record<string, number>
  cliEngine?: string
  cliCommand?: string
}
type SubscriptionProbe = {
  engine: string
  name: string
  plan: string
  command: string
  installCommand: string
  loginCommand: string
  installed: boolean
  binaryPath: string
  version: string
  loggedIn: boolean
  account: string
  status: 'ready' | 'needs_login' | 'not_installed' | 'installed'
  ok: boolean
  message: string
}
type ProviderPreset = {
  id: string
  name: string
  kind: string
  authMode?: 'subscription' | 'api'
  cliEngine?: string
  cliCommand?: string
  subscriptionPlan?: string
  installCommand?: string
  loginCommand?: string
  baseUrl: string
  models: string[]
  defaultModel: string
  requiresKey: boolean
}
type ProviderSnapshot = {
  activeProviderId: string
  activeModel: string
  providers: ProviderEntry[]
  presets: ProviderPreset[]
}

function ModelSettings() {
  const c = useApp()
  const { w, profile, toast } = c
  const [snap, setSnap] = useState<ProviderSnapshot | null>(null)
  const [authTab, setAuthTab] = useState<'subscription' | 'api'>('subscription')
  const [subProbes, setSubProbes] = useState<Record<string, SubscriptionProbe>>({})
  const [detectingSubs, setDetectingSubs] = useState(false)
  const [launchingLogin, setLaunchingLogin] = useState(false)
  const [selectedId, setSelectedId] = useState('sub_antigravity')
  const [name, setName] = useState('Google Antigravity 订阅')
  const [kind, setKind] = useState('cli_subscription')
  const [cliEngine, setCliEngine] = useState('antigravity')
  const [cliCommand, setCliCommand] = useState('agy')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [modelInput, setModelInput] = useState('gemini-4-neon')
  const [modelsText, setModelsText] = useState('gemini-4-neon, gemini-4-carbon, gemini-4-hydrogen, gemini-pro-orchestrator')
  const [contextWindow, setContextWindow] = useState('')
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const [fetching, setFetching] = useState(false)

  const detectSubscriptions = async () => {
    setDetectingSubs(true)
    try {
      const res = await providerOp<{ subscriptions?: Record<string, SubscriptionProbe> }>({
        op: 'detect_subscriptions',
      })
      if (res?.subscriptions) setSubProbes(res.subscriptions)
    } catch {
      // Ignore transient detection failure; user can retry manually.
    } finally {
      setDetectingSubs(false)
    }
  }

  const applyPreset = (id: string, data?: ProviderSnapshot | null) => {
    setSelectedId(id)
    setError('')
    setApiKey('')
    const src = data ?? snap
    const saved = src?.providers.find((p) => p.id === id)
    const preset = src?.presets.find((p) => p.id === id)
    const targetKind = saved?.kind ?? preset?.kind ?? 'openai_compat'
    setAuthTab(targetKind === 'cli_subscription' ? 'subscription' : 'api')
    if (saved) {
      setName(saved.name)
      setKind(saved.kind)
      setCliEngine(saved.cliEngine || preset?.cliEngine || '')
      setCliCommand(saved.cliCommand || preset?.cliCommand || '')
      setBaseUrl(saved.baseUrl)
      setModelInput(saved.defaultModel || saved.models[0] || '')
      setModelsText(saved.models.join(', '))
      setContextWindow(saved.contextWindow && saved.contextWindow > 0 ? String(saved.contextWindow) : '')
      return
    }
    if (preset) {
      setName(preset.name)
      setKind(preset.kind)
      setCliEngine(preset.cliEngine || '')
      setCliCommand(preset.cliCommand || '')
      setBaseUrl(preset.baseUrl)
      setModelInput(preset.defaultModel)
      setModelsText(preset.models.join(', '))
      setContextWindow('')
    }
  }

  const reload = async () => {
    try {
      const r = await providerOp<ProviderSnapshot>({ op: 'list' })
      setSnap(r)
      applyPreset(r.activeProviderId || 'sub_antigravity', r)
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取服务商失败')
    }
  }

  useEffect(() => {
    void reload()
    void detectSubscriptions()
  }, [])

  const fetchRemoteModels = async () => {
    try {
      setError('')
      setFetching(true)
      const payload = {
        id: selectedId,
        name: name.trim() || selectedId,
        kind,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        defaultModel: modelInput.trim(),
      }
      const res = await providerOp<{
        ok: boolean
        models: string[]
        contextWindows?: Record<string, number>
        message: string
      }>({
        op: 'test',
        provider: payload,
        model: payload.defaultModel,
      })
      if (!res.ok) {
        setError(res.message || '拉取模型列表失败')
        return
      }
      if (res.models?.length) {
        const merged = Array.from(new Set(res.models))
        setModelsText(merged.join(', '))
        if (!modelInput.trim() || !merged.includes(modelInput.trim())) {
          setModelInput(merged[0])
        }
        toast(`已拉取 ${merged.length} 个最新模型`)
      } else {
        toast('连接成功，但远端未返回模型列表，可手动填写模型 ID')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '拉取失败')
    } finally {
      setFetching(false)
    }
  }

  const launchSubscriptionLogin = async () => {
    setError('')
    setLaunchingLogin(true)
    try {
      const res = await providerOp<{ ok: boolean; message?: string }>({
        op: 'launch_login',
        id: selectedId,
        cliEngine,
        cliCommand: cliCommand.trim(),
      })
      if (res.ok) {
        toast(res.message || '已打开官方登录终端')
      } else {
        setError(res.message || '启动官方登录终端失败')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '启动官方登录终端失败')
    } finally {
      setLaunchingLogin(false)
    }
  }

  const saveAndTest = async (activate = true, skipTest = false) => {
    try {
      setError('')
      setChecking(true)
      const list = modelsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const payload: Record<string, unknown> = {
        id: selectedId,
        name: name.trim() || selectedId,
        kind,
        cliEngine: kind === 'cli_subscription' ? cliEngine : '',
        cliCommand: kind === 'cli_subscription' ? cliCommand.trim() : '',
        baseUrl: kind === 'cli_subscription' ? '' : baseUrl.trim(),
        apiKey: kind === 'cli_subscription' ? '' : apiKey.trim() || undefined,
        defaultModel: modelInput.trim(),
        models: list.length ? list : modelInput.trim() ? [modelInput.trim()] : [],
        contextWindow: Math.max(0, Math.round(Number(contextWindow) || 0)),
      }
      let testMsg = ''
      if (!skipTest) {
        const test = await providerOp<{
          ok: boolean
          models: string[]
          contextWindows?: Record<string, number>
          subscription?: SubscriptionProbe
          message: string
        }>({
          op: 'test',
          provider: payload,
          model: payload.defaultModel,
        })
        if (test.subscription?.engine) {
          setSubProbes((prev) => ({ ...prev, [test.subscription!.engine]: test.subscription! }))
        }
        if (!test.ok) {
          setError(test.message || '连接验证失败')
          return
        }
        testMsg = test.message || ''
        if (test.models?.length) {
          const preset = snap?.presets.find((p) => p.id === selectedId)
          const usingDefaultPreset =
            !list.length || (preset && list.join(',') === preset.models.join(','))
          if (usingDefaultPreset) {
            const mergedModels = Array.from(new Set([...test.models, ...list])).slice(0, 120)
            payload.models = mergedModels
            if (!payload.defaultModel) payload.defaultModel = mergedModels[0]
            setModelsText(mergedModels.join(', '))
          }
        }
        if (test.contextWindows && Object.keys(test.contextWindows).length > 0) {
          payload.modelContextWindows = {
            ...(snap?.providers.find((p) => p.id === selectedId)?.modelContextWindows ?? {}),
            ...test.contextWindows,
          }
        }
      }
      const next = await providerOp<ProviderSnapshot>({ op: 'upsert', provider: payload, activate })
      setSnap(next)
      setApiKey('')
      if (activate && next.activeProviderId && next.activeModel) {
        await w.saveProfile({ provider: next.activeProviderId, model: next.activeModel })
      }
      await w.refresh()
      void c.ag.refresh()
      toast(testMsg || '模型服务商已保存')
    } catch (e) {
      setError(e instanceof Error ? e.message : '连接失败')
    } finally {
      setChecking(false)
    }
  }

  const activateModel = async (pid: string, m: string) => {
    try {
      const next = await providerOp<ProviderSnapshot>({ op: 'activate', id: pid, model: m })
      setSnap(next)
      await w.saveProfile({ provider: pid, model: m })
      await w.refresh()
      toast('已切换默认模型：' + m)
    } catch (e) {
      setError(e instanceof Error ? e.message : '切换失败')
    }
  }

  const remove = async (pid: string) => {
    try {
      const next = await providerOp<ProviderSnapshot>({ op: 'remove', id: pid })
      setSnap(next)
      await w.refresh()
      toast('已移除服务商配置')
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败')
    }
  }

  const savedForSelected = snap?.providers.find((p) => p.id === selectedId)
  const selectedPreset = snap?.presets.find((p) => p.id === selectedId)
  const subPresets = (snap?.presets ?? []).filter((p) => p.kind === 'cli_subscription')
  const apiPresets = (snap?.presets ?? []).filter((p) => p.kind !== 'cli_subscription')
  const isSubscription = kind === 'cli_subscription'
  const activeProbe = isSubscription ? subProbes[cliEngine || selectedPreset?.cliEngine || ''] : undefined
  const switchAuthTab = (tab: 'subscription' | 'api') => {
    setAuthTab(tab)
    const list = tab === 'subscription' ? subPresets : apiPresets
    if (list.length && !list.some((p) => p.id === selectedId)) {
      const firstConfigured = list.find((p) => snap?.providers.some((x) => x.id === p.id && x.ready))
      applyPreset((firstConfigured ?? list[0]).id)
    }
  }
  return (
    <div className="pref-body">
      <section className="pref-section">
        <div className="spread">
          <h3>官方订阅与 API 服务商</h3>
          <Badge tone={w.readyForModel ? 'green' : 'gray'}>
            {w.readyForModel
              ? `${w.status?.activeProvider || '已连接'} · ${w.status?.activeModel || ''}`
              : '尚未配置'}
          </Badge>
        </div>
        <p className="subtext">
          支持直接复用各家官方 CLI 订阅（Google Antigravity、Claude Pro/Max、ChatGPT Plus/Pro、Google Gemini、OpenCode，免 API Key），也支持传统 API Key 与本地 Ollama，同一对话内可自由互切且保留全部上下文。
        </p>
        <div className="provider-mode-tabs" role="tablist" aria-label="接入方式">
          <button
            type="button"
            role="tab"
            aria-selected={authTab === 'subscription'}
            className={authTab === 'subscription' ? 'active' : ''}
            onClick={() => switchAuthTab('subscription')}
          >
            <Terminal size={13} />
            <span>官方订阅（免 API Key）</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={authTab === 'api'}
            className={authTab === 'api' ? 'active' : ''}
            onClick={() => switchAuthTab('api')}
          >
            <KeyRound size={13} />
            <span>API 服务商 / 本地</span>
          </button>
        </div>
        <div className={'provider-grid' + (authTab === 'subscription' ? ' sub-grid' : '')}>
          {(authTab === 'subscription' ? subPresets : apiPresets).map((p) => {
            const exists = snap?.providers.find((x) => x.id === p.id)
            const probe = p.cliEngine ? subProbes[p.cliEngine] : undefined
            const subStateText = exists?.ready
              ? probe?.loggedIn
                ? '已启用 · 已登录'
                : '已启用'
              : probe?.loggedIn
                ? '本机已登录'
                : probe?.installed
                  ? '已安装 · 待登录'
                  : '未安装 CLI'
            const apiStateText = exists?.ready ? '已配置' : p.id === 'ollama' ? '本地免 Key' : '未配置'
            return (
              <button
                type="button"
                key={p.id}
                className={'provider-chip' + (selectedId === p.id ? ' active' : '')}
                onClick={() => applyPreset(p.id)}
              >
                <strong>{p.name}</strong>
                <small>{authTab === 'subscription' ? subStateText : apiStateText}</small>
              </button>
            )
          })}
        </div>
        {isSubscription && (
          <div className="subscription-status-card">
            <div className="spread">
              <div>
                <strong>{selectedPreset?.subscriptionPlan || '官方 CLI 订阅'}</strong>
                <small className="sub-card-meta">
                  {activeProbe
                    ? activeProbe.installed
                      ? `${activeProbe.loggedIn ? '已登录' : '待登录'}${activeProbe.account ? ' · ' + activeProbe.account : ''}${activeProbe.version ? ' · ' + activeProbe.version : ''}`
                      : '未检测到本机 CLI'
                    : detectingSubs
                      ? '正在检测本机 CLI 与订阅登录态…'
                      : '点击右侧按钮检测本机 CLI 状态'}
                </small>
              </div>
              <Badge
                tone={
                  activeProbe?.ok
                    ? 'green'
                    : activeProbe?.installed
                      ? 'amber'
                      : 'gray'
                }
              >
                {detectingSubs && !activeProbe
                  ? '检测中'
                  : activeProbe?.ok
                    ? '订阅就绪'
                    : activeProbe?.installed
                      ? '待登录'
                      : '未安装'}
              </Badge>
            </div>
            <div className="sub-card-actions">
              <button
                type="button"
                className="subtle small"
                disabled={detectingSubs}
                onClick={() => void detectSubscriptions()}
              >
                <RefreshCw size={12} className={detectingSubs ? 'spin' : ''} />
                <span>重新检测</span>
              </button>
              <button
                type="button"
                className="subtle small"
                disabled={launchingLogin}
                onClick={() => void launchSubscriptionLogin()}
              >
                <Terminal size={12} />
                <span>打开官方登录终端</span>
              </button>
              {selectedPreset?.installCommand && (
                <button
                  type="button"
                  className="bare small"
                  title={'复制安装命令：' + selectedPreset.installCommand}
                  onClick={() => void c.copy(selectedPreset.installCommand!)}
                >
                  <Copy size={12} />
                  <span>复制安装命令</span>
                </button>
              )}
            </div>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void saveAndTest(true)
          }}
        >
          <Field name="服务商名称">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="如 Claude Code 订阅 / My OpenAI Proxy" />
          </Field>
          {isSubscription ? (
            <Field
              name="官方 CLI 命令或可执行路径"
              note={
                selectedPreset?.installCommand
                  ? `官方安装：${selectedPreset.installCommand} · 登录：${selectedPreset.loginCommand || ''}`
                  : '填写本机官方 CLI 命令名或完整可执行文件路径'
              }
            >
              <input
                value={cliCommand}
                onChange={(e) => setCliCommand(e.target.value)}
                placeholder="agy / claude / codex / gemini / opencode"
                spellCheck={false}
              />
            </Field>
          ) : (
            <>
              <Field name="协议类型">
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="openai_compat">OpenAI 兼容 (/chat/completions)</option>
                  <option value="anthropic">Anthropic Claude (/v1/messages)</option>
                  <option value="ollama">Ollama 本地（免 API Key）</option>
                </select>
              </Field>
              <Field name="Base URL">
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                  spellCheck={false}
                />
              </Field>
              <Field name={savedForSelected?.hasKey ? `API Key（已保存 ${savedForSelected.keyPreview}，留空保留）` : 'API Key'}>
                <input
                  aria-label="模型 API Key"
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  autoCapitalize="off"
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={kind === 'ollama' ? '本地服务可留空' : 'sk-… / anthropic-key'}
                />
              </Field>
            </>
          )}
          <Field name="默认模型 ID">
            <input
              value={modelInput}
              onChange={(e) => setModelInput(e.target.value)}
              placeholder="gemini-4-neon / claude-sonnet-4-6 / gpt-5.4 / deepseek-chat"
              spellCheck={false}
            />
          </Field>
          <Field name="可选模型列表（逗号分隔，可手动输入任意新模型 ID）">
            <input
              value={modelsText}
              onChange={(e) => setModelsText(e.target.value)}
              placeholder="claude-opus-4-6, claude-sonnet-4-6"
              spellCheck={false}
            />
          </Field>
          <Field
            name="上下文窗口覆盖（tokens，0 或留空则优先使用服务商规格）"
            note={(() => {
              const ov = Math.round(Number(contextWindow) || 0)
              const map = savedForSelected?.modelContextWindows
              const mid = modelInput.trim()
              const fromApi = map && mid ? map[mid] : undefined
              const resolved = modelContextWindow(mid, kind, ov, map)
              const src =
                ov >= 4096
                  ? '手动覆盖'
                  : fromApi && fromApi >= 4096
                    ? '来自服务商 API'
                    : '内置 2026 模型表'
              return `当前识别：${formatTokens(resolved)} tokens（${src}）`
            })()}
          >
            <input
              type="number"
              min={0}
              step={1024}
              value={contextWindow}
              onChange={(e) => setContextWindow(e.target.value)}
              placeholder="例如 200000 / 262144 / 1000000"
            />
          </Field>
          <div className="row-buttons" style={{ justifyContent: 'flex-end' }}>
            {!isSubscription && (
              <button
                className="subtle small"
                type="button"
                disabled={checking || fetching || !baseUrl.trim()}
                onClick={() => void fetchRemoteModels()}
              >
                {fetching ? (
                  <>
                    <Spinner />
                    拉取中
                  </>
                ) : (
                  '拉取远端最新模型'
                )}
              </button>
            )}
            {isSubscription && (
              <button
                className="subtle small"
                type="button"
                disabled={checking || !cliCommand.trim()}
                onClick={() => void saveAndTest(true, true)}
              >
                直接保存启用
              </button>
            )}
            {savedForSelected && (
              <button
                className="bare small"
                type="button"
                disabled={checking}
                onClick={() => void remove(selectedId)}
              >
                移除配置
              </button>
            )}
            <button
              className="primary small"
              type="submit"
              disabled={checking || (isSubscription ? !cliCommand.trim() : !baseUrl.trim())}
            >
              {checking ? (
                <>
                  <Spinner />
                  验证中
                </>
              ) : isSubscription ? (
                '验证订阅并启用'
              ) : (
                '验证并启用'
              )}
            </button>
          </div>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </form>
        <div className="hint">
          <Lock size={16} />
          <span>
            {isSubscription
              ? '官方订阅直接调用本机官方 CLI 的官方 OAuth 登录态，OmniCore 不读取或代理你的账号密码，也不加收任何中转费用。'
              : '密钥通过系统加密（Windows DPAPI / AES-GCM）存储在本机数据库，不参与同步。'}
          </span>
        </div>
      </section>
      {!!snap?.providers.length && (
        <section className="pref-section">
          <h3>已配置模型切换</h3>
          <div className="model-list">
            {snap.providers.flatMap((p) =>
              (p.models.length ? p.models : [p.defaultModel]).filter(Boolean).map((m) => {
                const active = snap.activeProviderId === p.id && snap.activeModel === m
                const kindLabel =
                  p.kind === 'cli_subscription' ? '官方订阅' : p.kind === 'ollama' ? '本地' : 'API'
                return (
                  <button
                    key={p.id + ':' + m}
                    className={active ? 'chosen' : ''}
                    onClick={() => void activateModel(p.id, m)}
                  >
                    {active ? <Sparkles /> : <Zap />}
                    <span>
                      <strong>{m}</strong>
                      <small>
                        {p.name} · {kindLabel}
                      </small>
                    </span>
                    {active && <Check />}
                  </button>
                )
              }),
            )}
          </div>
        </section>
      )}
      <section className="pref-section">
        <h3>Agent 执行偏好</h3>
        <RowOption
          label="原生 ReAct 工具执行"
          desc="在对话内直接调用文件、Shell、Python、联网检索、Skills 与全部已启用 MCP 工具。"
        >
          <Switch
            label="原生 ReAct 工具执行"
            value={profile.agent}
            set={(agent) => void w.saveProfile({ agent })}
          />
        </RowOption>
        <RowOption label="思考等级" desc="适用于支持推理深度的模型（如 o3 / Claude / R1）。">
          <select
            aria-label="思考等级"
            className="fit"
            value={profile.effort}
            onChange={(e) => void w.saveProfile({ effort: e.target.value as Effort })}
          >
            <option value="none">关闭</option>
            <option value="low">Low · 低</option>
            <option value="high">High · 高</option>
            <option value="max">Max · 最高</option>
          </select>
        </RowOption>
      </section>
    </div>
  )
}

type AgentCfgState = {
  workdirs: string[]
  allowShell: boolean
  allowPython: boolean
  searchProvider: string
  hasSearchKey: boolean
}

type RAGStatus = {
  roots: string[]
  embedMode: string
  embedModel: string
  fileCount: number
  chunkCount: number
  lastIndexedAt: number
}
type RAGHit = {
  file: string
  citation: string
  docType: string
  page: number
  startLine: number
  endLine: number
  score: number
  snippet: string
}

function RAGSection() {
  const { toast } = useApp()
  const [status, setStatus] = useState<RAGStatus | null>(null)
  const [newRoot, setNewRoot] = useState('')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<RAGHit[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = async () => {
    try {
      setStatus(await ragOp<RAGStatus>({ op: 'status' }))
    } catch (e) {
      setErr(e instanceof Error ? e.message : '读取知识库状态失败')
    }
  }
  useEffect(() => {
    void load()
  }, [])

  const updateCfg = async (patch: Record<string, unknown>) => {
    try {
      setErr('')
      const next = await ragOp<RAGStatus>({ op: 'config', config: patch })
      setStatus(next)
      toast('已更新知识库配置')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存知识库配置失败')
    }
  }

  const runIndex = async () => {
    setBusy(true)
    setErr('')
    try {
      const res = await ragOp<{
        result: { indexedFiles: number; skippedFiles: number; removedFiles: number; totalChunks: number; durationMs: number }
        status: RAGStatus
      }>({ op: 'index' })
      setStatus(res.status)
      toast(
        `索引完成：新增/更新 ${res.result.indexedFiles} 个，跳过 ${res.result.skippedFiles} 个，总分块 ${res.result.totalChunks}`,
      )
    } catch (e) {
      setErr(e instanceof Error ? e.message : '索引失败')
    } finally {
      setBusy(false)
    }
  }

  const runSearch = async () => {
    if (!query.trim()) return
    setBusy(true)
    setErr('')
    try {
      const res = await ragOp<{ results: RAGHit[] }>({ op: 'search', query: query.trim(), topK: 5 })
      setHits(res.results || [])
    } catch (e) {
      setErr(e instanceof Error ? e.message : '检索失败')
    } finally {
      setBusy(false)
    }
  }

  const clearAll = async () => {
    setBusy(true)
    try {
      const next = await ragOp<RAGStatus>({ op: 'clear' })
      setStatus(next)
      setHits([])
      toast('已清空知识库索引')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="pref-section">
      <div className="spread">
        <h3>本地知识库 RAG（FTS5 + 向量混合检索）</h3>
        <Badge tone={status?.fileCount ? 'green' : 'gray'}>
          {status ? `${status.fileCount} 文件 / ${status.chunkCount} 分块` : '加载中'}
        </Badge>
      </div>
      <p className="subtext">
        支持 PDF（按页码引用）、DOCX（按段落引用）、Markdown 与源代码（按行号引用）。默认离线零下载向量。
      </p>
      {status?.roots.map((r) => (
        <div className="workdir-row" key={r}>
          <span>{r}</span>
          <button
            className="bare small"
            onClick={() => void updateCfg({ roots: status.roots.filter((x) => x !== r) })}
          >
            移除
          </button>
        </div>
      ))}
      <div className="row-buttons" style={{ marginTop: 8 }}>
        <input
          style={{ flex: 1 }}
          value={newRoot}
          onChange={(e) => setNewRoot(e.target.value)}
          placeholder="输入需索引的本地文件夹绝对路径，如 D:\\papers"
        />
        <button
          className="subtle small"
          disabled={!newRoot.trim() || !status}
          onClick={() => {
            if (!status) return
            void updateCfg({ roots: [...status.roots, newRoot.trim()] })
            setNewRoot('')
          }}
        >
          添加目录
        </button>
      </div>
      {status && (
        <RowOption label="向量模式" desc="默认本地哈希向量免下载；也可切换 API 或本地 Sentence-Transformers。">
          <select
            value={status.embedMode}
            onChange={(e) => void updateCfg({ embedMode: e.target.value })}
          >
            <option value="local_hash">离线哈希向量（推荐 · 零下载）</option>
            <option value="provider_api">模型服务商 Embeddings API</option>
            <option value="sentence_transformers">本地 Sentence-Transformers</option>
          </select>
        </RowOption>
      )}
      <div className="row-buttons" style={{ marginTop: 6 }}>
        <button className="primary small" disabled={busy || !status?.roots.length} onClick={() => void runIndex()}>
          {busy ? <Spinner /> : '立即增量索引'}
        </button>
        <button className="bare small" disabled={busy || !status?.fileCount} onClick={() => void clearAll()}>
          清空索引
        </button>
      </div>
      <div className="row-buttons" style={{ marginTop: 8 }}>
        <input
          style={{ flex: 1 }}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="测试混合检索（中英文均可）"
          onKeyDown={(e) => {
            if (e.key === 'Enter') void runSearch()
          }}
        />
        <button className="subtle small" disabled={busy || !query.trim()} onClick={() => void runSearch()}>
          检索测试
        </button>
      </div>
      {!!hits.length && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
          {hits.map((h, i) => (
            <div className="skill-card" key={i}>
              <div className="spread">
                <strong>{h.citation}</strong>
                <Badge tone="gray">{h.score.toFixed(4)}</Badge>
              </div>
              <small style={{ color: 'var(--muted)', whiteSpace: 'pre-wrap' }}>
                {h.snippet.slice(0, 260)}
              </small>
            </div>
          ))}
        </div>
      )}
      {err && <div className="error">{err}</div>}
    </section>
  )
}

function AgentSettings() {
  const c = useApp()
  const { toast } = c
  const [cfg, setCfg] = useState<AgentCfgState | null>(null)
  const [newDir, setNewDir] = useState('')
  const [searchKey, setSearchKey] = useState('')
  const [err, setErr] = useState('')

  const loadAll = async () => {
    try {
      const nextCfg = await agentConfigOp<AgentCfgState>({ op: 'get' })
      setCfg(nextCfg)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '读取 Agent 配置失败')
    }
  }
  useEffect(() => {
    void loadAll()
  }, [])

  const updateCfg = async (patch: Record<string, unknown>) => {
    try {
      setErr('')
      const next = await agentConfigOp<AgentCfgState>({ op: 'update', config: patch })
      setCfg(next)
      toast('已更新 Agent 配置')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败')
    }
  }

  return (
    <div className="pref-body">
      <section className="pref-section">
        <h3>授权本机目录</h3>
        <p className="subtext">
          文件读写工具（fs_list/read/search/write/edit）与终端命令默认仅允许访问下列目录。
        </p>
        {cfg?.workdirs.map((d) => (
          <div className="workdir-row" key={d}>
            <span>{d}</span>
            {cfg.workdirs.length > 1 && (
              <button
                className="bare small"
                onClick={() => void updateCfg({ workdirs: cfg.workdirs.filter((x) => x !== d) })}
              >
                移除
              </button>
            )}
          </div>
        ))}
        <div className="row-buttons" style={{ marginTop: 8 }}>
          <input
            style={{ flex: 1 }}
            value={newDir}
            onChange={(e) => setNewDir(e.target.value)}
            placeholder="输入本机目录绝对路径，如 D:\\projects\\demo"
          />
          <button
            className="subtle small"
            disabled={!newDir.trim() || !cfg}
            onClick={() => {
              if (!cfg) return
              void updateCfg({ workdirs: [...cfg.workdirs, newDir.trim()] })
              setNewDir('')
            }}
          >
            添加目录
          </button>
        </div>
      </section>

      {cfg && (
        <section className="pref-section">
          <h3>执行与联网检索</h3>
          <RowOption label="分级审批策略" desc="只读/检索/纯计算 Python 自动执行；写文件、终端命令、高危操作弹窗确认。">
            <Badge tone="green">已启用</Badge>
          </RowOption>
          <RowOption label="允许 Shell 终端 (shell_exec)" desc="每次执行均需审批；高危破坏命令标红警示。">
            <Switch label="允许 Shell" value={cfg.allowShell} set={(allowShell) => void updateCfg({ allowShell })} />
          </RowOption>
          <RowOption label="允许 Python 执行 (python_exec)" desc="AST 静态检测为纯数学/数据计算自动执行，含 I/O 或系统调用需审批。">
            <Switch label="允许 Python" value={cfg.allowPython} set={(allowPython) => void updateCfg({ allowPython })} />
          </RowOption>
          <RowOption label="独立联网搜索引擎" desc="内置免 Key 检索，也可选 Tavily 或 Brave 官方 API。">
            <select
              value={cfg.searchProvider}
              onChange={(e) => void updateCfg({ searchProvider: e.target.value })}
            >
              <option value="ddg">DuckDuckGo（免 Key，自动回退 Bing）</option>
              <option value="bing">Bing（免 Key）</option>
              <option value="tavily">Tavily API</option>
              <option value="brave">Brave Search API</option>
            </select>
          </RowOption>
          {(cfg.searchProvider === 'tavily' || cfg.searchProvider === 'brave') && (
            <div className="row-buttons">
              <input
                type="password"
                style={{ flex: 1 }}
                placeholder={cfg.hasSearchKey ? '已保存搜索 API Key，输入新值可覆盖' : '填写搜索 API Key'}
                value={searchKey}
                onChange={(e) => setSearchKey(e.target.value)}
              />
              <button
                className="subtle small"
                disabled={!searchKey.trim()}
                onClick={() => {
                  void updateCfg({ searchApiKey: searchKey.trim() })
                  setSearchKey('')
                }}
              >
                保存 Key
              </button>
            </div>
          )}
        </section>
      )}

      <RAGSection />

      <section className="pref-section">
        <div className="spread">
          <div>
            <h3>技能中心 (SKILL.md)</h3>
            <p className="subtext">在左侧「技能中心」统一查看、启停、安装、修改、创建与卸载全部技能。</p>
          </div>
          <button className="subtle small" onClick={() => c.settings('skills')}>
            前往技能中心
          </button>
        </div>
        {err && <div className="error">{err}</div>}
      </section>
    </div>
  )
}

function SoulMemoryList({
  memories,
  ownerScope,
  allowShare,
  onEdit,
  onToggle,
  onDelete,
  onRestore,
}: {
  memories: Row<'memory'>[]
  ownerScope: string
  allowShare: boolean
  onEdit: (m: Row<'memory'>) => void
  onToggle: (m: Row<'memory'>, active: boolean) => void
  onDelete: (m: Row<'memory'>) => void
  onRestore: (m: Row<'memory'>) => void
}) {
  const c = useApp()
  if (!memories.length) {
    return <p className="soul-mem-empty">暂无匹配的记忆条目。</p>
  }
  return (
    <div className="soul-mem-list">
      {memories.map((m) => (
        <div className={'soul-mem-row' + (!m.data.active ? ' muted' : '')} key={m.id}>
          <div className="soul-mem-meta">
            <Badge
              tone={
                m.data.category === '灵魂'
                  ? 'purple'
                  : m.data.category === '灵感'
                    ? 'orange'
                    : m.data.category === '其他'
                      ? 'green'
                      : 'blue'
              }
            >
              {m.data.category}
              {m.data.learned ? ' · 自动' : ''}
            </Badge>
            <small>{m.data.active ? readableTime(new Date(m.at)) : '已停用'}</small>
            <div className="soul-mem-actions">
              <Switch
                label={'启用记忆 ' + m.data.text}
                value={m.data.active}
                set={(active) => onToggle(m, active)}
              />
              {m.data.learned?.previous && (
                <button type="button" className="text-button" onClick={() => onRestore(m)}>
                  恢复上一版
                </button>
              )}
              {allowShare && ownerScope !== shared && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="共享这条记忆"
                  title="共享这条记忆"
                  onClick={() =>
                    c.setModal({
                      type: 'adopt',
                      scope: shared,
                      text: m.data.text,
                      category: m.data.category,
                    })
                  }
                >
                  <Share2 size={14} />
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="编辑记忆"
                title="编辑记忆"
                onClick={() => onEdit(m)}
              >
                <Pencil size={14} />
              </button>
              <button
                type="button"
                className="icon-btn danger-text"
                aria-label="删除记忆"
                title="删除记忆"
                onClick={() => onDelete(m)}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
          <p className="soul-mem-text">{m.data.text}</p>
        </div>
      ))}
    </div>
  )
}

function AssistantSoulCard({
  member,
  search,
  category,
}: {
  member: Member
  search: string
  category: string
}) {
  const c = useApp()
  const { w, toast } = c
  const [draft, setDraft] = useState(member.profile.soul)
  useEffect(() => {
    setDraft(member.profile.soul)
  }, [member.profile.soul])

  const allOwnMemories = projectMember(w.all, member.id).memories
  const q = search.trim().toLowerCase()
  const filteredMemories = allOwnMemories.filter(
    (m) =>
      (!q || m.data.text.toLowerCase().includes(q) || m.data.category.toLowerCase().includes(q)) &&
      (category === '全部' || m.data.category === category),
  )

  const saveSoul = async () => {
    if (/sk-[a-z0-9_-]{12,}|密钥|密码|授权码|验证码/i.test(draft)) {
      toast('请不要保存凭据或密钥')
      return
    }
    if (await w.saveProfileFor(member.id, { soul: draft.trim() })) {
      setDraft(draft.trim())
      toast(`已保存「${member.profile.name}」的灵魂设定`)
    }
  }

  return (
    <section className="soul-assistant-card" aria-label={member.profile.name + ' 记忆与灵魂'}>
      <div className="spread soul-card-head">
        <div className="soul-card-identity">
          <Face avatar={member.profile.avatar} size={28} />
          <div>
            <div className="soul-card-title">
              <strong>{member.profile.name}</strong>
              <Badge tone="gray">{w.projectName(member.profile.projectId)}</Badge>
              {member.id === w.scope && <Badge tone="purple">当前对话助理</Badge>}
            </div>
            <small className="subtext">{member.profile.role || '综合助理'}</small>
          </div>
        </div>
        <button
          type="button"
          className="subtle small"
          onClick={() => c.editMemory(blankMemory, undefined, member.id)}
        >
          <Plus size={14} />
          新建记忆
        </button>
      </div>

      <div className="soul-editor-block">
        <small className="meta">个人灵魂设定</small>
        <textarea
          aria-label={member.profile.name + ' 的灵魂设定'}
          rows={3}
          maxLength={3000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="spread">
          <button
            type="button"
            className="text-button"
            onClick={() =>
              setDraft(
                member.id || member.profile.name !== 'Omni'
                  ? personaSoul(member.profile.name, member.profile.role)
                  : defaultSoul,
              )
            }
          >
            恢复默认
          </button>
          <button
            type="button"
            className="primary small"
            disabled={member.profile.soul === draft.trim()}
            onClick={() => void saveSoul()}
          >
            保存灵魂
          </button>
        </div>
      </div>

      <div className="soul-toggles">
        <RowOption label="参考个人记忆" desc="关闭后聊天不引用已有记忆。">
          <Switch
            label={member.profile.name + ' 参考个人记忆'}
            value={member.profile.memory}
            set={(memory) => void w.saveProfileFor(member.id, { memory })}
          />
        </RowOption>
        <RowOption label="自动更新记忆" desc="从明确表达的喜好与习惯中提取长期记忆。">
          <Switch
            label={member.profile.name + ' 自动更新记忆'}
            disabled={!member.profile.memory}
            value={member.profile.autoMemory && member.profile.memory}
            set={(autoMemory) => void w.saveProfileFor(member.id, { autoMemory })}
          />
        </RowOption>
        <RowOption label="自动更新灵魂" desc="根据交流反馈自动微调风格，手写设定始终保留。">
          <Switch
            label={member.profile.name + ' 自动更新灵魂'}
            disabled={!member.profile.memory}
            value={member.profile.autoSoul && member.profile.memory}
            set={(autoSoul) => void w.saveProfileFor(member.id, { autoSoul })}
          />
        </RowOption>
      </div>

      <div className="soul-mem-section">
        <div className="spread">
          <small className="meta">
            专属记忆 · {filteredMemories.length} / {allOwnMemories.length} 条
          </small>
        </div>
        <SoulMemoryList
          memories={filteredMemories}
          ownerScope={member.id}
          allowShare={true}
          onEdit={(m) => c.editMemory(m.data, m.id, member.id)}
          onToggle={(m, active) =>
            void w.rawCommit({ ...m, scope: member.id, data: { ...m.data, active }, expected: m.version })
          }
          onDelete={(m) => void c.removeRow(m, '记忆已删除')}
          onRestore={(m) =>
            void w.rawCommit({
              ...m,
              scope: member.id,
              expected: m.version,
              data: {
                ...m.data,
                text: m.data.learned!.previous!,
                learned: { ...m.data.learned!, previous: undefined },
              },
            })
          }
        />
      </div>
    </section>
  )
}

function SharedSoulCard({ search, category }: { search: string; category: string }) {
  const c = useApp()
  const { w, toast } = c
  const [draft, setDraft] = useState(w.common.soul)
  useEffect(() => {
    setDraft(w.common.soul)
  }, [w.common.soul])

  const q = search.trim().toLowerCase()
  const filtered = w.sharedMemories.filter(
    (m) =>
      (!q || m.data.text.toLowerCase().includes(q) || m.data.category.toLowerCase().includes(q)) &&
      (category === '全部' || m.data.category === category),
  )

  const saveCommon = async (patch: { soul?: string; enabled?: boolean }) => {
    const nextSoul = patch.soul !== undefined ? patch.soul.trim() : w.common.soul
    if (/sk-[a-z0-9_-]{12,}|密钥|密码|授权码|验证码/i.test(nextSoul)) {
      toast('请不要保存凭据或密钥')
      return
    }
    const ok = await w.rawCommit({
      id: 'common',
      scope: shared,
      kind: 'common',
      expected: w.commonVersion,
      data: { ...w.common, ...patch, soul: nextSoul },
    })
    if (ok && patch.soul !== undefined) toast('已保存团队共享灵魂')
  }

  return (
    <section className="soul-assistant-card" aria-label="团队共享记忆与灵魂">
      <div className="spread soul-card-head">
        <div className="soul-card-identity">
          <UsersRound size={22} />
          <div>
            <div className="soul-card-title">
              <strong>团队共享</strong>
              <Badge tone="blue">全助理可见</Badge>
            </div>
            <small className="subtext">所有助理共用的规则、偏好与事实记忆</small>
          </div>
        </div>
        <div className="row-buttons">
          <Switch
            label="启用共享灵魂"
            value={w.common.enabled}
            set={(enabled) => void saveCommon({ enabled })}
          />
          <button
            type="button"
            className="subtle small"
            onClick={() => c.editMemory(blankMemory, undefined, shared)}
          >
            <Plus size={14} />
            新建共享记忆
          </button>
        </div>
      </div>

      <div className="soul-editor-block">
        <small className="meta">共享灵魂设定</small>
        <textarea
          aria-label="共享灵魂设定"
          rows={3}
          maxLength={3000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="spread">
          <span className="subtext">{w.common.enabled ? '已启用并注入所有助理' : '已暂停注入'}</span>
          <button
            type="button"
            className="primary small"
            disabled={w.common.soul === draft.trim()}
            onClick={() => void saveCommon({ soul: draft })}
          >
            保存共享灵魂
          </button>
        </div>
      </div>

      <div className="soul-mem-section">
        <small className="meta">
          共享记忆 · {filtered.length} / {w.sharedMemories.length} 条
        </small>
        <SoulMemoryList
          memories={filtered}
          ownerScope={shared}
          allowShare={false}
          onEdit={(m) => c.editMemory(m.data, m.id, shared)}
          onToggle={(m, active) =>
            void w.rawCommit({ ...m, scope: shared, data: { ...m.data, active }, expected: m.version })
          }
          onDelete={(m) => void c.removeRow(m, '共享记忆已删除')}
          onRestore={(m) =>
            void w.rawCommit({
              ...m,
              scope: shared,
              expected: m.version,
              data: {
                ...m.data,
                text: m.data.learned!.previous!,
                learned: { ...m.data.learned!, previous: undefined },
              },
            })
          }
        />
      </div>
    </section>
  )
}

function SoulSettings() {
  const c = useApp()
  const { w } = c
  const [scopeFilter, setScopeFilter] = useState<string>('__all__')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('全部')
  const [inspect, setInspect] = useState('')
  const compact = c.chat.compact
  const number = compact?.count ?? 0

  const showShared = scopeFilter === '__all__' || scopeFilter === shared
  const visibleMembers =
    scopeFilter === '__all__'
      ? w.activePeople
      : scopeFilter === shared
        ? []
        : w.activePeople.filter((p) => p.id === scopeFilter)

  return (
    <div className="pref-body">
      <section className="pref-section">
        <div className="spread">
          <h3>全部助理的记忆与灵魂</h3>
          <Badge tone="purple">{w.activePeople.length} 位助理</Badge>
        </div>
        <p className="subtext">
          集中查看与修改每位助理以及团队共享的灵魂设定和记忆条目。资料文档请前往左侧「资料库」。
        </p>

        <div className="soul-scope-bar" role="tablist" aria-label="筛选助理">
          <button
            type="button"
            className={'soul-scope-pill' + (scopeFilter === '__all__' ? ' active' : '')}
            onClick={() => setScopeFilter('__all__')}
          >
            全部助理
          </button>
          {w.activePeople.map((p) => {
            const cnt = projectMember(w.all, p.id).memories.length
            return (
              <button
                type="button"
                key={p.id || '__main__'}
                className={'soul-scope-pill' + (scopeFilter === p.id ? ' active' : '')}
                onClick={() => setScopeFilter(p.id)}
              >
                <Face avatar={p.profile.avatar} size={16} />
                <span>{p.profile.name}</span>
                <small>{cnt}</small>
              </button>
            )
          })}
          <button
            type="button"
            className={'soul-scope-pill' + (scopeFilter === shared ? ' active' : '')}
            onClick={() => setScopeFilter(shared)}
          >
            <UsersRound size={14} />
            <span>团队共享</span>
            <small>{w.sharedMemories.length}</small>
          </button>
        </div>

        <div className="soul-filter-row">
          <label className="soul-search">
            <Search size={14} />
            <input
              aria-label="搜索记忆"
              placeholder="搜索灵魂或记忆…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="filter-chips">
            {['全部', ...memoryTypes].map((s) => (
              <button key={s} className={category === s ? 'active' : ''} onClick={() => setCategory(s)}>
                {s}
              </button>
            ))}
          </div>
        </div>

        <div className="soul-cards-grid">
          {showShared && <SharedSoulCard search={search} category={category} />}
          {visibleMembers.map((member) => (
            <AssistantSoulCard
              key={member.id || '__main__'}
              member={member}
              search={search}
              category={category}
            />
          ))}
        </div>
      </section>

      <section className="pref-section">
        <div className="spread">
          <h3>上下文压缩</h3>
          <Badge tone="green">自动</Badge>
        </div>
        <p className="subtext">
          长对话自动保留摘要、最近消息和与当前问题相关的原文，原始消息可随时回看。已整理 {number}{' '}
          条早期消息，无额外模型调用。
        </p>
        {compact && (
          <div>
            <button className="text-button" onClick={() => setInspect(inspect ? '' : 'yes')}>
              {inspect ? '收起摘要' : '查看上下文摘要'}
            </button>
            {inspect && <pre className="plain-preview">{compact.summary || '未找到需要压缩的文本'}</pre>}
          </div>
        )}
      </section>
    </div>
  )
}

function PersonalSettings() {
  const c = useApp()
  const { w, toast, profile, prefs, updatePrefs } = c
  const [name, setName] = useState(profile.nickname)
  const [theme, setTheme] = useState(loadTheme)
  useEffect(() => subscribeTheme(setTheme), [])
  const [thinkingView, setThinkingView] = useState<ThinkingViewPref>(loadThinkingView)
  useEffect(() => subscribeThinkingView(setThinkingView), [])
  const [pausePolicy, setPausePolicy] = useState<PausePolicy>(loadPausePolicy)
  useEffect(() => subscribePausePolicy(setPausePolicy), [])
  const [testingNotify, setTestingNotify] = useState(false)
  const [permission, setPermission] = useState(
    'Notification' in window ? Notification.permission : 'unsupported',
  )
  const sendModeOpts: { id: SendMode; label: string; desc: string }[] = [
    {
      id: 'queue',
      label: '排队发送',
      desc: '助理回复期间发送的新消息先进入队列，本轮结束后按顺序自动发出。',
    },
    {
      id: 'steer',
      label: '即时引导',
      desc: '助理回复期间发送的新消息会立即中止当前输出，并以新指令继续生成。',
    },
  ]
  const notifyOpts: { id: NotifyMode; label: string }[] = [
    { id: 'toast', label: '应用内提示' },
    { id: 'desktop', label: '系统桌面通知' },
    { id: 'sound', label: '提示音 + 提示' },
    { id: 'both', label: '桌面通知 + 提示音' },
    { id: 'silent', label: '静默关闭' },
  ]
  const selectNotifyMode = async (mode: NotifyMode) => {
    updatePrefs({ notifyMode: mode })
    if ((mode === 'desktop' || mode === 'both') && 'Notification' in window && Notification.permission === 'default') {
      try {
        setPermission(await Notification.requestPermission())
      } catch {}
    }
  }
  const activeSendDesc = sendModeOpts.find((o) => o.id === prefs.sendMode)?.desc ?? ''
  return (
    <div className="pref-body">
      <section className="pref-section">
        <h3>我的称呼</h3>
        <form
          className="nickname"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await w.saveProfile({ nickname: name.trim() })) toast('称呼已更新')
          }}
        >
          <Face avatar={profile.avatar} size={33} />
          <input
            aria-label="我的称呼"
            maxLength={20}
            placeholder={'希望' + profile.name + '怎么称呼你？'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="primary small" disabled={name.trim() === profile.nickname}>
            保存
          </button>
        </form>
      </section>
      <section className="pref-section">
        <h3>外观与字体</h3>
        <div className="pref-theme-bar">
          <div className="pref-seed-row" role="group" aria-label="色彩主题">
            {M3_SEEDS.map((s) => {
              const active = theme.seed === s.id
              return (
                <button
                  key={s.id}
                  type="button"
                  className={'pref-seed-btn' + (active ? ' active' : '')}
                  title={s.name}
                  aria-label={s.name}
                  aria-pressed={active}
                  onClick={() => applyTheme(s.id as M3Seed, theme.mode, theme.font)}
                >
                  <span
                    className="pref-seed-dot"
                    style={{
                      background: `linear-gradient(135deg, ${s.primary} 0%, ${s.primary} 56%, ${s.tertiary} 100%)`,
                    }}
                  >
                    {active && <Check size={12} strokeWidth={2.6} />}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="pref-mode-switch" role="group" aria-label="外观模式">
            {(
              [
                ['light', '浅色'],
                ['dark', '深色'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className={theme.mode === mode ? 'active' : ''}
                aria-pressed={theme.mode === mode}
                onClick={() => applyTheme(theme.seed, mode as M3Mode, theme.font)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="font-preset-grid" role="group" aria-label="界面字体预设">
          {UI_FONT_PRESETS.map((f) => {
            const active = theme.font === f.id
            return (
              <button
                key={f.id}
                type="button"
                className={'font-preset-card' + (active ? ' active' : '')}
                aria-pressed={active}
                onClick={() => applyTheme(theme.seed, theme.mode, f.id as UIFontPreset)}
              >
                <div className="font-preset-head">
                  <strong>{f.name}</strong>
                  {active && <Check size={14} strokeWidth={2.4} />}
                </div>
                <span className="font-preset-sample" style={{ fontFamily: f.stack }}>
                  {f.sample}
                </span>
                <small>{f.desc}</small>
              </button>
            )
          })}
        </div>
        <p className="subtext">
          Python / Shell 指令与 Markdown 代码块自动使用 Cascadia Code / Consolas 等宽字体并自动换行。
        </p>
        <RowOption
          label="思考过程默认视图"
          desc="自动推荐模式会在调用工具时使用流程图，纯推理分析时使用思维导图；单条消息内仍可随时切换。"
        >
          <select
            aria-label="思考过程默认视图"
            value={thinkingView}
            onChange={(e) => setThinkingView(saveThinkingView(e.target.value as ThinkingViewPref))}
          >
            <option value="auto">自动推荐（推荐）</option>
            <option value="flow">流程图</option>
            <option value="mindmap">思维导图</option>
            <option value="text">原始文本</option>
          </select>
        </RowOption>
        <RowOption
          label="关键决策点自动暂停"
          desc="在首次写入/修改文件、执行系统命令或出现工具异常时自动暂停，等待你的反馈后再决定继续、重启或放弃。"
        >
          <select
            aria-label="关键决策点自动暂停"
            value={pausePolicy.mode}
            onChange={(e) => setPausePolicy(savePausePolicy({ mode: e.target.value as AutoPauseMode }))}
          >
            <option value="key_decisions">关键决策点自动暂停（推荐）</option>
            <option value="every_step">每步自动暂停</option>
            <option value="manual">仅手动暂停</option>
          </select>
        </RowOption>
        {pausePolicy.mode === 'key_decisions' && (
          <RowOption
            label="长程阶段检查点"
            desc="连续调用多次工具后自动停顿一次，方便检查进度并及时纠偏。"
          >
            <select
              aria-label="长程阶段检查点"
              value={String(pausePolicy.milestoneSteps)}
              onChange={(e) => setPausePolicy(savePausePolicy({ milestoneSteps: Number(e.target.value) }))}
            >
              <option value="4">每 4 次工具</option>
              <option value="6">每 6 次工具</option>
              <option value="10">每 10 次工具</option>
              <option value="0">关闭阶段检查点</option>
            </select>
          </RowOption>
        )}
      </section>
      <section className="pref-section">
        <h3>消息发送方式</h3>
        <div className="initiative-options" role="group" aria-label="消息发送方式">
          {sendModeOpts.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={prefs.sendMode === opt.id}
              onClick={() => {
                updatePrefs({ sendMode: opt.id })
                toast(opt.id === 'steer' ? '已切换为即时引导' : '已切换为排队发送')
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <p className="subtext">{activeSendDesc}</p>
      </section>
      <section className="pref-section">
        <div className="spread">
          <h3>任务完成通知形式</h3>
          <button
            type="button"
            className="subtle small"
            disabled={testingNotify}
            onClick={async () => {
              if (prefs.notifyMode === 'silent') {
                toast('当前为静默关闭模式，不会触发任务通知')
                return
              }
              setTestingNotify(true)
              try {
                await deliverTaskNotification({
                  mode: prefs.notifyMode,
                  title: '灵核 · 测试通知',
                  body: '任务完成后将按当前选中的方式提醒你。',
                  toast,
                  nativeNotify: (title, body, silent) =>
                    sendSystemNotification(title, body, silent)
                      .then((r) => !!r.ok)
                      .catch(() => false),
                })
              } finally {
                setTestingNotify(false)
              }
            }}
          >
            {testingNotify ? '发送中…' : '发送测试通知'}
          </button>
        </div>
        <div className="notify-options" role="group" aria-label="任务完成通知形式">
          {notifyOpts.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={prefs.notifyMode === opt.id ? 'active' : ''}
              aria-pressed={prefs.notifyMode === opt.id}
              onClick={() => void selectNotifyMode(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <p className="subtext">
          应用于后台任务完成/失败、长对话工具执行完毕以及日程到点提醒。本地 Windows
          桌面通知由本地后端直接调用系统通知中心发送，不再受浏览器权限拦截。
          {(prefs.notifyMode === 'desktop' || prefs.notifyMode === 'both') &&
            permission === 'denied' &&
            '（如后端通道失败且浏览器已禁止通知，将自动降级为应用内提示。）'}
        </p>
      </section>
      <section className="pref-section">
        <h3>主动性</h3>
        <div className="initiative-options" role="group" aria-label="主动性">
          {(
            [
              ['quiet', '按需'],
              ['normal', '适中'],
              ['high', '主动'],
            ] as const
          ).map(([k, title]) => (
            <button
              key={k}
              aria-pressed={profile.initiative === k}
              onClick={() => void w.saveProfile({ initiative: k })}
            >
              {title}
            </button>
          ))}
        </div>
        <p className="subtext">
          {!profile.agent
            ? '智能执行已关闭。开启后将按所选级别处理。'
            : profile.initiative === 'high'
              ? '我会直接处理明确的简报、附件整理、公开网页和调研请求。白天会留意时间冲突、临近安排和未完成的事。'
              : profile.initiative === 'normal'
                ? '我会反馈任务进度、提醒日程冲突。多步任务开始前会先和你确认。'
                : '你交代时我再帮忙，保留你明确设置的提醒和定时任务。'}
        </p>
        {profile.initiative !== 'quiet' && profile.agent && (
          <small className="subtext">
            主动提醒时段为当地 08:00 到 22:00，每天最多 4
            条日程建议。主动检查在本机完成，不消耗模型用量。
          </small>
        )}
        {profile.agent && profile.initiative === 'high' && (
          <small className="subtext">
            主动发起的公开调研和模型分析会使用已连接的
            模型服务商。涉及对外发送、移动文件或更改已有日程时，仍会等你确认。
          </small>
        )}
      </section>
      <section className="pref-section">
        <h3>对话与个性化</h3>
        <RowOption label="参考近期日程" desc="使用相关日程的时间和标题来回答问题。">
          <Switch
            label="参考近期日程"
            value={profile.agenda}
            set={(agenda) => void w.saveProfile({ agenda })}
          />
        </RowOption>
        <RowOption label="自动朗读回复" desc="使用系统或浏览器提供的语音。">
          <Switch
            label="自动朗读回复"
            value={profile.voice}
            set={(voice) => {
              if (!voice && 'speechSynthesis' in window) speechSynthesis.cancel()
              void w.saveProfile({ voice })
            }}
          />
        </RowOption>
        <p className="subtext">智能执行中的工具权限按任务单独选择。</p>
      </section>
      <section className="pref-section">
        <h3>提醒与快捷键</h3>
        {w.status?.mode === 'desktop' ? (
          <>
            <RowOption label="系统通知" desc="关闭窗口后灵核留在托盘，右键托盘图标可完全退出。">
              <button
                className="subtle small"
                disabled={testingNotify}
                onClick={async () => {
                  setTestingNotify(true)
                  try {
                    await desktop('test-notification')
                  } catch (e) {
                    toast(e instanceof Error ? e.message : '未能发送通知')
                  } finally {
                    setTestingNotify(false)
                  }
                }}
              >
                发送测试
              </button>
            </RowOption>
            <RowOption
              label="唤起灵核"
              desc={w.status.hotkey ? '灵核在托盘运行时也可使用。' : '全局快捷键被其他应用占用。'}
            >
              <kbd>Ctrl Shift Space</kbd>
            </RowOption>
          </>
        ) : (
          <RowOption
            label="浏览器日程提醒"
            desc={
              permission === 'denied'
                ? '系统已禁止通知，请在站点权限中设置。'
                : '保持页面打开才能收到浏览器提醒。'
            }
          >
            <button
              disabled={permission !== 'default'}
              className="subtle small"
              onClick={async () => {
                try {
                  setPermission(await Notification.requestPermission())
                } catch {
                  toast('浏览器不支持系统通知')
                }
              }}
            >
              {permission === 'granted'
                ? '已开启'
                : permission === 'denied'
                  ? '已禁止'
                  : permission === 'unsupported'
                    ? '不可用'
                    : '允许通知'}
            </button>
          </RowOption>
        )}
        <RowOption label="全局搜索">
          <kbd>Ctrl K</kbd>
        </RowOption>
        <RowOption label="消息换行">
          <kbd>Shift Enter</kbd>
        </RowOption>
      </section>
    </div>
  )
}

type SSHHostEntry = {
  id: string
  name: string
  host: string
  port: number
  username: string
  authType: 'key' | 'password'
  keyPath: string
  hasPassword: boolean
  hasPrivateKey: boolean
  hasPassphrase: boolean
  defaultDir: string
  notes: string
  enabled: boolean
}

function SSHSettings() {
  const { toast } = useApp()
  const [hosts, setHosts] = useState<SSHHostEntry[]>([])
  const [editing, setEditing] = useState<{
    id: string
    name: string
    host: string
    port: number
    username: string
    authType: 'key' | 'password'
    keyPath: string
    privateKey: string
    passphrase: string
    password: string
    defaultDir: string
    notes: string
    enabled: boolean
    isNew: boolean
    hasPassword: boolean
    hasPrivateKey: boolean
    hasPassphrase: boolean
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; message: string; system?: string; fingerprint?: string }>>({})
  const [err, setErr] = useState('')

  const reload = async () => {
    try {
      const r = await sshOp<{ hosts: SSHHostEntry[] }>({ op: 'list' })
      setHosts(r.hosts || [])
    } catch (e) {
      setErr(e instanceof Error ? e.message : '读取 SSH 服务器失败')
    }
  }
  useEffect(() => {
    void reload()
  }, [])

  const startNew = () => {
    setErr('')
    setEditing({
      id: '',
      name: '',
      host: '',
      port: 22,
      username: 'root',
      authType: 'key',
      keyPath: '~/.ssh/id_ed25519',
      privateKey: '',
      passphrase: '',
      password: '',
      defaultDir: '',
      notes: '',
      enabled: true,
      isNew: true,
      hasPassword: false,
      hasPrivateKey: false,
      hasPassphrase: false,
    })
  }

  const startEdit = (h: SSHHostEntry) => {
    setErr('')
    setEditing({
      ...h,
      privateKey: '',
      passphrase: '',
      password: '',
      isNew: false,
    })
  }

  const saveHost = async () => {
    if (!editing) return
    setBusy(true)
    setErr('')
    try {
      const r = await sshOp<{ hosts: SSHHostEntry[] }>({
        op: 'upsert',
        host: {
          id: editing.id.trim(),
          name: editing.name.trim() || editing.host.trim(),
          host: editing.host.trim(),
          port: Number(editing.port) || 22,
          username: editing.username.trim(),
          authType: editing.authType,
          keyPath: editing.keyPath.trim(),
          privateKey: editing.privateKey,
          passphrase: editing.passphrase,
          password: editing.password,
          defaultDir: editing.defaultDir.trim(),
          notes: editing.notes.trim(),
          enabled: editing.enabled,
        },
      })
      setHosts(r.hosts || [])
      setEditing(null)
      toast('SSH 服务器已加密保存')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const testConn = async (payload: Record<string, unknown>, key: string) => {
    setBusy(true)
    setErr('')
    try {
      const res = await sshOp<{ ok: boolean; message: string; system?: string; fingerprint?: string }>({
        op: 'test',
        host: payload,
      })
      setTestResult((prev) => ({ ...prev, [key]: res }))
      toast(res.ok ? res.message : res.message || '连接失败')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '测试失败')
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (h: SSHHostEntry, enabled: boolean) => {
    try {
      const r = await sshOp<{ hosts: SSHHostEntry[] }>({ op: 'toggle', id: h.id, enabled })
      setHosts(r.hosts || [])
    } catch (e) {
      setErr(e instanceof Error ? e.message : '切换失败')
    }
  }

  const remove = async (id: string) => {
    try {
      const r = await sshOp<{ hosts: SSHHostEntry[] }>({ op: 'remove', id })
      setHosts(r.hosts || [])
      toast('已移除 SSH 服务器')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除失败')
    }
  }

  const resetFp = async (id: string) => {
    try {
      const r = await sshOp<{ ok: boolean; removed: boolean }>({ op: 'reset_host_key', id })
      toast(r.removed ? '已重置主机指纹，下次连接将重新信任' : '未找到已保存的主机指纹')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '重置指纹失败')
    }
  }

  return (
    <div className="pref-body">
      <section className="pref-section">
        <div className="spread">
          <h3>SSH 远程服务器</h3>
          <button className="primary small" onClick={startNew}>
            添加服务器
          </button>
        </div>
        <p className="subtext">
          本地 Agent 可通过 SSH/SFTP 连接任意远程 Linux 主机，并与本地文件、终端、Python、联网检索、Skills 与 MCP 协同工作。
        </p>
        <div className="hint">
          <Lock size={16} />
          <span>
            密码与私钥经系统加密（Windows DPAPI / AES-GCM）存于本机，绝不会发送给模型。远程列目录与读文件自动执行；执行命令、写文件、上传下载均走分级审批，高危命令标红警示。
          </span>
        </div>

        {editing && (
          <div className="skill-card" style={{ marginTop: 10 }}>
            <div className="spread">
              <strong>{editing.isNew ? '新增 SSH 服务器' : `编辑 ${editing.name || editing.id}`}</strong>
              <button className="bare small" onClick={() => setEditing(null)}>
                取消
              </button>
            </div>
            <Field name="服务器 ID（英文/数字/连字符，供 Agent 调用）">
              <input
                disabled={!editing.isNew}
                value={editing.id}
                onChange={(e) => setEditing({ ...editing, id: e.target.value })}
                placeholder="lab-gpu"
              />
            </Field>
            <Field name="显示名称">
              <input
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="实验室 GPU 服务器"
              />
            </Field>
            <div className="row-buttons">
              <div style={{ flex: 2 }}>
                <Field name="主机地址（IP 或域名）">
                  <input
                    value={editing.host}
                    onChange={(e) => setEditing({ ...editing, host: e.target.value })}
                    placeholder="192.168.1.50"
                  />
                </Field>
              </div>
              <div style={{ flex: 1 }}>
                <Field name="端口">
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={editing.port}
                    onChange={(e) => setEditing({ ...editing, port: Number(e.target.value) || 22 })}
                  />
                </Field>
              </div>
            </div>
            <Field name="用户名">
              <input
                value={editing.username}
                onChange={(e) => setEditing({ ...editing, username: e.target.value })}
                placeholder="ubuntu"
              />
            </Field>
            <Field name="认证方式">
              <select
                value={editing.authType}
                onChange={(e) => setEditing({ ...editing, authType: e.target.value as 'key' | 'password' })}
              >
                <option value="key">SSH 私钥认证（推荐）</option>
                <option value="password">密码认证</option>
              </select>
            </Field>
            {editing.authType === 'key' ? (
              <>
                <Field name="本机私钥文件路径（留空则尝试系统默认密钥/SSH Agent）">
                  <input
                    value={editing.keyPath}
                    onChange={(e) => setEditing({ ...editing, keyPath: e.target.value })}
                    placeholder="~/.ssh/id_ed25519"
                  />
                </Field>
                <Field name={editing.hasPrivateKey ? '内联私钥（已保存，留空保留）' : '内联私钥（可选，与路径二选一）'}>
                  <textarea
                    rows={3}
                    value={editing.privateKey}
                    onChange={(e) => setEditing({ ...editing, privateKey: e.target.value })}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  />
                </Field>
                <Field name={editing.hasPassphrase ? '私钥口令（已保存，留空保留）' : '私钥口令（可选）'}>
                  <input
                    type="password"
                    autoComplete="off"
                    value={editing.passphrase}
                    onChange={(e) => setEditing({ ...editing, passphrase: e.target.value })}
                    placeholder="若私钥无密码可留空"
                  />
                </Field>
              </>
            ) : (
              <Field name={editing.hasPassword ? 'SSH 密码（已保存，留空保留）' : 'SSH 密码'}>
                <input
                  type="password"
                  autoComplete="off"
                  value={editing.password}
                  onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                  placeholder="输入登录密码"
                />
              </Field>
            )}
            <Field name="默认远程目录（可选）">
              <input
                value={editing.defaultDir}
                onChange={(e) => setEditing({ ...editing, defaultDir: e.target.value })}
                placeholder="/home/ubuntu/projects"
              />
            </Field>
            <Field name="用途说明（可选，供 Agent 识别机器用途）">
              <input
                value={editing.notes}
                onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                placeholder="如 训练节点 / Nginx 反向代理 / 测试环境"
              />
            </Field>
            {testResult['draft'] && (
              <p className={testResult['draft'].ok ? 'subtext' : 'error'}>
                {testResult['draft'].message}
                {testResult['draft'].system ? ` · ${testResult['draft'].system}` : ''}
                {testResult['draft'].fingerprint ? ` · ${testResult['draft'].fingerprint}` : ''}
              </p>
            )}
            <div className="row-buttons" style={{ justifyContent: 'flex-end' }}>
              <button
                className="subtle small"
                disabled={busy || !editing.host.trim() || !editing.username.trim()}
                onClick={() => void testConn({ ...editing }, 'draft')}
              >
                {busy ? <Spinner /> : '测试连接'}
              </button>
              <button
                className="primary small"
                disabled={busy || !editing.id.trim() || !editing.host.trim() || !editing.username.trim()}
                onClick={() => void saveHost()}
              >
                保存服务器
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
          {hosts.map((h) => {
            const tr = testResult[h.id]
            return (
              <div className="skill-card" key={h.id}>
                <div className="spread">
                  <div>
                    <strong>{h.name}</strong>{' '}
                    <small style={{ color: 'var(--muted)' }}>
                      ({h.id}) · {h.username}@{h.host}:{h.port}
                    </small>
                  </div>
                  <Switch label={`启用 ${h.name}`} value={h.enabled} set={(v) => void toggle(h, v)} />
                </div>
                <div className="row-buttons" style={{ flexWrap: 'wrap' }}>
                  <Badge tone={h.authType === 'key' ? 'green' : 'gray'}>
                    {h.authType === 'key' ? '私钥认证' : '密码认证'}
                  </Badge>
                  {h.defaultDir && <Badge tone="gray">{h.defaultDir}</Badge>}
                  {h.notes && <small style={{ color: 'var(--muted)' }}>{h.notes}</small>}
                </div>
                {tr && (
                  <p className={tr.ok ? 'subtext' : 'error'} style={{ margin: 0 }}>
                    {tr.message}
                    {tr.system ? ` · ${tr.system}` : ''}
                    {tr.fingerprint ? ` · ${tr.fingerprint}` : ''}
                  </p>
                )}
                <div className="row-buttons">
                  <button className="subtle small" disabled={busy} onClick={() => void testConn({ id: h.id }, h.id)}>
                    测试连接
                  </button>
                  <button className="bare small" onClick={() => startEdit(h)}>
                    编辑
                  </button>
                  <button className="bare small" onClick={() => void resetFp(h.id)}>
                    重置指纹
                  </button>
                  <button className="bare small danger-text" onClick={() => void remove(h.id)}>
                    删除
                  </button>
                </div>
              </div>
            )
          })}
          {!hosts.length && !editing && (
            <p className="subtext">暂未配置 SSH 服务器。点击「添加服务器」即可接入远程 Linux 主机。</p>
          )}
        </div>
        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}
      </section>
    </div>
  )
}

function DataSettings() {
  const c = useApp()
  const { w, toast } = c
  const ref = useRef<HTMLInputElement>(null)
  const [restore, setRestore] = useState<Edit[]>([])
  const [busy, setBusy] = useState(false)
  const backup = () => {
    download(
      '灵核-备份-' + dateKey() + '.json',
      JSON.stringify(exportCompany(w.all)),
      'application/json',
    )
  }
  const onFile = async (file?: File) => {
    setRestore([])
    if (!file) return
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error('文件超过 50 MB')
      const data = JSON.parse(await file.text())
      const items = prepareRestore(data, w.all)
      setRestore(items)
      if (!items.length) toast('没有可以新增的记录。')
    } catch (e) {
      toast(e instanceof Error ? e.message : '备份格式有误')
    }
  }
  const runRestore = async () => {
    setBusy(true)
    let batch: Edit[] = []
    let n = 0
    try {
      for (const edit of restore) {
        const size = new Blob([JSON.stringify(edit)]).size
        if (n + size > 8 * 1024 * 1024 || batch.length >= 500) {
          if (!(await w.rawCommit(...batch))) return
          batch = []
          n = 0
        }
        n += size
        batch.push(edit)
      }
      if (await w.rawCommit(...batch)) toast('已恢复 ' + restore.length + ' 条记录')
    } finally {
      setBusy(false)
      setRestore([])
    }
  }
  return (
    <div className="pref-body">
      <section className="pref-section">
        <h3>个人记录</h3>
        <p className="subtext">
          备份包括对话、待办、记忆、资料库、偏好和收藏。文件包含私人数据，请妥善保管。密钥、配对令牌和任务中心记录不包含在内。
        </p>
        <RowOption label="保存个人记录" desc="导出所有助理、群组和共享空间的记录。请妥善保管。">
          <button className="subtle small" onClick={backup}>
            <Download />
            导出
          </button>
        </RowOption>
        <RowOption label="从备份恢复" desc="只添加缺失项，不覆盖当前内容。">
          <button className="subtle small" onClick={() => ref.current?.click()}>
            <Upload />
            选择备份
          </button>
        </RowOption>
        <input
          hidden
          ref={ref}
          type="file"
          accept=".json"
          onChange={(e) => {
            void onFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        {!!restore.length && (
          <div className="hint vertical">
            <p>准备添加 {restore.length} 条记录。若有新资料监听任务，恢复资料也会触发处理。</p>
            <div className="row-buttons">
              <button className="bare small" disabled={busy} onClick={() => setRestore([])}>
                取消
              </button>
              <button className="soft-blue small" disabled={busy} onClick={() => void runRestore()}>
                {busy ? <Spinner /> : '确认恢复'}
              </button>
            </div>
          </div>
        )}
        <RowOption label="导出日历" desc="将有日期的未完成事项保存为 ICS。">
          <button
            className="subtle small"
            disabled={!w.tasks.some((t) => t.data.date && !t.data.done)}
            onClick={() => download('灵核日程.ics', buildICS(w.tasks), 'text/calendar;charset=utf-8')}
          >
            <Download />
            导出
          </button>
        </RowOption>
        {w.status?.mode === 'desktop' && (
          <RowOption label="本机工作文件夹" desc="本机 Agent 仅在此文件夹内整理和读取授权的文档。">
            <button className="subtle small" onClick={() => void desktop('folder', w.scope)}>
              <FolderOpen />
              打开
            </button>
          </RowOption>
        )}
        {w.status?.mode === 'server' && (
          <button className="subtle" onClick={w.logout}>
            <LogOut />
            退出此设备
          </button>
        )}
      </section>
      <section className="pref-section">
        <h3>关于灵核</h3>
        <p className="subtext">灵核 {w.status?.version}</p>
        <button className="text-button" onClick={c.guide}>
          查看使用指南
        </button>
      </section>
    </div>
  )
}
type VoiceCfgState = {
  mode: 'local' | 'cloud_stt' | 'live'
  language: 'auto' | 'zh' | 'en'
  sttProvider: string
  sttBaseUrl: string
  sttModel: string
  hasSttKey: boolean
  liveProvider: string
  liveModel: string
  hasLiveKey: boolean
  hasLiveKeyOverride: boolean
  shareScreenInLive: boolean
  whoHears: string
  sttPresets: Record<string, { label: string; baseUrl: string; model: string }>
  livePresets: Record<string, { label: string; models: string[]; defaultModel: string; rate: number }>
}

type DesktopCfgState = {
  enabled: boolean
  reviewMode: 'matters' | 'all' | 'never'
  shareControls: boolean
  maxImageSide: number
  supported: boolean
  memoryCount: number
}

type DesktopMemEntry = {
  name: string
  effective: number
  avoid: number
  patterns: string[]
}

type PluginMeta = {
  id: string
  name: string
  version: string
  description: string
  enabled: boolean
  allowProactiveVoice?: boolean
  allowProactiveDesktop?: boolean
  preferNativeCli?: boolean
  nativeCliAvailable?: boolean
  alwaysApply?: boolean
  voiceStyle?: 'balanced' | 'strict' | 'casual'
  tools: string[]
}

type CodeGraphStatus = {
  root: string
  files: number
  symbols: number
  edges: number
  staleFiles: number
  nativeCliAvailable: boolean
  nativeIndexPresent: boolean
  languages?: Record<string, number>
}

function VoiceControlSettings() {
  const c = useApp()
  const [pluginList, setPluginList] = useState<PluginMeta[]>([])
  const [cgStatus, setCgStatus] = useState<CodeGraphStatus | null>(null)
  const [cgBusy, setCgBusy] = useState(false)
  const [vCfg, setVCfg] = useState<VoiceCfgState | null>(null)
  const [dCfg, setDCfg] = useState<DesktopCfgState | null>(null)
  const [mem, setMem] = useState<DesktopMemEntry[]>([])
  const [sttKey, setSttKey] = useState('')
  const [liveKey, setLiveKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [preview, setPreview] = useState<{
    foregroundApp?: string
    width?: number
    height?: number
    controlCount?: number
    previewDataUrl?: string
  } | null>(null)
  const [err, setErr] = useState('')

  const plugin = pluginList.find((p) => p.id === 'desktop-voice') || null
  const cgPlugin = pluginList.find((p) => p.id === 'codegraph') || null
  const humPlugin = pluginList.find((p) => p.id === 'humanizer') || null

  const load = async () => {
    try {
      const [pl, vc, dc, ml, cg] = await Promise.all([
        pluginOp<{ plugins?: PluginMeta[] }>({ op: 'list' }),
        voiceOp<VoiceCfgState>({ op: 'status' }),
        desktopOp<DesktopCfgState>({ op: 'status' }),
        desktopOp<{ entries: DesktopMemEntry[] }>({ op: 'memory_list' }),
        codegraphOp<CodeGraphStatus>({ op: 'status' }).catch(() => null),
      ])
      setPluginList(pl.plugins || [])
      setCgStatus(cg)
      setVCfg(vc)
      setDCfg(dc)
      setMem(ml.entries || [])
      setErr('')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载插件与语音配置失败')
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const savePluginById = async (id: string, patch: Record<string, unknown>, msg = '插件配置已保存') => {
    setBusy(true)
    setErr('')
    try {
      const res = await pluginOp<{ plugin?: PluginMeta; plugins?: PluginMeta[] }>({ op: 'update', id, patch })
      if (res.plugins) setPluginList(res.plugins)
      else if (res.plugin) {
        setPluginList((prev) => prev.map((p) => (p.id === id ? res.plugin! : p)))
      }
      if (id === 'desktop-voice' && res.plugin && 'enabled' in patch) {
        setDCfg((prev) => (prev ? { ...prev, enabled: res.plugin!.enabled } : prev))
      }
      await c.refreshPlugins()
      c.toast(msg)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存插件配置失败')
    } finally {
      setBusy(false)
    }
  }

  const savePlugin = (patch: Record<string, unknown>, msg = '插件配置已保存') =>
    savePluginById('desktop-voice', patch, msg)

  const rebuildCodeGraph = async () => {
    setCgBusy(true)
    setErr('')
    try {
      const res = await codegraphOp<CodeGraphStatus>({ op: 'index', force: true })
      setCgStatus(res)
      c.toast(`代码图谱索引完成：${res.files} 文件 / ${res.symbols} 符号`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '重建代码图谱索引失败')
    } finally {
      setCgBusy(false)
    }
  }

  const toggleAssistantMount = async (member: Member, pluginId: string, label: string, next: boolean) => {
    const nextPlugins = { ...(member.profile.plugins ?? {}), [pluginId]: next }
    if (await c.w.saveProfileFor(member.id, { plugins: nextPlugins })) {
      c.toast(`已为「${member.profile.name}」${next ? '挂载' : '卸载'}${label}`)
    }
  }

  const saveVoice = async (patch: Record<string, unknown>, msg = '语音配置已保存') => {
    setBusy(true)
    setErr('')
    try {
      const next = await voiceOp<VoiceCfgState>({ op: 'config', config: patch })
      setVCfg(next)
      if (patch.sttApiKey || patch.clearSttKey) setSttKey('')
      if (patch.liveApiKey || patch.clearLiveKey) setLiveKey('')
      c.toast(msg)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存语音配置失败')
    } finally {
      setBusy(false)
    }
  }

  const saveDesktop = async (patch: Record<string, unknown>, msg = '桌面操控配置已保存') => {
    setBusy(true)
    setErr('')
    try {
      const next = await desktopOp<DesktopCfgState>({ op: 'config', config: patch })
      setDCfg((prev) => ({ ...(prev || next), ...next }))
      c.toast(msg)
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存桌面配置失败')
    } finally {
      setBusy(false)
    }
  }

  const runObserveTest = async () => {
    setTesting(true)
    setErr('')
    try {
      const res = await desktopOp<{
        foregroundApp?: string
        screen?: { width?: number; height?: number }
        controlCount?: number
        previewDataUrl?: string
      }>({ op: 'test', returnPreview: true })
      setPreview({
        foregroundApp: res.foregroundApp || '未知',
        width: res.screen?.width,
        height: res.screen?.height,
        controlCount: res.controlCount ?? 0,
        previewDataUrl: res.previewDataUrl,
      })
      c.toast('截屏与控件识别测试完成')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '截屏与控件识别失败')
    } finally {
      setTesting(false)
    }
  }

  const clearMem = async () => {
    try {
      await desktopOp({ op: 'memory_clear' })
      setMem([])
      c.toast('已清空桌面操作记忆')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '清空记忆失败')
    }
  }

  if (!vCfg || !dCfg) {
    return (
      <div className="pref-body">
        <p className="subtext">{err || '正在读取语音与操控配置...'}</p>
      </div>
    )
  }

  const livePreset = vCfg.livePresets[vCfg.liveProvider]

  return (
    <div className="pref-body">
      <section className="pref-section">
        <h3>内置插件：电脑操作与实时语音 (desktop-voice)</h3>
        {plugin && (
          <div className="voice-plugin-card">
            <div className="spread" style={{ gap: 10 }}>
              <div>
                <strong>
                  {plugin.name} <small className="subtext">v{plugin.version}</small>
                </strong>
                <p className="subtext" style={{ margin: '4px 0 0' }}>
                  {plugin.description}
                </p>
              </div>
              <Switch
                value={plugin.enabled}
                label="启用内置插件"
                set={(val) => void savePlugin({ enabled: val })}
              />
            </div>
            <RowOption
              label="允许助理主动唤起实时语音"
              desc="开启后，任何已挂载此插件的助理可根据用户需求直接调用 voice_realtime_start。"
            >
              <Switch
                value={!!plugin.allowProactiveVoice}
                label="允许主动唤起实时语音"
                disabled={busy || !plugin.enabled}
                set={(val) => void savePlugin({ allowProactiveVoice: val })}
              />
            </RowOption>
            <RowOption
              label="允许助理主动操作电脑"
              desc="开启后，任何已挂载此插件的助理可调用 desktop_observe / desktop（仍遵循下方确认策略）。"
            >
              <Switch
                value={!!plugin.allowProactiveDesktop}
                label="允许主动操作电脑"
                disabled={busy || !plugin.enabled}
                set={(val) => void savePlugin({ allowProactiveDesktop: val })}
              />
            </RowOption>
            <div className="voice-assistant-mounts">
              <small className="meta">按助理挂载（可在单个会话的「+」菜单中临时覆盖）</small>
              {c.w.activePeople.map((m) => {
                const mounted = m.profile.plugins?.['desktop-voice'] !== false
                return (
                  <div className="voice-memory-row" key={m.id}>
                    <div className="soul-card-identity">
                      <Face avatar={m.profile.avatar} size={22} />
                      <strong>{m.profile.name}</strong>
                      <Badge tone="gray">{c.w.projectName(m.profile.projectId)}</Badge>
                    </div>
                    <Switch
                      value={mounted}
                      label={`为 ${m.profile.name} 挂载插件`}
                      disabled={!plugin.enabled}
                      set={(val) => void toggleAssistantMount(m, 'desktop-voice', '电脑与实时语音插件', val)}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </section>

      <section className="pref-section">
        <h3>内置插件：代码图谱 (codegraph)</h3>
        {cgPlugin && (
          <div className="voice-plugin-card">
            <div className="spread" style={{ gap: 10 }}>
              <div>
                <strong>
                  {cgPlugin.name} <small className="subtext">v{cgPlugin.version}</small>
                </strong>
                <p className="subtext" style={{ margin: '4px 0 0' }}>
                  {cgPlugin.description}
                </p>
              </div>
              <Switch
                value={cgPlugin.enabled}
                label="启用代码图谱插件"
                set={(val) => void savePluginById('codegraph', { enabled: val })}
              />
            </div>
            <RowOption
              label="优先使用原生 codegraph CLI"
              desc={
                cgPlugin.nativeCliAvailable
                  ? '已检测到本机 codegraph CLI；目标目录存在 .codegraph/ 时自动加速，否则回退内置 SQLite AST 图谱。'
                  : '未检测到本机 codegraph CLI，默认使用内置 SQLite AST 图谱。'
              }
            >
              <Switch
                value={!!cgPlugin.preferNativeCli}
                label="优先使用原生 codegraph CLI"
                disabled={busy || !cgPlugin.enabled}
                set={(val) => void savePluginById('codegraph', { preferNativeCli: val })}
              />
            </RowOption>
            <div className="spread" style={{ gap: 10, paddingTop: 6 }}>
              <small className="subtext">
                {cgStatus
                  ? `已索引 ${cgStatus.files} 文件 · ${cgStatus.symbols} 符号 · ${cgStatus.edges} 调用边` +
                    (cgStatus.staleFiles > 0 ? `（${cgStatus.staleFiles} 个待更新）` : '')
                  : '尚未加载索引状态'}
              </small>
              <button
                type="button"
                className="subtle small"
                disabled={cgBusy || !cgPlugin.enabled}
                onClick={() => void rebuildCodeGraph()}
              >
                <RefreshCw size={14} />
                {cgBusy ? '正在索引…' : '重建代码图谱索引'}
              </button>
            </div>
            <div className="voice-assistant-mounts">
              <small className="meta">按助理挂载</small>
              {c.w.activePeople.map((m) => {
                const mounted = m.profile.plugins?.codegraph !== false
                return (
                  <div className="voice-memory-row" key={'cg-' + m.id}>
                    <div className="soul-card-identity">
                      <Face avatar={m.profile.avatar} size={22} />
                      <strong>{m.profile.name}</strong>
                      <Badge tone="gray">{c.w.projectName(m.profile.projectId)}</Badge>
                    </div>
                    <Switch
                      value={mounted}
                      label={`为 ${m.profile.name} 挂载代码图谱插件`}
                      disabled={!cgPlugin.enabled}
                      set={(val) => void toggleAssistantMount(m, 'codegraph', '代码图谱插件', val)}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </section>

      <section className="pref-section">
        <h3>内置插件：说人话 (humanizer)</h3>
        {humPlugin && (
          <div className="voice-plugin-card">
            <div className="spread" style={{ gap: 10 }}>
              <div>
                <strong>
                  {humPlugin.name} <small className="subtext">v{humPlugin.version}</small>
                </strong>
                <p className="subtext" style={{ margin: '4px 0 0' }}>
                  {humPlugin.description}
                </p>
              </div>
              <Switch
                value={humPlugin.enabled}
                label="启用说人话插件"
                set={(val) => void savePluginById('humanizer', { enabled: val })}
              />
            </div>
            <RowOption
              label="所有回复默认应用自然表达"
              desc="开启后，包括「仅问答」在内的所有回复都会避免套话、空话、破折号堆叠和机械列表。"
            >
              <Switch
                value={!!humPlugin.alwaysApply}
                label="所有回复默认应用自然表达"
                disabled={busy || !humPlugin.enabled}
                set={(val) => void savePluginById('humanizer', { alwaysApply: val })}
              />
            </RowOption>
            <RowOption label="表达风格" desc="根据使用场景调整助理说话的克制程度。">
              <select
                value={humPlugin.voiceStyle || 'balanced'}
                disabled={busy || !humPlugin.enabled}
                onChange={(e) => void savePluginById('humanizer', { voiceStyle: e.target.value })}
              >
                <option value="balanced">平衡自然</option>
                <option value="strict">极简严谨</option>
                <option value="casual">轻松口语</option>
              </select>
            </RowOption>
            <div className="voice-assistant-mounts">
              <small className="meta">按助理挂载</small>
              {c.w.activePeople.map((m) => {
                const mounted = m.profile.plugins?.humanizer !== false
                return (
                  <div className="voice-memory-row" key={'hum-' + m.id}>
                    <div className="soul-card-identity">
                      <Face avatar={m.profile.avatar} size={22} />
                      <strong>{m.profile.name}</strong>
                      <Badge tone="gray">{c.w.projectName(m.profile.projectId)}</Badge>
                    </div>
                    <Switch
                      value={mounted}
                      label={`为 ${m.profile.name} 挂载说人话插件`}
                      disabled={!humPlugin.enabled}
                      set={(val) => void toggleAssistantMount(m, 'humanizer', '说人话插件', val)}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </section>

      <section className="pref-section">
        <h3>谁在听（隐私说明）</h3>
        <div className="voice-who-card">
          <Mic size={18} />
          <div>
            <strong>{vCfg.mode === 'live' ? '实时多模态语音' : vCfg.mode === 'cloud_stt' ? '片段语音转写' : '本机离线语音'}</strong>
            <p>{vCfg.whoHears}</p>
          </div>
          <button
            type="button"
            className="subtle small"
            onClick={() => {
              c.openVoicePlugin({ autoListen: false })
              c.setModal(null)
            }}
          >
            打开插件操控栏
          </button>
        </div>
      </section>

      <section className="pref-section">
        <h3>语音输入模式</h3>
        <RowOption label="识别方式" desc="本机离线免 Key 零上传；云端转写按句发送音频；实时对话支持低延迟打断与屏幕共享。">
          <select
            value={vCfg.mode}
            disabled={busy}
            onChange={(e) => void saveVoice({ mode: e.target.value })}
          >
            <option value="local">本机离线语音（Windows 原生，免 Key）</option>
            <option value="cloud_stt">云端 / 本机 whisper.cpp STT</option>
            <option value="live">实时语音对话（Gemini / OpenAI Live）</option>
          </select>
        </RowOption>
        <RowOption label="语言偏好" desc="自动检测或指定中文/英文。">
          <select
            value={vCfg.language}
            disabled={busy}
            onChange={(e) => void saveVoice({ language: e.target.value })}
          >
            <option value="auto">自动</option>
            <option value="zh">简体中文</option>
            <option value="en">English</option>
          </select>
        </RowOption>

        {vCfg.mode === 'cloud_stt' && (
          <div className="voice-grid">
            <Field name="STT 服务预设">
              <select
                value={vCfg.sttProvider}
                onChange={(e) => void saveVoice({ sttProvider: e.target.value })}
              >
                {Object.entries(vCfg.sttPresets)
                  .filter(([k]) => k !== 'browser')
                  .map(([k, info]) => (
                    <option key={k} value={k}>
                      {info.label}
                    </option>
                  ))}
              </select>
            </Field>
            <Field name="服务地址 (Base URL)">
              <input
                type="text"
                defaultValue={vCfg.sttBaseUrl}
                key={'url-' + vCfg.sttProvider + '-' + vCfg.sttBaseUrl}
                onBlur={(e) => {
                  const val = e.target.value.trim()
                  if (val !== vCfg.sttBaseUrl) void saveVoice({ sttBaseUrl: val })
                }}
                placeholder="https://api.siliconflow.cn/v1"
              />
            </Field>
            <Field name="转写模型">
              <input
                type="text"
                defaultValue={vCfg.sttModel}
                key={'mod-' + vCfg.sttProvider + '-' + vCfg.sttModel}
                onBlur={(e) => {
                  const val = e.target.value.trim()
                  if (val !== vCfg.sttModel) void saveVoice({ sttModel: val })
                }}
                placeholder="FunAudioLLM/SenseVoiceSmall"
              />
            </Field>
            {vCfg.sttProvider !== 'whisper_local' && (
              <Field name={`API Key ${vCfg.hasSttKey ? '（已加密保存）' : '（未配置）'}`}>
                <div className="row-buttons">
                  <input
                    type="password"
                    value={sttKey}
                    onChange={(e) => setSttKey(e.target.value)}
                    placeholder="输入新 Key 后点击保存"
                  />
                  <button
                    type="button"
                    className="soft-blue small"
                    disabled={busy || !sttKey.trim()}
                    onClick={() => void saveVoice({ sttApiKey: sttKey.trim() }, 'STT Key 已保存')}
                  >
                    保存
                  </button>
                  {vCfg.hasSttKey && (
                    <button
                      type="button"
                      className="subtle small"
                      disabled={busy}
                      onClick={() => void saveVoice({ clearSttKey: true }, '已清除 STT Key')}
                    >
                      清除
                    </button>
                  )}
                </div>
              </Field>
            )}
          </div>
        )}

        {vCfg.mode === 'live' && (
          <div className="voice-grid">
            <Field name="实时服务商">
              <select
                value={vCfg.liveProvider}
                onChange={(e) => void saveVoice({ liveProvider: e.target.value })}
              >
                {Object.entries(vCfg.livePresets).map(([k, info]) => (
                  <option key={k} value={k}>
                    {info.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field name="实时模型">
              <input
                type="text"
                list="live-models-list"
                defaultValue={vCfg.liveModel}
                key={'live-' + vCfg.liveProvider + '-' + vCfg.liveModel}
                onBlur={(e) => {
                  const val = e.target.value.trim()
                  if (val && val !== vCfg.liveModel) void saveVoice({ liveModel: val })
                }}
              />
              <datalist id="live-models-list">
                {(livePreset?.models || []).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
            <Field
              name={`专用 API Key ${vCfg.hasLiveKeyOverride ? '（已覆盖）' : vCfg.hasLiveKey ? '（复用连接模型 Key）' : '（未配置）'}`}
            >
              <div className="row-buttons">
                <input
                  type="password"
                  value={liveKey}
                  onChange={(e) => setLiveKey(e.target.value)}
                  placeholder="留空则尝试复用「连接模型」中的 Key"
                />
                <button
                  type="button"
                  className="soft-blue small"
                  disabled={busy || !liveKey.trim()}
                  onClick={() => void saveVoice({ liveApiKey: liveKey.trim() }, '实时语音 Key 已保存')}
                >
                  保存
                </button>
                {vCfg.hasLiveKeyOverride && (
                  <button
                    type="button"
                    className="subtle small"
                    disabled={busy}
                    onClick={() => void saveVoice({ clearLiveKey: true }, '已清除覆盖 Key')}
                  >
                    清除
                  </button>
                )}
              </div>
            </Field>
            <RowOption label="实时共享屏幕" desc="允许实时模型接收低帧率去重桌面截图以理解当前画面。">
              <Switch
                value={vCfg.shareScreenInLive}
                label="实时共享屏幕"
                set={(val) => void saveVoice({ shareScreenInLive: val })}
              />
            </RowOption>
          </div>
        )}
      </section>

      <section className="pref-section">
        <h3>桌面操控与安全边界</h3>
        <RowOption
          label="启用桌面操控"
          desc={dCfg.supported ? '允许 Agent 通过 Windows 原生 SendInput 和 UIA 读取并操作屏幕。' : '当前平台暂不支持原生桌面操控。'}
        >
          <Switch
            value={dCfg.enabled}
            label="启用桌面操控"
            set={(val) => void saveDesktop({ enabled: val })}
          />
        </RowOption>
        <RowOption label="操作确认策略" desc="支付、删除、运行文件等高风险操作始终单独确认，不可跳过。">
          <select
            value={dCfg.reviewMode}
            disabled={busy}
            onChange={(e) => void saveDesktop({ reviewMode: e.target.value })}
          >
            <option value="matters">敏感/发送/未知操作确认（推荐）</option>
            <option value="all">所有点击与输入前确认</option>
            <option value="never">仅高风险操作确认</option>
          </select>
        </RowOption>
        <RowOption label="附带 UIA 控件树" desc="在观察屏幕时一并提取可点击按钮中心坐标，提高点击准确度。">
          <Switch
            value={dCfg.shareControls}
            label="附带 UIA 控件树"
            set={(val) => void saveDesktop({ shareControls: val })}
          />
        </RowOption>
        <RowOption label="最大截图边长" desc="缩放截图以平衡识别清晰度与上下文用量（720–1920 px）。">
          <select
            value={String(dCfg.maxImageSide)}
            disabled={busy}
            onChange={(e) => void saveDesktop({ maxImageSide: Number(e.target.value) })}
          >
            <option value="1024">1024 px</option>
            <option value="1280">1280 px</option>
            <option value="1440">1440 px（默认）</option>
            <option value="1920">1920 px</option>
          </select>
        </RowOption>
        <RowOption label="硬件与识别自检" desc="只读抓取当前屏幕与前台控件列表，不会移动鼠标或输入按键。">
          <button type="button" className="subtle small" disabled={testing} onClick={() => void runObserveTest()}>
            {testing ? <Spinner /> : <RefreshCw size={14} />}
            测试截屏与控件识别
          </button>
        </RowOption>
        {preview && (
          <div className="voice-preview-box">
            <p className="subtext">
              前台应用：{preview.foregroundApp || '无'} · 分辨率：{preview.width || 0}×{preview.height || 0} · 识别控件：
              {preview.controlCount ?? 0} 个
            </p>
            {preview.previewDataUrl && (
              <img className="voice-preview-img" src={preview.previewDataUrl} alt="桌面截屏测试预览" />
            )}
          </div>
        )}
      </section>

      <section className="pref-section">
        <div className="voice-mem-head">
          <h3>本机操作记忆（{mem.length} 个应用）</h3>
          <button type="button" className="subtle small" disabled={!mem.length} onClick={() => void clearMem()}>
            <Trash2 size={14} />
            清空记忆
          </button>
        </div>
        <p className="subtext">仅记录脱敏后的操作模式与成功/避坑计数，不保存任何输入文本、密码或截图。</p>
        {mem.length ? (
          <div className="voice-memory-list">
            {mem.map((m) => (
              <div key={m.name} className="voice-memory-row">
                <strong>{m.name}</strong>
                <span>有效 {m.effective} / 避坑 {m.avoid}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="subtext">暂无桌面操作记忆。</p>
        )}
        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}
      </section>
    </div>
  )
}

export function Settings({ initial }: { initial: SettingsTab }) {
  const c = useApp()
  const tab = initial
  const setTab = (tab: SettingsTab) => c.settings(tab)
  const tabs = [
    ['model', '连接模型', KeyRound],
    ['agent', 'Agent 能力', Zap],
    ['skills', '技能中心', Sparkles],
    ['connections', '接入', Plug],
    ['company', '我的团队', UsersRound],
    ['usage', '用量', Activity],
    ['personal', '个人偏好', User],
    ['library', '资料库', Library],
    ['soul', '记忆与灵魂', Brain],
    ['ssh', 'SSH 服务器', Server],
    ['voice', '插件与语音', Mic],
    ['data', '数据管理', Database],
  ] as const
  return (
    <Dialog
      className={'settings-dialog' + (tab === 'skills' ? ' settings-dialog-wide' : '')}
      title="设置"
      icon={Settings2}
      close={() => c.setModal(null)}
    >
      <div className="settings-grid">
        <nav>
          {tabs.map(([k, label, I]) => (
            <button
              className={tab === k ? 'chosen' : ''}
              aria-current={tab === k ? 'page' : undefined}
              key={k}
              onClick={() => setTab(k)}
            >
              <I size={17} />
              {label}
            </button>
          ))}
        </nav>
        {tab === 'company' ? (
          <CompanySettings />
        ) : tab === 'model' ? (
          <ModelSettings />
        ) : tab === 'agent' ? (
          <AgentSettings />
        ) : tab === 'skills' ? (
          <SkillsCenter embedded />
        ) : tab === 'connections' ? (
          <Connections initial={c.modal?.type === 'settings' ? c.modal.service : undefined} />
        ) : tab === 'usage' ? (
          <Usage />
        ) : tab === 'personal' ? (
          <PersonalSettings />
        ) : tab === 'library' ? (
          <Memories />
        ) : tab === 'soul' ? (
          <SoulSettings />
        ) : tab === 'ssh' ? (
          <SSHSettings />
        ) : tab === 'voice' ? (
          <VoiceControlSettings />
        ) : (
          <DataSettings />
        )}
      </div>
    </Dialog>
  )
}
