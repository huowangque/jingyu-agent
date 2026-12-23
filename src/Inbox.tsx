import { useState, useEffect, useRef, type FormEvent } from 'react'
import {
  Mail,
  Inbox,
  KeyRound,
  ChevronLeft,
  Clock3,
  MailPlus,
  Plus,
  MailOpen,
  Search,
  Unplug,
  FileText,
  ListChecks,
  RefreshCw,
  Copy,
  ShieldCheck,
  Send,
  Reply,
  FolderPlus,
  PencilLine,
  ChevronRight,
} from 'lucide-react'
import { call } from './api'
import { useApp } from './controller'
import { newRecord, clip, blankTask } from './types'
import { readableTime } from './time'
import { Badge, Dialog, Empty, Field, Icon, Spinner } from './ui'
export type Account = { id: string; address: string; provider: string; canSend: boolean }
export type Draft = { account: string; to: string; subject: string; body: string }
export type Letter = {
  account: string
  uid: number
  validity: number
  at: number
  name: string
  from: string
  subject: string
  text?: string
  seen: boolean
  clipped?: boolean
}
type Review = { ticket: string; draft: Draft; from: string; expires: number }
const mail = <T,>(action: string, data: Record<string, unknown> = {}) =>
  call<T>(
    'mail',
    { action, ...data },
    action === 'send' ? { 'X-OmniCore-Action': 'send-mail' } : undefined,
  )

export function AccountDialog({
  close,
  done,
}: {
  close: () => void
  done: (accounts: Account[]) => void
}) {
  const c = useApp()
  const [address, setAddress] = useState('')
  const [code, setCode] = useState('')
  const [send, setSend] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const connect = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setError('')
    setBusy(true)
    try {
      const result = await mail<Account[]>('connect', {
        code: code.trim(),
        address: address.trim(),
        canSend: send,
      })
      setCode('')
      done(result)
      void c.ag.refresh()
      c.toast('已连接收件箱')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title="连接邮箱"
      icon={Mail}
      close={close}
      footer={
        <>
          <button className="subtle" disabled={busy} onClick={close}>
            取消
          </button>
          <button
            type="submit"
            form="link-mail"
            className="primary"
            disabled={busy || !address || !code}
          >
            {busy ? <Spinner /> : <ShieldCheck />}验证并连接
          </button>
        </>
      }
    >
      <form id="link-mail" onSubmit={connect}>
        <Field name="邮箱地址">
          <input
            autoComplete="off"
            type="email"
            required
            placeholder="name@qq.com 或 name@163.com"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </Field>
        <Field
          name="客户端授权码"
          note="请在邮箱网页版的设置中开启 IMAP/SMTP，再生成授权码。不要填写网页登录密码。"
        >
          <input
            type="password"
            autoComplete="off"
            required
            maxLength={160}
            value={code}
            placeholder="粘贴邮箱服务生成的授权码"
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} />
          额外允许发信，每封邮件都要我确认
        </label>
        <div className="hint">
          <ShieldCheck size={17} />
          授权码会在{c.w.status?.mode === 'desktop' ? '此 Windows 账户' : '这台 Linux 主机'}
          加密保存，不会同步或交给模型。收件箱始终只读。连接邮箱不会自动上传邮件。
        </div>
        <p className="subtext">支持 QQ 邮箱、Foxmail、网易 163、126 和 yeah.net。企业邮箱暂未接入。</p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  )
}

export function Compose({
  draft,
  close,
  readonly = false,
}: {
  draft: Draft
  close: () => void
  readonly?: boolean
}) {
  const c = useApp()
  const [d, setD] = useState(draft)
  const [review, setReview] = useState<Review | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || readonly) return
    setError('')
    setBusy(true)
    try {
      setReview(await mail<Review>('preview', { draft: d }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const send = async () => {
    if (!review || busy || readonly || sent) return
    setBusy(true)
    setError('')
    try {
      const result = await mail<{ sent: boolean }>('send', { ticket: review.ticket })
      if (result.sent) setSent(true)
    } catch (e) {
      setError((e as Error).message + ' 请核对邮箱状态后再决定是否重试。')
      setReview(null)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={sent ? '发信结果' : review ? '请确认发送这封邮件' : '邮件草稿'}
      icon={review ? ShieldCheck : PencilLine}
      close={() => {
        if (!busy) close()
      }}
      className="mail-compose"
      footer={
        <>
          {sent ? (
            <button className="primary" onClick={close}>
              完成
            </button>
          ) : review ? (
            <>
              <button className="subtle" onClick={() => setReview(null)} disabled={busy}>
                返回修改
              </button>
              <button className="primary" onClick={() => void send()} disabled={busy}>
                {busy ? <Spinner /> : <Send />}确认发送
              </button>
            </>
          ) : (
            <>
              <button className="bare small left" disabled={!d.body} onClick={() => void c.copy(d.body)}>
                <Copy />
                复制正文
              </button>
              <button className="subtle" onClick={close}>
                关闭
              </button>
              {!readonly && (
                <button
                  type="submit"
                  form="mail-draft"
                  className="primary"
                  disabled={!d.subject.trim() || !d.body.trim() || !d.to || busy}
                >
                  {busy ? <Spinner /> : <ChevronRight />}核对发信
                </button>
              )}
            </>
          )}
        </>
      }
    >
      {sent ? (
        <div className="hint">
          <ShieldCheck />
          邮件服务器已接受这封信，收件人为 {review?.draft.to}。最终送达情况请查看邮箱。
        </div>
      ) : review ? (
        <>
          <div className="hint">
            这一步会对外发送邮件。请核对收件人、主题和全文。确认在五分钟内有效，只能使用一次。
          </div>
          <p>
            从 {review.from} 发给 <strong>{review.draft.to}</strong>
          </p>
          <h3>{review.draft.subject}</h3>
          <pre className="plain-preview">{review.draft.body}</pre>
        </>
      ) : (
        <form id="mail-draft" onSubmit={save}>
          {readonly && (
            <p className="hint">当前邮箱仅允许阅读，或这份草稿来自其他主机。可复制正文后自行使用。</p>
          )}
          <Field name="收件人">
            <input
              type="email"
              required
              value={d.to}
              onChange={(e) => setD({ ...d, to: e.target.value })}
            />
          </Field>
          <Field name="主题">
            <input
              required
              value={d.subject}
              maxLength={200}
              onChange={(e) => setD({ ...d, subject: e.target.value })}
            />
          </Field>
          <Field name="邮件正文">
            <textarea
              required
              rows={9}
              maxLength={40000}
              value={d.body}
              onChange={(e) => setD({ ...d, body: e.target.value })}
              placeholder="输入或检查回复内容…"
            />
          </Field>
        </form>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </Dialog>
  )
}
export function InboxPanel() {
  const c = useApp()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [account, setAccount] = useState('')
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [messages, setMessages] = useState<Letter[]>([])
  const [message, setMessage] = useState<Letter | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loaded, setLoaded] = useState(false)
  const seq = useRef(0)
  const active = accounts.find((a) => a.id === account)
  const select = (id: string) => {
    seq.current++
    setAccount(id)
    setMessages([])
    setMessage(null)
    setError('')
    setQuery('')
    setFilter(false)
    setLoaded(false)
    setBusy(false)
  }
  const update = (rows: Account[]) => {
    const list = Array.isArray(rows) ? rows : []
    setAccounts(list)
    select(list[0]?.id ?? '')
    setAdding(false)
    void c.ag.refresh()
  }
  useEffect(() => {
    let alive = true
    void mail<Account[]>('accounts')
      .then((rows) => {
        if (alive) {
          const list = Array.isArray(rows) ? rows : []
          setAccounts(list)
          select(list[0]?.id ?? '')
        }
      })
      .catch((e) => {
        if (alive) setError((e as Error).message)
      })
    return () => {
      alive = false
    }
  }, [])
  const read = async (item?: Letter, unread = filter) => {
    const id = ++seq.current
    setBusy(true)
    setError('')
    try {
      const rows = await mail<Letter[]>('inbox', {
        account,
        query: item
          ? { uid: item.uid, validity: item.validity }
          : { limit: 35, unread, keyword: query.trim() },
      })
      if (id !== seq.current) return
      const list = Array.isArray(rows) ? rows : []
      if (item) setMessage(list[0] ?? null)
      else {
        setMessages(list)
        setLoaded(true)
      }
    } catch (e) {
      if (id === seq.current) setError((e as Error).message)
    } finally {
      if (id === seq.current) setBusy(false)
    }
  }
  const disconnect = () =>
    c.setModal({
      type: 'confirm',
      title: '断开邮箱',
      body:
        '移除 ' +
        active?.address +
        ' 的加密授权码和待发送确认。已归档内容和任务记录仍保留。有关定时任务会失去这个邮箱的访问权限。',
      ok: '断开',
      danger: true,
      run: () =>
        void mail<Account[]>('disconnect', { account })
          .then(update)
          .catch((e) => setError((e as Error).message)),
    })
  const agent = (schedule = false) => {
    if (c.ag.remote) c.ag.choose(false)
    c.openAgent({
      mode: 'mail',
      schedule,
      mailAccounts: [account],
      mailQuery: query,
      unreadMail: schedule || filter,
    })
  }
  const body = message
    ? [
        message.subject,
        message.name + ' <' + message.from + '>',
        readableTime(new Date(message.at)),
        '',
        message.text,
      ].join('\n')
    : ''
  return (
    <div className="inbox-panel">
      <div className="spread">
        <div className="row-buttons">
          <h2>我的邮箱</h2>
          <Badge tone="gray">{c.w.status?.mode === 'desktop' ? 'Windows 本机' : 'Linux 主机'}</Badge>
        </div>
        <button className="soft-blue small" onClick={() => setAdding(true)}>
          <Plus />
          连接邮箱
        </button>
      </div>
      <div className="accounts">
        {accounts.map((a) => (
          <button
            key={a.id}
            className={'pane account' + (account === a.id ? ' chosen' : '')}
            onClick={() => select(a.id)}
          >
            <span className="mini-icon">
              <Mail />
            </span>
            <span>
              <strong>{a.provider}</strong>
              <small>{a.address}</small>
            </span>
            <Badge tone={a.canSend ? 'orange' : 'green'}>{a.canSend ? '确认后发信' : '只读'}</Badge>
          </button>
        ))}
      </div>
      {!active ? (
        <div className="pane">
          <Empty
            icon={MailOpen}
            title={'让' + c.w.profile.name + '帮你处理来信'}
            desc="连接 QQ 或网易邮箱，提取重点、整理未读邮件、起草回复，或每个工作日交付一份收件箱简报。"
          >
            <button className="primary" onClick={() => setAdding(true)}>
              <KeyRound />
              连接第一个邮箱
            </button>
          </Empty>
          <p className="hint">
            <ShieldCheck size={18} />
            授权码仅在当前主机加密保存。默认只读，不改变原邮件。将邮件交给模型前，请核对你授权的账号和范围。
          </p>
        </div>
      ) : (
        <section className="pane">
          <div className="spread">
            <div className="row-buttons">
              <button className="primary small" onClick={() => agent(false)}>
                <ListChecks />
                整理收件箱
              </button>
              <button className="subtle small" onClick={() => agent(true)}>
                <Clock3 />
                定时简报
              </button>
              {active.canSend && (
                <button
                  className="subtle small"
                  onClick={() => setDraft({ account, to: '', subject: '', body: '' })}
                >
                  <MailPlus />
                  写邮件
                </button>
              )}
            </div>
            <Icon label="断开邮箱" onClick={disconnect}>
              <Unplug />
            </Icon>
          </div>
          {!message ? (
            <>
              <form
                className="mail-search"
                onSubmit={(e) => {
                  e.preventDefault()
                  void read()
                }}
              >
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={filter}
                    onChange={(e) => {
                      setFilter(e.target.checked)
                      void read(undefined, e.target.checked)
                    }}
                  />
                  只看未读
                </label>
                <input
                  aria-label="按主题查找"
                  maxLength={98}
                  placeholder="按邮件主题检索"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <button className="subtle small" disabled={busy} type="submit">
                  {busy ? <Spinner /> : query ? <Search /> : <RefreshCw />}
                  {query ? '搜索' : '读取邮件'}
                </button>
              </form>
              {messages.map((m) => (
                <button className="letter" disabled={busy} key={m.uid} onClick={() => void read(m)}>
                  {m.seen ? <MailOpen size={17} /> : <Mail size={17} color="#367bff" />}
                  <span>
                    <strong>{m.subject}</strong>
                    <small>{m.name || m.from}</small>
                  </span>
                  <time>{readableTime(new Date(m.at))}</time>
                </button>
              ))}
              {!messages.length && !busy && (
                <Empty
                  icon={Inbox}
                  title={loaded ? '没有符合条件的邮件' : '准备好后点“读取邮件”'}
                  desc={
                    loaded
                      ? '可以切换未读筛选或更换检索词。'
                      : '只读取最近 35 封邮件的标题和发件人，点开后才读取正文。'
                  }
                />
              )}
            </>
          ) : (
            <>
              <button className="bare small" onClick={() => setMessage(null)}>
                <ChevronLeft />
                收件箱
              </button>
              <h2>{message.subject}</h2>
              <p className="subtext">
                {message.name} · {message.from} · {readableTime(new Date(message.at))}
              </p>
              <pre className="plain-preview">{message.text}</pre>
              {message.clipped && <p className="subtext">邮件较长，仅提取部分正文。</p>}
              <div className="row-buttons">
                <button
                  className="subtle small"
                  onClick={() =>
                    setDraft({ account, to: message.from, subject: 'Re: ' + message.subject, body: '' })
                  }
                >
                  <Reply />
                  写回复
                </button>
                <button
                  className="soft-blue small"
                  onClick={() =>
                    c.openAgent({
                      mode: 'digest',
                      goal: '提取来信要点和待办，等我确认后再加入日程，并起草一段回复。',
                      files: [{ name: clip(message.subject, 120) + '.txt', content: body }],
                    })
                  }
                >
                  <FileText />
                  交给{c.w.profile.name}
                </button>
                <button
                  className="subtle small"
                  onClick={() =>
                    void c.w
                      .commit(
                        newRecord('document', {
                          name: clip(message.subject, 120) + '.txt',
                          text: body,
                          active: true,
                        }),
                      )
                      .then((ok) => {
                        if (ok) c.toast('已加入资料库')
                      })
                  }
                >
                  <FolderPlus />
                  归档文字
                </button>
                <button
                  className="bare small"
                  onClick={() =>
                    c.editTask({ ...blankTask, text: '跟进邮件 · ' + clip(message.subject, 100) })
                  }
                >
                  <Plus />
                  跟进
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {adding && <AccountDialog close={() => setAdding(false)} done={update} />}
      {draft && <Compose draft={draft} readonly={!active?.canSend} close={() => setDraft(null)} />}
    </div>
  )
}
