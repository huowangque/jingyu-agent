import { useEffect, useState } from 'react'
import {
  Mail,
  Monitor,
  Copy,
  ArrowUpRight,
  ClipboardList,
  MessageCircle,
  MessagesSquare,
  FileText,
  ScanText,
  RefreshCw,
  ShieldCheck,
  Bot,
  ChevronRight,
  Unplug,
  Check,
  Download,
  PenLine,
  FolderPlus,
  MousePointerClick,
} from 'lucide-react'
import { useApp } from './controller'
import { ServicePanel } from './Domestic'
import { InboxPanel } from './Inbox'
import { call } from './api'
import { Badge, Dialog, Empty, Field, Spinner } from './ui'
import { newRecord, clip } from './types'
import type { SoftwareRequest } from './intent'

type Group = NonNullable<SoftwareRequest['app']>
type WindowInfo = { id: string; process: string; title: string; group: Group }
type Control = { id: string; label: string; kind: 'press' | 'fill' | 'send' }
type View = { window: WindowInfo; text: string; controls: Control[]; notice?: string; revision: string }
type Approval = {
  action: {
    action: Control['kind']
    window: WindowInfo
    value: string
    control: Control
    target: string
  }
  expires: number
  ticket: string
}
const names = { wechat: '微信', qq: 'QQ', editor: '记事本', office: '办公软件' }
const details = {
  wechat: '聊天窗口',
  qq: 'QQ 与 TIM',
  editor: '文本与草稿',
  office: 'WPS、Office、飞书等',
}
const logo = { wechat: MessagesSquare, qq: MessageCircle, editor: PenLine, office: FileText }
const actionNames = { press: '点击控件', fill: '填入草稿', send: '发送消息' }
const windows = <T,>(action: string, data: Record<string, unknown> = {}) =>
  call<T>(
    'windows',
    { action, ...data },
    action === 'apply' ? { 'X-Xiaojing-Action': 'apply-control' } : undefined,
  )

function WindowsPanel() {
  const c = useApp()
  const native = c.w.status?.mode === 'desktop'
  const [filter, setFilter] = useState<Group | ''>(c.software?.app ?? '')
  const [list, setList] = useState<WindowInfo[] | null>(null)
  const [selected, setSelected] = useState<WindowInfo>()
  const [view, setView] = useState<View | null>(null)
  const [approval, setApproval] = useState<Approval | null>(null)
  const [content, setContent] = useState('')
  const [draft, setDraft] = useState(c.software?.value ?? '')
  const [target, setTarget] = useState(c.software?.target ?? '')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [writing, setWriting] = useState(!!draft)
  const filtered = (list ?? []).filter((w) => !filter || w.group === filter)
  const label = selected?.process || (filter ? names[filter] : '应用')
  useEffect(
    () => () => {
      if (native) void windows('release').catch(() => {})
    },
    [native],
  )
  const reset = () => {
    setView(null)
    setContent('')
    setError('')
    setApproval(null)
    setNotice('')
    setSelected(undefined)
  }
  const run = async (action: string, button?: Control) => {
    if (busy || !native) return
    setBusy(action)
    setError('')
    setNotice('')
    try {
      if (action === 'release' || action === 'list') {
        reset()
        setList(null)
        if (action === 'release') {
          await windows('release')
          setDraft('')
          setTarget('')
          return
        }
        const r = await windows<{ windows?: WindowInfo[] }>('list')
        setList(r.windows ?? [])
        return
      }
      if (!selected) return
      if (action === 'focus') {
        await windows('focus', { window: selected.id })
        setNotice('已请求显示原应用，请切换过去核对。')
        return
      }
      if (action === 'prepare') {
        const result = await windows<Approval>('prepare', {
          control: button?.id,
          revision: view?.revision,
          value: draft,
          target,
        })
        setApproval(result)
        return
      }
      if (action === 'apply') {
        const result = await windows<View>('apply', { ticket: approval?.ticket })
        if (approval?.action.action === 'send') {
          setDraft('')
          setTarget('')
        }
        setApproval(null)
        setView(null)
        setContent('')
        setNotice(result.notice || '请在原应用检查操作结果。')
        return
      }
      setView(null)
      setContent('')
      const result = await windows<View>(action, { window: selected.id })
      setView(result)
      setContent(result.text)
      setNotice(result.notice ?? '')
    } catch (e) {
      if (action === 'apply') {
        setApproval(null)
        setView(null)
      }
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const identify = () =>
    c.setModal({
      type: 'confirm',
      title: '识别所选窗口',
      body:
        '只对「' +
        selected?.title +
        '」的整个窗口做一次本机文字识别，可能包括侧栏和私密消息。图片不会上传或另存。请先遮蔽或关闭敏感内容。',
      ok: '本机识字',
      run: () => void run('ocr'),
    })
  const archive = async () => {
    const name = label + ' · ' + clip(selected?.title || '文字摘录', 65) + '.txt'
    if (!content.trim()) return
    if (await c.w.commit(newRecord('document', { name, text: content.trim(), active: true })))
      c.toast('文字已归档至资料库', () => c.memories(true), '查看')
  }
  const organize = () => {
    if (c.ag.remote) c.ag.choose(false)
    const goal = c.software?.goal || '整理重点和需要跟进的行动项，给出一份回复草稿。'
    c.openAgent({
      mode: 'digest',
      goal: goal + ' 等我确认后再添加待办，不要自动归档，不要发送。',
      files: [{ name: label + '窗口摘录.txt', content: content.trim() }],
    })
  }
  const preview = (control: Control) => (
    <button
      key={control.id}
      className="subtle small"
      disabled={
        !!busy ||
        (control.kind !== 'press' && (!draft.trim() || draft.length > 4000)) ||
        (control.kind === 'send' && !target.trim())
      }
      onClick={() => void run('prepare', control)}
    >
      {control.kind === 'press' ? <MousePointerClick /> : <ShieldCheck />}
      {control.kind === 'press' ? control.label : control.kind === 'fill' ? '核对并填入' : '核对发送'}
    </button>
  )
  const choices = view?.controls ?? []
  const inputChoices = choices.filter((a) => a.kind !== 'press')
  const outgoing = inputChoices.some((a) => a.kind === 'send')
  return (
    <div className="window-tools">
      <div className="app-groups">
        {(Object.keys(names) as Group[]).map((g) => {
          const Image = logo[g]
          return (
            <button
              key={g}
              disabled={!!busy}
              aria-pressed={filter === g}
              className={'pane app-group ' + g + (filter === g ? ' chosen' : '')}
              onClick={() => {
                setFilter(filter === g ? '' : g)
                if (selected) reset()
              }}
            >
              <span className="mini-icon">
                <Image />
              </span>
              <span>
                <strong>{names[g]}</strong>
                <small>{details[g]}</small>
              </span>
            </button>
          )
        })}
      </div>
      {!native ? (
        <section className="pane install-app">
          <div className="row-buttons">
            <Monitor />
            <h2>在 Windows 客户端操作软件</h2>
          </div>
          <p>
            在电脑上打开微信、QQ 或办公软件，选择一个窗口，读取可见文字或核对草稿。Linux
            网页端不会访问你的桌面。也可以先粘贴文字试用。
          </p>
          {c.w.status?.downloads && (
            <div className="row-buttons">
              <a className="primary small" href="/downloads/XiaoJing-Windows-x64.zip" download>
                <Download />
                Windows x64
              </a>
              <a className="subtle small" href="/downloads/XiaoJing-Windows-ARM64.zip" download>
                <Download />
                ARM64
              </a>
            </div>
          )}
        </section>
      ) : (
        <>
          <div className="spread">
            <div className="row-buttons">
              <h2>选择已打开的窗口</h2>
              <Badge tone="gray">本机</Badge>
            </div>
            <div className="row-buttons">
              {list && (
                <button className="bare small" disabled={!!busy} onClick={() => void run('release')}>
                  <Unplug />
                  结束接管
                </button>
              )}
              <button className="primary small" disabled={!!busy} onClick={() => void run('list')}>
                {busy === 'list' ? <Spinner /> : <RefreshCw />}
                {list ? '刷新窗口' : '查找窗口'}
              </button>
            </div>
          </div>
          {!list ? (
            <p className="hint">
              <ShieldCheck />
              仅列出支持的应用和主窗口标题。选中后才能读取。不会在后台监听消息。
            </p>
          ) : !filtered.length ? (
            <Empty
              icon={Monitor}
              title={'没有找到' + (filter ? names[filter] : '可用') + '窗口'}
              desc="请登录应用并让主窗口显示在桌面，然后刷新。部分版本不支持辅助功能，可以粘贴文字。"
            />
          ) : (
            <div className="win-apps">
              {filtered.map((win) => (
                <button
                  key={win.id}
                  disabled={!!busy}
                  className={'pane' + (selected?.id === win.id ? ' chosen' : '')}
                  onClick={() => {
                    reset()
                    setSelected(win)
                  }}
                >
                  <Monitor />
                  <span>
                    <strong>{win.title}</strong>
                    <small>{win.process}</small>
                  </span>
                  {win.id === selected?.id ? <Check /> : <ChevronRight />}
                </button>
              ))}
            </div>
          )}
          {selected && (
            <section className="pane window-controls">
              <div className="spread">
                <h2>{selected.title}</h2>
                <button className="bare small" disabled={!!busy} onClick={() => void run('focus')}>
                  显示原窗口
                  <ArrowUpRight />
                </button>
              </div>
              <div className="row-buttons">
                <button className="soft-blue small" disabled={!!busy} onClick={() => void run('read')}>
                  {busy === 'read' ? <Spinner /> : <ClipboardList />}读取窗口
                </button>
                <button className="subtle small" disabled={!!busy} onClick={identify}>
                  {busy === 'ocr' ? <Spinner /> : <ScanText />}本机识字
                </button>
                {choices.filter((x) => x.kind === 'press').map(preview)}
              </div>
              <p className="subtext">只操作应用公开的辅助功能控件。窗口变化或五分钟后需要重新读取。</p>
            </section>
          )}
          {notice && (
            <p role="status" className="hint">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </>
      )}
      {!writing && (
        <section className="pane window-controls">
          <Field
            name={view ? '检查可用文字' : '粘贴聊天记录或窗口文字'}
            note="请先移除无关的个人信息。开始任务后，所选内容将保存在任务记录中。使用 DeepSeek 会把这些文字交给模型。"
          >
            <textarea
              rows={view ? 9 : 5}
              maxLength={60000}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="粘贴需要整理的部分，或在 Windows 客户端读取选中窗口…"
            />
          </Field>
          <div className="row-buttons">
            <button className="primary small" disabled={!content.trim()} onClick={organize}>
              <Bot />
              交给{c.profile.name}整理
            </button>
            <button className="subtle small" disabled={!content.trim()} onClick={() => void archive()}>
              <FolderPlus />
              归档文字
            </button>
            <button className="bare small" onClick={() => setWriting(true)}>
              <PenLine />
              写草稿
            </button>
          </div>
        </section>
      )}
      {(writing || !!inputChoices.length) && (
        <section className="pane window-controls">
          <div className="spread">
            <h2>{label}草稿</h2>
            {writing && (
              <button className="bare small" onClick={() => setWriting(false)}>
                查看摘录
              </button>
            )}
          </div>
          <Field
            name="草稿正文"
            note="在空白输入框中填入草稿后，请检查原应用，再重新读取窗口。仅当能核实会话和草稿全文时才可确认发送。"
          >
            <textarea
              rows={5}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="准备填入原应用的文字…"
            />
          </Field>
          {draft.length > 4000 && <p className="error">请将草稿缩短到 4,000 字以内，或直接复制。</p>}
          {outgoing && (
            <Field name="当前会话的完整名称">
              <input
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="请输入会话顶部显示的名称"
                autoComplete="off"
              />
            </Field>
          )}
          <div className="row-buttons">
            {inputChoices.map(preview)}
            <button
              className="soft-blue small"
              disabled={!draft.trim()}
              onClick={() => void c.copy(draft)}
            >
              <Copy />
              复制草稿
            </button>
          </div>
          {!inputChoices.length && (
            <p className="subtext">
              {!native
                ? '请复制到原应用核对。'
                : view
                  ? '没有找到可安全操作的输入框，请复制后自行粘贴。'
                  : '请先选择并读取窗口，或直接复制草稿。'}
            </p>
          )}
        </section>
      )}
      {approval && (
        <Dialog
          title={'确认' + actionNames[approval.action.action]}
          icon={ShieldCheck}
          close={() => {
            if (!busy) setApproval(null)
          }}
          footer={
            <>
              <button className="subtle" disabled={!!busy} onClick={() => setApproval(null)}>
                取消
              </button>
              <button className="primary" disabled={!!busy} onClick={() => void run('apply')}>
                {busy ? <Spinner /> : <Check />}确认{actionNames[approval.action.action]}
              </button>
            </>
          }
        >
          <h3>{approval.action.window.title}</h3>
          <p className="subtext">
            {approval.action.window.process} · {approval.action.control.label}
          </p>
          {approval.action.target && (
            <p>
              即将发给 <strong>{approval.action.target}</strong>
            </p>
          )}
          {approval.action.value && <pre className="plain-preview">{approval.action.value}</pre>}
          <p className="hint">
            {approval.action.action === 'send'
              ? '这一步会向对方发送消息，请核对联系人和全文。'
              : '只执行上面这一步，不会自动发送。'}
            本次确认在 90 秒内有效。
          </p>
        </Dialog>
      )}
    </div>
  )
}

export function Apps() {
  const c = useApp()
  const [tab, setTab] = useState<'domestic' | 'mail' | 'windows'>(
    c.software ? 'windows' : c.inboxFirst ? 'mail' : 'domestic',
  )
  useEffect(() => {
    if (c.software) setTab('windows')
    else if (c.inboxFirst) setTab('mail')
  }, [c.software, c.inboxFirst])
  return (
    <div className="page">
      <div className="page-inner apps-page">
        <div className="page-head">
          <div>
            <h1>应用接管</h1>
          </div>
          <button className="subtle small" onClick={() => c.settings('connections')}>
            接入服务
            <ChevronRight />
          </button>
        </div>
        <div className="tabs primary-tabs apps-tabs">
          <button className={tab === 'domestic' ? 'chosen' : ''} onClick={() => setTab('domestic')}>
            <MessagesSquare />
            国内服务
          </button>
          <button className={tab === 'mail' ? 'chosen' : ''} onClick={() => setTab('mail')}>
            <Mail />
            邮箱
          </button>
          <button className={tab === 'windows' ? 'chosen' : ''} onClick={() => setTab('windows')}>
            <Monitor />
            Windows 软件
          </button>
        </div>
        {tab === 'domestic' ? <ServicePanel /> : tab === 'mail' ? <InboxPanel /> : <WindowsPanel />}
      </div>
    </div>
  )
}
