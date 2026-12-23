import { ServiceSymbol } from './ServiceSymbol'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Cloud,
  Globe,
  KeyRound,
  Lock,
  Monitor,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Wrench,
} from 'lucide-react'
import { useApp } from './controller'
import { call } from './api'
import { Badge, Field, RowOption, SafeLink, Spinner, Switch } from './ui'
import {
  credentialText,
  mcpWork,
  paramValues,
  safeArguments,
  selectedConnection,
  type Registry,
  type Definition,
  type ConnectionInfo,
  type MCPTool,
} from './mcp'
import './connections.css'

const risk = { read: '查询', write: '可写入', payment: '涉及资金' }
const types = { stdio: '本地程序', http: 'HTTP', sse: 'SSE', manual: '厂商配置', guide: '使用指南' }
const featured = [
  'meituan',
  'didi',
  'amap',
  'feishu',
  'wecom',
  'dingtalk',
  'tencent-docs',
  'wps',
  'baidu-map',
  'tencent-map',
  'mcdonalds-cn',
  'luckin',
  'zhihu',
  'aihot',
  'taobao',
]
const score = (id: string) => (featured.includes(id) ? featured.indexOf(id) : 1000)
const slug = (s: string) => s.toLowerCase().replace(/[\s·-]/g, '')
const matches = (v: Definition, q: string) =>
  [v.id, v.name, v.nameEn, v.summary, ...(v.keywords ?? []), ...(v.aliases ?? [])].some(
    (s) => s && slug(s).includes(slug(q)),
  )
const manage = <T,>(remote: boolean, op: string, data: Record<string, unknown> = {}) =>
  call<T>('agent/command' + (remote ? '?remote=1' : ''), { action: 'mcp', connection: { op, ...data } })
const errorText = (e: unknown) => (e instanceof Error ? e.message : '暂时无法读取接入状态')
export function Connections({ initial }: { initial?: string }) {
  const c = useApp()
  const { ag } = c
  const [data, setData] = useState<Registry>()
  const [error, setError] = useState('')
  const [selected, setSelected] = useState('')
  const [query, setQuery] = useState('')
  const [cat, setCat] = useState('')
  const [filter, setFilter] = useState<'all' | 'active' | 'direct' | 'reference'>('all')
  const [version, setVersion] = useState(0)
  const [showCustom, setShowCustom] = useState(false)
  const [cId, setCId] = useState('')
  const [cName, setCName] = useState('')
  const [cTransport, setCTransport] = useState<'http' | 'sse' | 'stdio'>('stdio')
  const [cUrl, setCUrl] = useState('')
  const [cCmd, setCCmd] = useState('')
  const [cArgs, setCArgs] = useState('')
  const [cBusy, setCBusy] = useState(false)
  const [cErr, setCErr] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const first = useRef(true)
  const remote = ag.remote
  useEffect(() => {
    let alive = true
    setData(undefined)
    setError('')
    setSelected('')
    void manage<Registry>(remote, 'catalog')
      .then((r) => {
        if (!alive) return
        setData(r)
        if (first.current && initial) {
          const match =
            r.catalog.services.find(
              (item) => item.id === initial || slug(item.name) === slug(initial),
            ) ?? r.catalog.services.find((item) => matches(item, initial))
          if (match) setSelected(match.id)
          else setQuery(initial)
        }
        first.current = false
      })
      .catch((e) => {
        if (alive) setError(errorText(e))
      })
    return () => {
      alive = false
    }
  }, [remote, initial, version])
  const reload = async () => {
    const r = await manage<Pick<Registry, 'connections' | 'local' | 'adapterError'>>(remote, 'list')
    setData((last) => (last ? { ...last, ...r } : last))
    void ag.refresh()
  }
  useEffect(() => {
    ref.current?.scrollTo({ top: 0 })
  }, [selected])
  const current = data?.catalog.services.find((d) => d.id === selected)
  const map = useMemo(() => new Map(data?.connections.map((c) => [c.id, c])), [data])
  const list = useMemo(
    () =>
      data?.catalog.services
        .filter((s) => {
          if ((query && !matches(s, query)) || (cat && s.category !== cat)) return false
          if (filter === 'active') return map.has(s.id)
          if (filter === 'direct') return !!s.endpoints?.length || data.local.includes(s.id)
          if (filter === 'reference') return s.transport === 'guide'
          return s.transport !== 'guide' || !!query
        })
        .sort((a, b) => +map.has(b.id) - +map.has(a.id) || score(a.id) - score(b.id)) ?? [],
    [data, query, cat, filter, map],
  )
  return (
    <div className="pref-body mcp-settings" ref={ref}>
      {current && data ? (
        <ConnectionDetail
          key={current.id + remote}
          service={current}
          info={map.get(current.id)}
          local={data.local.includes(current.id)}
          remote={remote}
          reload={reload}
          back={() => setSelected('')}
        />
      ) : (
        <>
          <div className="spread">
            <h3>接入</h3>
            <span className="meta">本机运行</span>
          </div>
          <p className="subtext">
            所有已启用且允许对话使用的 MCP 服务工具会自动注入 ReAct 循环，与文件、终端、Python、联网检索和 Skills 自由组合，不再互斥。
          </p>
          <div className="row-buttons" style={{ marginBottom: 8 }}>
            <button className="subtle small" onClick={() => setShowCustom((v) => !v)}>
              <Plug size={14} />
              {showCustom ? '收起自定义表单' : '添加自定义 MCP 服务'}
            </button>
          </div>
          {showCustom && (
            <div className="skill-card" style={{ marginBottom: 10 }}>
              <Field name="服务 ID（英文/数字）">
                <input value={cId} onChange={(e) => setCId(e.target.value)} placeholder="my-mcp" />
              </Field>
              <Field name="显示名称">
                <input value={cName} onChange={(e) => setCName(e.target.value)} placeholder="我的工具服务" />
              </Field>
              <Field name="传输协议">
                <select
                  value={cTransport}
                  onChange={(e) => setCTransport(e.target.value as 'http' | 'sse' | 'stdio')}
                >
                  <option value="stdio">本地 stdio 程序</option>
                  <option value="http">Streamable HTTP</option>
                  <option value="sse">SSE</option>
                </select>
              </Field>
              {cTransport === 'stdio' ? (
                <>
                  <Field name="可执行命令">
                    <input value={cCmd} onChange={(e) => setCCmd(e.target.value)} placeholder="node 或 python" />
                  </Field>
                  <Field name="启动参数（空格分隔）">
                    <input
                      value={cArgs}
                      onChange={(e) => setCArgs(e.target.value)}
                      placeholder="tests/fixture-mcp.cjs"
                    />
                  </Field>
                </>
              ) : (
                <Field name="服务 URL">
                  <input value={cUrl} onChange={(e) => setCUrl(e.target.value)} placeholder="https://example.com/mcp" />
                </Field>
              )}
              {cErr && <div className="error">{cErr}</div>}
              <div className="row-buttons">
                <button
                  className="primary small"
                  disabled={cBusy || !cId.trim()}
                  onClick={async () => {
                    setCBusy(true)
                    setCErr('')
                    try {
                      await manage(remote, 'connect', {
                        id: cId.trim(),
                        name: cName.trim() || cId.trim(),
                        transport: cTransport,
                        url: cUrl.trim(),
                        command: cCmd.trim(),
                        args: cArgs.trim(),
                        custom: true,
                        chat: true,
                        autoRead: true,
                      })
                      setShowCustom(false)
                      setCId('')
                      setCName('')
                      setCUrl('')
                      setCCmd('')
                      setCArgs('')
                      await reload()
                      c.toast('自定义 MCP 服务已接入')
                    } catch (e) {
                      setCErr(errorText(e))
                    } finally {
                      setCBusy(false)
                    }
                  }}
                >
                  {cBusy ? <Spinner /> : '连接并发现工具'}
                </button>
              </div>
            </div>
          )}
          <div className="mcp-find">
            <label className="cn-search">
              <Search size={16} />
              <input
                type="search"
                placeholder="搜索美团、滴滴、高德…"
                aria-label="搜索接入服务"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select aria-label="接入分类" value={cat} onChange={(e) => setCat(e.target.value)}>
              <option value="">全部分类</option>
              {data?.catalog.categories.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
          </div>
          <div className="mcp-filters">
            {(
              [
                ['all', 'MCP 服务'],
                ['active', '已接入 ' + (data?.connections.length ?? 0)],
                ['direct', '有预设'],
                ['reference', '其他指南'],
              ] as const
            ).map(([k, v]) => (
              <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {v}
              </button>
            ))}
          </div>
          {error ? (
            <div className="cn-error" role="alert">
              {error}
              <button className="bare small" onClick={() => setVersion((v) => v + 1)}>
                重试
              </button>
            </div>
          ) : !data ? (
            <Spinner />
          ) : (
            <>
              {data.adapterError && (
                <p className="error">本地程序配置未生效。请检查主机上的程序清单与文件权限。</p>
              )}
              <div className="mcp-credit">
                <span>{list.length} 项</span>
                <SafeLink href="https://guanmo-ai.github.io/awesome-agent-mcp/#directory">
                  Agent MCP 目录 · {data.catalog.updatedAt}
                  <ArrowUpRight size={12} />
                </SafeLink>
              </div>
              <div className="mcp-list">
                {list.map((s) => {
                  const status = map.get(s.id)
                  return (
                    <button
                      key={s.id}
                      className="mcp-card"
                      aria-label={s.name + ' 接入详情'}
                      onClick={() => setSelected(s.id)}
                    >
                      <ServiceSymbol id={s.id} color={s.color} />
                      <span>
                        <strong>
                          {s.name}
                          {s.risk === 'payment' && <small className="mcp-money">涉及资金</small>}
                        </strong>
                        <small>{s.summary}</small>
                      </span>
                      <span className={status?.active ? 'mcp-on' : ''}>
                        {status
                          ? status.active
                            ? '已连接'
                            : '已暂停'
                          : data.local.includes(s.id)
                            ? '已登记'
                            : types[s.transport]}
                      </span>
                      <ChevronRight size={14} />
                    </button>
                  )
                })}
                {list.length === 0 && (
                  <p className="cn-empty">
                    {filter === 'active' ? '当前没有接入的服务。' : '没有匹配的服务。'}
                    <button
                      className="bare small"
                      onClick={() => {
                        setFilter('all')
                        setCat('')
                        setQuery('')
                      }}
                    >
                      查看全部
                    </button>
                  </p>
                )}
              </div>
              <p className="subtext">
                目录来自观默维护的 Awesome Agent MCP。收录条目不代表已经授权，具体能力和费用以厂商为准。
              </p>
            </>
          )}
        </>
      )}
    </div>
  )
}

type DetailProps = {
  service: Definition
  info?: ConnectionInfo
  local: boolean
  remote: boolean
  reload: () => Promise<void>
  back: () => void
}
function ConnectionDetail({ service: s, info, local, remote, reload, back }: DetailProps) {
  const c = useApp()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [tools, setTools] = useState<MCPTool[]>([])
  const [tool, setTool] = useState<MCPTool>()
  const [filter, setFilter] = useState('')
  const [index, setIndex] = useState(info?.index ?? 0)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [address, setAddress] = useState('')
  const [token, setToken] = useState('')
  const [header, setHeader] = useState('bearer')
  const [transport, setTransport] = useState(info?.transport ?? (local ? 'stdio' : 'http'))
  const [chat, setChat] = useState(info?.chat ?? false)
  const ep = s.endpoints?.[index]
  const manual = s.transport === 'manual'
  const standalone = local && transport === 'stdio'
  const access = info && !editing
  const draft = c.draft.trim()
  const modelReady = remote
    ? c.ag.board.key
    : c.w.session || c.w.status?.key === 'device' || c.w.status?.key === 'server'
  const reset = () => {
    setFields({})
    setToken('')
    setAddress('')
  }
  const execute = async (op: string, payload: Record<string, unknown> = {}) => {
    if (busy) return
    setError('')
    setBusy(op)
    try {
      await manage(remote, op, { id: s.id, revision: info?.revision ?? '', ...payload })
      await reload()
      reset()
      setRemoving(false)
      setEditing(false)
      if (op === 'remove') back()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy('')
    }
  }
  useEffect(() => {
    let valid = true
    setTool(undefined)
    setTools([])
    if (info)
      void manage<{ tools: MCPTool[] }>(remote, 'tools', { id: info.id })
        .then((r) => {
          if (valid) setTools(r.tools)
        })
        .catch((e) => {
          if (valid) setError(errorText(e))
        })
    return () => {
      valid = false
    }
  }, [info?.revision, remote])
  const change = (updates: Partial<Pick<ConnectionInfo, 'active' | 'chat' | 'autoRead'>>) => {
    if (info) {
      const values = { ...info, ...updates }
      void execute('access', { enabled: values.active, chat: values.chat, autoRead: values.autoRead })
    }
  }
  const connect = () => {
    const config = standalone
      ? { id: s.id, transport: 'stdio' }
      : {
          id: s.id,
          index,
          fields,
          address: manual ? address.trim() : undefined,
          transport: manual ? transport : undefined,
          header,
          token: token.trim(),
        }
    void execute('connect', { config, chat })
  }
  const guide = s.transport === 'guide'
  const program = s.transport === 'stdio'
  const canConnect = !!ep || manual || local
  const ready =
    standalone ||
    (manual ? address.startsWith('https://') : ep && !ep.fields?.some((k) => !fields[k]?.trim()))
  if (tool && info) return <ToolForm tool={tool} info={info} back={() => setTool(undefined)} />
  return (
    <>
      <div className="spread">
        <button className="back-link" disabled={!!busy} onClick={back}>
          <ArrowLeft size={15} />
          全部接入
        </button>
        <span className="meta">
          {remote ? 'Linux 云端' : c.w.status?.mode === 'desktop' ? '本机' : '当前 Linux 主机'}
        </span>
      </div>
      <div className="mcp-summary">
        <ServiceSymbol id={s.id} color={s.color} />
        <div>
          <h3>{s.name}</h3>
          <p className="subtext">{s.summary}</p>
        </div>
        {info ? (
          <Badge tone={info.active ? 'green' : 'gray'}>{info.active ? '已连接' : '已暂停'}</Badge>
        ) : (
          <Badge tone={s.risk === 'payment' ? 'orange' : 'gray'}>{risk[s.risk]}</Badge>
        )}
      </div>
      {s.id === 'meituan' && (
        <p className="mcp-warn">
          面向美团商家、服务商和开发者。先开通具体业务，再填 AI Hub
          给你的服务地址。该配置不提供个人外卖点单。
        </p>
      )}
      {s.id === 'didi' && (
        <p className="mcp-warn">
          {(access ? info.label : ep?.label) === '调试'
            ? '当前为调试环境，使用模拟行程。切到生产环境后可能产生真实订单和费用。'
            : '生产环境可能发生真实叫车和扣费。订单与取消操作每次都会由你确认。'}
        </p>
      )}
      {error && (
        <div className="cn-error" role="alert">
          {error}
        </div>
      )}
      {!access ? (
        <>
          <div className="mcp-setup">
            {s.requirements && <p>{s.requirements}</p>}
            <SafeLink href={s.url}>
              前往{s.name}官方{guide ? '说明' : '接入页'} <ArrowUpRight size={14} />
            </SafeLink>
            {s.steps?.length || s.cost ? (
              <details>
                <summary>开通步骤及费用</summary>
                <ol>
                  {s.steps?.map((step, i) => (
                    <li key={i}>
                      {step.text} <SafeLink href={step.url}>查看 ↗</SafeLink>
                    </li>
                  ))}
                </ol>
                <p>{s.cost}</p>
              </details>
            ) : null}
          </div>
          {guide && (
            <p className="hint">
              此条目只有 {s.types.map((v) => v.toUpperCase()).join(' / ')} 指南，目录没有提供 MCP
              接入方式。
            </p>
          )}
          {program && !local && (
            <p className="hint">
              需要在执行主机上安装并登记这个本地 MCP
              程序。灵核只启动主机配置清单中指定的程序，不会执行目录里的安装命令。
            </p>
          )}
          {canConnect && (
            <>
              {local && !program && (
                <Field name="接入类型">
                  <select
                    value={standalone ? 'stdio' : 'remote'}
                    onChange={(e) => {
                      reset()
                      setTransport(e.target.value === 'stdio' ? 'stdio' : 'http')
                    }}
                  >
                    <option value="stdio">已登记的本地程序</option>
                    <option value="remote">厂商远程服务</option>
                  </select>
                </Field>
              )}
              {standalone ? (
                <p className="hint">
                  仅启动主机登记的 {s.name} 程序，读取它的工具列表。凭据由执行主机管理。
                </p>
              ) : (
                <>
                  {s.endpoints && s.endpoints.length > 1 && (
                    <Field name={s.id === 'didi' ? '运行环境' : '服务端点'}>
                      <select
                        value={index}
                        onChange={(e) => {
                          reset()
                          setIndex(Number(e.target.value))
                        }}
                      >
                        {s.endpoints.map((v, i) => (
                          <option key={i} value={i}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                  {ep && (
                    <div className="mcp-origin">
                      <Globe size={15} />
                      <span>{new URL(ep.url).hostname}</span>
                      <small>{types[ep.transport]}</small>
                    </div>
                  )}
                  {ep?.note && s.id !== 'didi' && <p className="subtext">{ep.note}</p>}
                  {manual && (
                    <>
                      <Field name="接入协议">
                        <select value={transport} onChange={(e) => setTransport(e.target.value)}>
                          <option value="http">Streamable HTTP</option>
                          <option value="sse">SSE</option>
                        </select>
                      </Field>
                      <Field
                        name="厂商提供的 MCP 服务地址"
                        note="请使用厂商签发的完整 HTTPS 地址，不要填官网介绍页。"
                      >
                        <input
                          type="password"
                          autoComplete="new-password"
                          placeholder="https://…"
                          value={address}
                          maxLength={4800}
                          onChange={(e) => setAddress(e.target.value)}
                        />
                      </Field>
                    </>
                  )}
                  {ep?.fields?.map((k) => (
                    <Field key={k} name={k.replace(/^你的/, '')}>
                      <input
                        type="password"
                        autoComplete="new-password"
                        maxLength={4096}
                        value={fields[k] ?? ''}
                        onChange={(e) => setFields({ ...fields, [k]: e.target.value })}
                        placeholder={'填写' + k}
                      />
                    </Field>
                  ))}
                  {!ep?.fields?.length && !s.access.includes('free') && (
                    <>
                      <Field name="鉴权方式">
                        <select value={header} onChange={(e) => setHeader(e.target.value)}>
                          <option value="bearer">Bearer Token</option>
                          <option value="x-api-key">X-API-Key</option>
                          <option value="authorization">完整 Authorization 值</option>
                        </select>
                      </Field>
                      <Field
                        name="访问令牌（如需）"
                        note="请在厂商侧完成授权。只支持 OAuth 登录且不提供令牌的服务暂不能直连。"
                      >
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={token}
                          maxLength={4096}
                          onChange={(e) => setToken(e.target.value)}
                          placeholder="仅在此处填写，勿发在聊天里"
                        />
                      </Field>
                    </>
                  )}
                </>
              )}
              <RowOption
                label="允许在对话中使用"
                desc="开启后，模型服务商在对话 ReAct 中可组合调用该服务工具。"
              >
                <Switch label="允许在对话中使用" value={chat} set={setChat} />
              </RowOption>
              <p className="subtext mcp-note">
                <Lock size={14} />
                仅在本次执行设备加密保存。验证只执行 MCP 握手和读取工具列表，不调用业务工具。
              </p>
              <div className="row-buttons">
                {editing && (
                  <button
                    className="subtle small"
                    onClick={() => {
                      setEditing(false)
                      reset()
                    }}
                  >
                    取消修改
                  </button>
                )}
                <button className="primary small" disabled={!ready || !!busy} onClick={connect}>
                  {busy ? <Spinner /> : <Plug />}
                  {busy ? '正在读取工具…' : '验证并接入'}
                </button>
              </div>
            </>
          )}
          {s.id === 'didi' && (
            <SafeLink href="https://mcp.didichuxing.com/api">滴滴 MCP 官方文档 ↗</SafeLink>
          )}
        </>
      ) : (
        <>
          <div className="mcp-origin">
            <ShieldCheck size={15} />
            <span>
              {info.host} · {info.label}
            </span>
            <small>{info.protocol}</small>
          </div>
          <RowOption
            label="启用此连接"
            desc={info.active ? '可在此查看并调用工具。' : '已暂停所有新调用。'}
          >
            <Switch
              label="启用此连接"
              value={info.active}
              set={(active) => change({ active })}
              disabled={!!busy}
            />
          </RowOption>
          <RowOption
            label="允许在对话中使用"
            desc="开启后，所有已启用的 MCP 工具将与内置工具一起供给模型组合调用。"
          >
            <Switch
              label="允许在对话中使用"
              value={info.chat}
              set={(chat) => change({ chat })}
              disabled={!!busy}
            />
          </RowOption>
          {info.chat && (
            <RowOption
              label="自动执行只读查询"
              desc="仅限明确标注只读且通过检查的查询工具。写入、支付和不确定操作仍会先请你确认。"
            >
              <Switch
                label="自动执行只读查询"
                disabled={!!busy}
                value={info.autoRead}
                set={(autoRead) => change({ autoRead })}
              />
            </RowOption>
          )}
          {info.chat &&
            info.active &&
            selectedConnection(draft, [info]) &&
            !/点.{0,8}外卖/.test(draft) &&
            modelReady &&
            !credentialText.test(draft) && (
              <button
                className="primary small"
                onClick={() => void c.runJob({ action: 'start', work: mcpWork(info, draft, c.profile) })}
              >
                交给{c.w.profile.name}处理这条请求
              </button>
            )}
          {info.chat && !modelReady && (
            <p className="subtext">自然语言执行需要连接模型。你也可以在下方手动选择工具。</p>
          )}
          <div className="spread">
            <strong>可用工具 · {info.count}</strong>
            <button className="bare small" disabled={!!busy} onClick={() => void execute('refresh')}>
              {busy ? <Spinner /> : <RefreshCw />}刷新工具
            </button>
          </div>
          {info.count > 4 && (
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="搜索工具"
              aria-label="搜索 MCP 工具"
            />
          )}
          <div className="mcp-list">
            {tools
              .filter((t) => slug(t.name + t.description).includes(slug(filter)))
              .map((t) => (
                <button
                  className="mcp-card mcp-tool"
                  disabled={!info.active || !!busy}
                  key={t.name}
                  onClick={() => setTool(t)}
                >
                  <Wrench size={17} />
                  <span>
                    <strong>{t.name}</strong>
                    <small>{t.description || '查看参数'}</small>
                  </span>
                  <span>{t.read ? '查询' : '需核对'}</span>
                  <ChevronRight size={14} />
                </button>
              ))}
          </div>
          <p className="subtext">
            上次核验 {new Date(info.checked).toLocaleString()} · {info.server}
          </p>
          {removing ? (
            <div className="mcp-warn">
              将删除这里保存的凭据并停止后续调用，历史任务仍保留。若需撤销厂商授权，请到原平台操作。
              <div className="row-buttons">
                <button className="bare small" disabled={!!busy} onClick={() => setRemoving(false)}>
                  取消
                </button>
                <button
                  className="danger small"
                  disabled={!!busy}
                  onClick={() => void execute('remove')}
                >
                  确认断开
                </button>
              </div>
            </div>
          ) : (
            <div className="row-buttons">
              <button
                className="subtle small"
                onClick={() => {
                  setChat(info.chat)
                  setEditing(true)
                }}
              >
                <KeyRound />
                重新配置
              </button>
              <button className="bare small" onClick={() => setRemoving(true)}>
                断开连接
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}

function ToolForm({ tool, info, back }: { tool: MCPTool; info: ConnectionInfo; back: () => void }) {
  const c = useApp()
  const [values, setValues] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [json, setJSON] = useState('{}')
  const props = Object.entries(tool.inputSchema?.properties ?? {})
  const useJson = advanced || props.length === 0
  const fill = (key: string, value: string) => setValues({ ...values, [key]: value })
  const prepare = async () => {
    setError('')
    try {
      const args = useJson ? safeArguments(json) : paramValues(tool.inputSchema, values)
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('请填写 JSON 对象')
      if (credentialText.test(JSON.stringify(args))) throw Error('请勿填写接入凭据或密码')
      const work = mcpWork(info, info.name + ' · ' + tool.name, c.profile, {
        name: tool.name,
        digest: tool.digest,
        args: args as Record<string, unknown>,
      })
      if (!(await c.runJob({ action: 'start', work }))) setError('未能准备调用。请检查参数和接入状态。')
    } catch (e) {
      setError(e instanceof SyntaxError ? '请检查 JSON 对象格式' : errorText(e))
    }
  }
  return (
    <div className="mcp-fields">
      <button className="back-link" onClick={back}>
        <ArrowLeft size={15} />
        {info.name}
      </button>
      <h3>{tool.name}</h3>
      <p className="subtext">{tool.description || '此工具未提供说明。'}</p>
      {!tool.read && (
        <div className="mcp-warn">此工具可能更改账号数据或产生费用。请在下一个页面核对完整参数。</div>
      )}
      {props.length > 0 && (
        <RowOption label="直接编辑 JSON 参数">
          <Switch
            label="直接编辑 JSON 参数"
            value={advanced}
            set={(v) => {
              if (v) {
                try {
                  setJSON(JSON.stringify(paramValues(tool.inputSchema, values), null, 2))
                } catch {}
              }
              setAdvanced(v)
            }}
          />
        </RowOption>
      )}
      {useJson ? (
        <Field name="调用参数">
          <textarea
            spellCheck={false}
            rows={5}
            maxLength={24576}
            value={json}
            onChange={(e) => setJSON(e.target.value)}
          />
        </Field>
      ) : (
        props.map(([name, v]) => {
          const label = (v.title || name) + (tool.inputSchema.required?.includes(name) ? ' *' : '')
          const val = Object.hasOwn(values, name) ? values[name] : ''
          return (
            <Field key={name} name={label} note={v.description?.slice(0, 240)}>
              {v.enum?.length ? (
                <select value={val} onChange={(e) => fill(name, e.target.value)}>
                  <option value="">请选择</option>
                  {v.enum.map((x, i) => (
                    <option value={JSON.stringify(x)} key={i}>
                      {String(x)}
                    </option>
                  ))}
                </select>
              ) : v.type === 'boolean' ? (
                <select value={val} onChange={(e) => fill(name, e.target.value)}>
                  <option value="">未指定</option>
                  <option value="true">是</option>
                  <option value="false">否</option>
                </select>
              ) : v.type === 'array' || v.type === 'object' ? (
                <textarea
                  value={val}
                  rows={3}
                  placeholder={v.type === 'array' ? '[]' : '{}'}
                  onChange={(e) => fill(name, e.target.value)}
                />
              ) : (
                <input
                  value={val}
                  autoComplete="off"
                  maxLength={5000}
                  type={v.type === 'integer' || v.type === 'number' ? 'number' : 'text'}
                  placeholder={v.title ? name : ''}
                  onChange={(e) => fill(name, e.target.value)}
                />
              )}
            </Field>
          )
        })
      )}
      <details>
        <summary>查看参数定义</summary>
        <pre className="plain-preview">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
      </details>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="primary" disabled={c.ag.pending} onClick={() => void prepare()}>
        <Check />
        下一步，核对调用
      </button>
      <p className="subtext">
        核对前不会执行。参数和结果保存在执行主机的任务记录里，手动调用不使用模型。
      </p>
    </div>
  )
}
