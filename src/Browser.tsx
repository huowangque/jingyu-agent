import { useBrowserSurface } from './useBrowserSurface'
import { useState, useEffect, useRef } from 'react'
import {
  Globe,
  RotateCw,
  ArrowUp,
  ArrowDown,
  ArrowRight,
  ArrowLeft,
  Search,
  ChevronRight,
  Chrome,
  Plus,
  ExternalLink,
  ShieldCheck,
  Copy,
  FolderPlus,
  Maximize2,
  BookOpen,
  Bot,
  CircleAlert,
  X,
  Compass,
} from 'lucide-react'
import { agentCommand } from './api'
import { isActive, jobStatus, type Job } from './engine'
import { Hand, MessagesSquare, ListChecks } from 'lucide-react'
import { useApp } from './controller'
import { Icon, Spinner, Dialog, Empty, Badge } from './ui'
import { clip, newRecord } from './types'

type PageControl = {
  id: number
  text: string
  type: 'link' | 'button'
  url?: string
  x: number
  y: number
  w: number
  h: number
}
export type BrowserPage = {
  id: string
  title: string
  url: string
  image?: string
  text: string
  links: PageControl[]
  external?: PageControl[]
  search?: { action: string; name: string }
  progress: number
  back: boolean
  forward: boolean
}
type BrowserTab = { slot: number; title: string; url: string }
type Result = { view?: BrowserPage; available: boolean; tabs: BrowserTab[] }
const labels = (v: BrowserPage) => [...v.links, ...(v.external ?? [])]
const siteName = (u: string) => {
  try {
    return new URL(u).hostname
  } catch {
    return u
  }
}
const lastTab = (scope: string) => {
  try {
    const n = Number(sessionStorage.getItem('xj-browser-tab:' + scope))
    return [0, 1, 2].includes(n) ? n : 0
  } catch {
    return 0
  }
}

export function BrowserFrame({
  view,
  action,
  busy = false,
  scroll,
}: {
  view: BrowserPage
  action?: (n: number) => void
  busy?: boolean
  scroll?: (direction: 'up' | 'down') => void
}) {
  const element = useRef<HTMLDivElement>(null)
  const amount = useRef(0)
  const previous = useRef(0)
  useEffect(() => {
    const el = element.current
    if (!el || !scroll) return
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.deltaY === 0) return
      if ((view.progress >= 100 && e.deltaY > 0) || !view.image) return
      e.preventDefault()
      const now = performance.now()
      if (busy || now - previous.current < 175) return
      if (Math.sign(amount.current) !== Math.sign(e.deltaY)) amount.current = 0
      amount.current += e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 540 : 1)
      if (Math.abs(amount.current) < 45) return
      previous.current = now
      scroll(amount.current > 0 ? 'down' : 'up')
      amount.current = 0
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [scroll, busy, view.progress, view.image])
  return (
    <div ref={element} className="browser-frame">
      {view.image ? (
        <img src={'data:image/jpeg;base64,' + view.image} alt={view.title + ' 的页面截图'} />
      ) : (
        <pre className="plain-preview">{view.text}</pre>
      )}
      {action &&
        view.image &&
        labels(view).map((l) => (
          <button
            className="click-target"
            aria-label={'打开 ' + l.text}
            key={l.id}
            disabled={busy}
            onClick={() => action(l.id)}
            title={l.text}
            style={{
              left: l.x / 11.52 + '%',
              top: l.y / 7.2 + '%',
              width: l.w / 11.52 + '%',
              height: l.h / 7.2 + '%',
            }}
          />
        ))}
      {busy && (
        <div className="frame-busy">
          <Spinner />
          正在加载网页…
        </div>
      )}
    </div>
  )
}
export function PagePreview({ view }: { view: BrowserPage }) {
  const [zoom, setZoom] = useState(false)
  return (
    <section className="pane page-preview">
      <div className="spread">
        <h2>
          <Globe />
          浏览进度
        </h2>
        <Icon label="放大页面" onClick={() => setZoom(true)}>
          <Maximize2 />
        </Icon>
      </div>
      <button className="screenshot-preview" onClick={() => setZoom(true)}>
        <BrowserFrame view={view} />
      </button>
      <p className="subtext">
        {view.title || view.url} · {view.progress}%
      </p>
      {zoom && (
        <Dialog title={view.title || '当前页面'} close={() => setZoom(false)} className="browser-zoom">
          <BrowserFrame view={view} />
          <p className="subtext">{view.url}</p>
        </Dialog>
      )}
    </section>
  )
}
export function Browser() {
  const c = useApp(),
    { ag } = c
  const j = ag.job
  const surface = useBrowserSurface(
    ag.scope,
    ag.remote,
    ag.current || undefined,
    !!ag.current && (!j || isActive(j)) && !j?.handoff,
  )
  useEffect(() => {
    if (j?.status === 'done') void c.w.refresh()
  }, [j?.status, j?.id])
  if (!ag.current) return <ManualBrowser key={'panel' + ag.remote + ag.scope} />
  if (!j || j.id !== ag.current)
    return (
      <div className="page">
        <div className="page-inner browser-page">
          {ag.fault ? (
            <p role="alert" className="error">
              {ag.fault}
            </p>
          ) : (
            <Spinner />
          )}
          <button className="bare" onClick={() => c.talk()}>
            返回对话
          </button>
        </div>
      </div>
    )
  if (j.handoff) return <ManualBrowser key={j.id} job={j} />
  const active = isActive(j)
  const frame = surface.frame
  const current =
    frame && active
      ? {
          id: frame.revision || '',
          title: frame.title || j.page?.title || '',
          url: frame.url || j.page?.url || j.work.startUrl || '',
          image: frame.image,
          text: '',
          progress: frame.progress ?? j.page?.progress ?? 0,
          links: [],
          back: false,
          forward: false,
        }
      : j.page
  return (
    <div className="page">
      <div className="page-inner browser-page">
        <div className="page-head live-browser-head">
          <div>
            <h1>浏览器</h1>
            <p>
              {active ? c.profile.name + '操作中' : jobStatus[j.status]} · {j.info}
            </p>
          </div>
          {active ? (
            <button
              key="takeover"
              className="primary"
              disabled={ag.pending}
              onClick={() => void ag.execute({ action: 'takeover', id: j.id })}
            >
              <Hand />
              接管
            </button>
          ) : (
            <button key="finished" className="primary" onClick={() => c.openJob(j.id)}>
              <ListChecks />
              {j.status === 'done' ? '查看结果' : '查看任务'}
            </button>
          )}
        </div>
        <section className="pane browser-shell browser-live">
          <div className="browser-toolbar">
            <Globe size={17} />
            <span title={current?.url}>{current?.url || j.work.startUrl}</span>
            {active && <Spinner />}
          </div>
          {j.error && (
            <p className="error" role="alert">
              {j.error}
            </p>
          )}
          {ag.fault && (
            <p className="error" role="alert">
              {ag.fault}
            </p>
          )}
          {current ? (
            <>
              <div className="browser-caption">
                <strong>{current.title}</strong>
                <span className="meta">
                  {surface.online && <span className="view-live">实时</span>}已浏览 {current.progress}%
                </span>
              </div>
              <BrowserFrame view={current} />
            </>
          ) : active ? (
            <div className="browser-blank">
              <Spinner />
              <h2>{j.status === 'queued' ? '等待开始' : '正在读取页面…'}</h2>
            </div>
          ) : null}
          <div className="spread live-browser-foot">
            <button className="bare small" onClick={c.talk}>
              <MessagesSquare />
              返回对话
            </button>
            {active ? (
              <button className="bare small" onClick={() => c.openJob(j.id)}>
                <ListChecks />
                查看任务
              </button>
            ) : (
              <button className="soft-blue small" onClick={() => c.openBrowser()}>
                返回浏览器
              </button>
            )}
          </div>
        </section>
        {active && (
          <p className="subtext">
            返回对话后，{c.profile.name}会在后台继续浏览。点助理头像可以回到这里。
          </p>
        )}
      </div>
    </div>
  )
}
function ManualBrowser({ job }: { job?: Job }) {
  const c = useApp()
  const { ag } = c
  const [tabs, setTabs] = useState<BrowserTab[]>([])
  const [slot, setSlot] = useState(() => lastTab(ag.scope))
  const [external, setExternal] = useState<PageControl>()
  const [findMode, setFindMode] = useState<'find' | 'search'>('find')
  const [view, setView] = useState<BrowserPage | null>(job?.page ?? null)
  const [available, setAvailable] = useState(true)
  const [inventory, setInventory] = useState(false)
  const [address, setAddress] = useState(job?.page?.url || job?.work.startUrl || '')
  const [find, setFind] = useState('')
  const [tab, setTab] = useState<'links' | 'text'>('links')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(false)
  const [assignee, setAssignee] = useState(ag.scope)
  const selectedAssignee = c.w.activePeople.some((p) => p.id === assignee) ? assignee : ag.scope
  const seq = useRef(0)
  const switchTab = (next: number) => {
    if (busy || next === slot) return
    setZoom(false)
    setError('')
    setAddress('')
    setView(null)
    setExternal(undefined)
    setFind('')
    setFindMode('find')
    setSlot(next)
  }
  const newTab = [0, 1, 2].find((i) => i !== slot && !tabs.some((t) => t.slot === i))
  const visibleTabs = tabs.some((t) => t.slot === slot)
    ? tabs
    : [...tabs, { slot, title: '新标签页', url: '' }]
  const showTabs = !job && (visibleTabs.length > 1 || !!view)
  const remember = (v: BrowserPage) => {
    setView(v)
    setAddress(v.url)
    setTabs((old) =>
      [...old.filter((t) => t.slot !== slot), { slot, title: v.title, url: v.url }].sort(
        (a, b) => a.slot - b.slot,
      ),
    )
    if (!v.search) setFindMode('find')
  }
  useEffect(() => {
    if (job) return
    let alive = true
    const mark = ++seq.current
    try {
      sessionStorage.setItem('xj-browser-tab:' + ag.scope, String(slot))
    } catch {}
    void agentCommand<Result>(
      { action: 'browser', scope: ag.scope, browser: { op: 'status', tab: slot } },
      ag.remote,
    )
      .then((r) => {
        if (!alive || mark !== seq.current) return
        setAvailable(r.available)
        setTabs(r.tabs ?? [])
        setInventory(true)
        if (r.view) {
          setView(r.view)
          setAddress(r.view.url)
        }
      })
      .catch((e) => {
        if (alive) setError((e as Error).message)
      })
    return () => {
      alive = false
    }
  }, [slot, job?.id, ag.remote, ag.scope])
  useEffect(() => {
    if (job || view || busy || !available) return
    const timer = window.setTimeout(() => {
      if (!document.hidden && !window.omnicoreHidden)
        void agentCommand(
          { action: 'browser', scope: ag.scope, browser: { op: 'prepare', tab: slot } },
          ag.remote,
        ).catch(() => {})
    }, 260)
    return () => window.clearTimeout(timer)
  }, [job?.id, view, slot, ag.remote, ag.scope, available, busy])
  const run = async (op: string, data: Record<string, unknown> = {}) => {
    if (busy && op !== 'close') return
    const mark = ++seq.current
    setError('')
    setBusy(op)
    try {
      const next = await agentCommand<BrowserPage>(
        {
          action: 'browser',
          scope: ag.scope,
          id: job?.id,
          browser: { op, tab: slot, revision: view?.id, ...data },
        },
        ag.remote,
      )
      if (seq.current !== mark) return
      if (job) void ag.refresh()
      if (op === 'close') {
        const remaining = tabs.filter((t) => t.slot !== slot)
        setTabs(remaining)
        setAddress('')
        setView(null)
        setZoom(false)
        setFind('')
        setFindMode('find')
        if (remaining.length) setSlot(remaining[0].slot)
        return
      }
      remember(next)
    } catch (e) {
      if (seq.current === mark) setError(e instanceof Error ? e.message : '浏览器未能完成操作')
    } finally {
      if (seq.current === mark) setBusy('')
    }
  }
  const open = (raw = address) => {
    const v = raw.trim()
    if (!v) return
    if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https?:\/\//i.test(v)) {
      setError('请使用可公开访问的 HTTP 或 HTTPS 网页')
      return
    }
    if (/(?:sk-[a-z0-9_-]{10,}|密码|验证码|授权码|私钥|密钥)/i.test(v)) {
      setError('请不要在地址栏中填写密钥或私密信息')
      return
    }
    const url =
      /^https?:\/\//i.test(v) || /^[^\s/:]+\.[^\s/:]+(?:[/?#]|$)/.test(v)
        ? v
        : 'https://www.bing.com/search?q=' + encodeURIComponent(v)
    void run('open', { url })
  }
  useEffect(() => {
    if (!c.visit || job) return
    const url = c.visit
    // Wait for the tab inventory. Prefer an empty slot to replacing a page.
    if (!inventory || busy) return
    if (view && newTab !== undefined) {
      setInventory(false)
      switchTab(newTab)
      return
    }
    c.setVisit('')
    setAddress(url)
    if (view && view.url !== url && newTab === undefined) {
      setError('标签页已满。核对地址后点右箭头，可在当前页打开。')
      return
    }
    if (view?.url !== url) void run('open', { url })
  }, [c.visit, job?.id, inventory, busy, slot, view?.url])
  const click = (index: number) => {
    const link = view?.external?.find((v) => v.id === index)
    if (link) {
      setExternal(link)
      return
    }
    void run('click', { index })
  }
  const archive = async () => {
    if (!view) return
    const text = view.title + '\n' + view.url + '\n\n' + view.text
    if (c.w.documents.some((d) => d.data.text === text)) {
      c.toast('本页已在资料库中')
      return
    }
    if (
      await c.w.commit(
        newRecord('document', { name: clip(view.title || '网页摘录', 80) + '.txt', active: true, text }),
      )
    )
      c.toast('已保存本屏文字', () => c.memories(true), '查看')
  }
  const agent = async () => {
    if (job) {
      if (!(await ag.execute({ action: 'resume-browser', id: job.id, revision: view?.id })))
        void ag.refresh()
      return
    }
    const target = address.trim() || view?.url
    const carry = !!view && target === view.url && selectedAssignee === ag.scope
    c.openAgent({
      mode: 'browse',
      targetScope: selectedAssignee,
      startUrl: target,
      panel: carry ? slot : undefined,
      revision: carry ? view?.id : undefined,
    })
  }
  const live = useBrowserSurface(ag.scope, ag.remote, job?.id ?? slot, !!view)
  const display =
    live.frame && view && (!live.frame.revision || live.frame.revision === view.id)
      ? { ...view, image: live.frame.image }
      : view
  const frame = display && (
    <BrowserFrame
      view={display}
      busy={!!busy}
      action={click}
      scroll={(direction) => void run(direction)}
    />
  )
  const controls = (
    <div className="browser-reading">
      {live.online && (
        <span className="view-live" title="在你查看时显示实时画面">
          实时
        </span>
      )}
      <button className="subtle small" disabled={!view || !!busy} onClick={() => void run('up')}>
        <ArrowUp />
        上翻
      </button>
      <button className="subtle small" disabled={!view || !!busy} onClick={() => void run('down')}>
        <ArrowDown />
        下翻
      </button>
      <span className="meta">{view?.progress}%</span>
      <Icon label="放大页面" onClick={() => setZoom(!zoom)}>
        <Maximize2 />
      </Icon>
    </div>
  )
  return (
    <div className="page">
      <div className="page-inner browser-page">
        <div className="page-head live-browser-head">
          <div>
            <h1>浏览器</h1>
            <p>
              {job
                ? '你已接管 · 助理「' + c.profile.name + '」已暂停'
                : ag.remote
                  ? '你在操作 · Linux 云端'
                  : '你在操作'}
            </p>
          </div>
          <div className="row-buttons tight">
            {job ? (
              <>
                <button className="bare small" onClick={() => c.openJob(job.id)}>
                  查看任务
                </button>
                <button
                  className="primary"
                  disabled={!available || !!busy || ag.pending}
                  onClick={() => void agent()}
                >
                  <Bot />
                  交回助理（{c.profile.name}）
                </button>
              </>
            ) : (
              <>
                <select
                  className="bento-select browser-assignee-select"
                  aria-label="选择交办的助理"
                  value={selectedAssignee}
                  disabled={!!busy || ag.pending}
                  onChange={(e) => setAssignee(e.target.value)}
                >
                  {c.w.activePeople.map((p) => (
                    <option key={p.id || '__main__'} value={p.id}>
                      {c.w.projectName(p.profile.projectId)} · {p.profile.name}
                    </option>
                  ))}
                </select>
                <button
                  className="primary"
                  disabled={!available || !!busy || ag.pending}
                  onClick={() => void agent()}
                >
                  <Bot />
                  交给助理
                </button>
              </>
            )}
          </div>
        </div>
        <section className="pane browser-shell">
          {showTabs && (
            <div className="browser-tabs" role="group" aria-label="网页标签">
              {visibleTabs.map((t) => (
                <button
                  key={t.slot}
                  className={t.slot === slot ? 'chosen' : ''}
                  disabled={!!busy}
                  title={t.url || '新标签页'}
                  aria-pressed={t.slot === slot}
                  onClick={() => switchTab(t.slot)}
                >
                  <Globe />
                  <span>{t.title || siteName(t.url)}</span>
                </button>
              ))}
              {newTab !== undefined && view && (
                <Icon label="新建标签页" onClick={() => switchTab(newTab)} disabled={!!busy}>
                  <Plus />
                </Icon>
              )}
              {!view && tabs.length > 0 && !busy && (
                <Icon label="关闭空白标签页" onClick={() => switchTab(tabs[0].slot)}>
                  <X />
                </Icon>
              )}
            </div>
          )}
          <div className="browser-toolbar">
            <Icon label="后退" disabled={!view?.back || !!busy} onClick={() => void run('back')}>
              <ArrowLeft />
            </Icon>
            <Icon label="前进" disabled={!view?.forward || !!busy} onClick={() => void run('forward')}>
              <ArrowRight />
            </Icon>
            <Icon label="重新加载" disabled={!view || !!busy} onClick={() => void run('refresh')}>
              <RotateCw />
            </Icon>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                open()
              }}
            >
              <Globe size={16} />
              <input
                aria-label="网址或搜索词"
                spellCheck={false}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                placeholder="输入网址或搜索词"
              />
              <Icon
                label="打开网页"
                disabled={!!busy || !address.trim() || !available}
                onClick={() => open()}
              >
                {busy ? <Spinner /> : <ArrowRight />}
              </Icon>
            </form>
            {!job && (
              <Icon
                label={busy ? '停止浏览' : '关闭页面'}
                disabled={!busy && !view}
                onClick={() => void run('close')}
              >
                <X />
              </Icon>
            )}
          </div>
          {error && (
            <p className="error" role="alert">
              <CircleAlert size={16} />
              {error}
            </p>
          )}
          {!available ? (
            <Empty
              icon={Chrome}
              title="没有找到浏览器运行环境"
              desc="Windows 请安装 Edge 或 Chrome，Linux 请安装 Chromium。安装好后重新进入此页。"
            />
          ) : !view ? (
            <div className="browser-blank">
              {busy ? (
                <>
                  <Spinner />
                  <h2>正在打开网页…</h2>
                </>
              ) : (
                <>
                  <div className="orb-icon">
                    <Compass size={33} />
                  </div>
                  <h2>从一个网址开始</h2>
                  <p>
                    粘贴公开链接，或输入关键词在必应搜索。
                    <br />
                    助理不会读取你日常浏览器的账户或历史记录。
                  </p>
                  <button
                    className="subtle small"
                    onClick={() => open('https://api-docs.deepseek.com/zh-cn/')}
                  >
                    <BookOpen size={16} />
                    打开 OmniCore 文档
                    <ChevronRight size={15} />
                  </button>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="browser-caption">
                <strong>{view.title || '网页'}</strong>
                {controls}
              </div>
              <div className="browser-content">
                {frame}
                <div className="browser-aside">
                  <div className="tabs">
                    <button className={tab === 'links' ? 'chosen' : ''} onClick={() => setTab('links')}>
                      本屏链接 {labels(view).length}
                    </button>
                    <button className={tab === 'text' ? 'chosen' : ''} onClick={() => setTab('text')}>
                      页面文字
                    </button>
                  </div>
                  <form
                    className="find-page"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (find.trim()) void run(findMode, { query: find })
                    }}
                  >
                    {view.search && (
                      <select
                        aria-label="查找范围"
                        value={findMode}
                        onChange={(e) => setFindMode(e.target.value as 'search' | 'find')}
                      >
                        <option value="find">页内</option>
                        <option value="search">站内</option>
                      </select>
                    )}
                    <input
                      aria-label={findMode === 'find' ? '页内查找' : '站内搜索'}
                      value={find}
                      onChange={(e) => setFind(e.target.value)}
                      placeholder={findMode === 'find' ? '页内查找' : '公开关键词'}
                    />
                    <Icon
                      label={findMode === 'find' ? '查找下一处' : '站内搜索'}
                      disabled={!find || !!busy}
                      onClick={() => void run(findMode, { query: find })}
                    >
                      <Search />
                    </Icon>
                  </form>
                  <div className="browser-extract">
                    {tab === 'text' ? (
                      <pre className="plain-preview">{view.text || '这一屏没有可提取的文字。'}</pre>
                    ) : labels(view).length ? (
                      labels(view).map((l) => (
                        <button
                          key={l.id}
                          title={l.url || l.text}
                          onClick={() => click(l.id)}
                          disabled={!!busy}
                        >
                          {l.text}
                          {view.external?.includes(l) ? (
                            <ExternalLink size={14} />
                          ) : (
                            <ChevronRight size={15} />
                          )}
                        </button>
                      ))
                    ) : (
                      <p className="subtext">本屏没有可用的链接。试试下翻或查看页面文字。</p>
                    )}
                  </div>
                </div>
              </div>
              <div className="spread">
                <Badge tone="green">独立会话</Badge>
                <div className="row-buttons tight">
                  <button className="bare small" onClick={() => void c.copy(view.text)}>
                    <Copy />
                    复制文字
                  </button>
                  <button className="soft-blue small" onClick={() => void archive()}>
                    <FolderPlus />
                    保存本屏
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
        <p className="subtext">
          点击高亮链接或用滚轮翻页。离开后停止传图，助理仍可在后台执行。每个标签页独立运行，闲置 20
          分钟后关闭。只读公开网页，支持部分站点搜索。跨站访问需确认，暂不支持登录、提交业务表单或下载文件。
        </p>
        {zoom && view && (
          <Dialog
            className="browser-zoom"
            icon={Globe}
            title={view.title || '当前页面'}
            close={() => setZoom(false)}
            footer={controls}
          >
            {frame}
          </Dialog>
        )}
        {external?.url && (
          <Dialog
            title="打开其他网站"
            icon={ShieldCheck}
            close={() => setExternal(undefined)}
            footer={
              <>
                <button className="subtle" onClick={() => setExternal(undefined)}>
                  取消
                </button>
                <button
                  className="primary"
                  onClick={() => {
                    setExternal(undefined)
                    setZoom(false)
                    open(external.url)
                  }}
                >
                  <ExternalLink />
                  打开网址
                </button>
              </>
            }
          >
            <p>你正在离开 {siteName(view?.url || '')}。请核对目标网站。</p>
            <h3>{siteName(external.url)}</h3>
            <pre className="plain-preview">{external.url}</pre>
          </Dialog>
        )}
      </div>
    </div>
  )
}
