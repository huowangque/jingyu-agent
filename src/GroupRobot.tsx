import { useEffect, useState } from 'react'
import { Check, MessageCircle, Monitor, Send } from 'lucide-react'
import { useApp } from './controller'
import { Dialog, Field, Spinner } from './ui'
import { call } from './api'
import type { GroupBot, Service } from './services'
type Review = { name: string; text: string; expires: number; ticket: string }
type Props = { service: Service; kind: GroupBot; draft: string; close: () => void; more: () => void }
const hosts = { wecom: 'qyapi.weixin.qq.com', feishu: 'open.feishu.cn', dingtalk: 'oapi.dingtalk.com' }
export function GroupRobot({ service, kind, draft, close, more }: Props) {
  const c = useApp()
  const [client, setClient] = useState('')
  const [name, setName] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [secret, setSecret] = useState('')
  const [text, setText] = useState(draft)
  const [review, setReview] = useState<Review>()
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('status')
  const [sent, setSent] = useState(false)
  const act = async (action: string) => {
    setBusy(action)
    setError('')
    setSent(false)
    try {
      const body = {
        action,
        provider: kind,
        ...(action === 'save'
          ? { config: { name, endpoint, secret } }
          : action === 'preview'
            ? { text }
            : action === 'send'
              ? { ticket: review?.ticket }
              : {}),
      }
      const result = await call<Review>(
        'group',
        body,
        action === 'send' ? { 'X-OmniCore-Action': 'send-to-group' } : undefined,
      )
      if (action === 'preview') {
        setReview(result)
        return
      }
      if (action === 'send') {
        setReview(undefined)
        setText('')
        setSent(true)
        if (draft && c.draft.endsWith(draft)) c.setDraft('')
        return
      }
      setName('')
      setEndpoint('')
      setSecret('')
      setRemoving(false)
      setClient(result.name ?? '')
    } catch (e) {
      setReview(undefined)
      setError(e instanceof Error ? e.message : '请检查配置。')
    } finally {
      setBusy('')
    }
  }
  useEffect(() => {
    void act('status')
  }, [kind])
  const buttons = (
    <>
      <button
        className="subtle small"
        disabled={!!busy}
        onClick={review ? () => setReview(undefined) : removing ? () => setRemoving(false) : close}
      >
        {review ? '返回修改' : '取消'}
      </button>
      <button
        className="primary small"
        disabled={!!busy || (!client ? !name.trim() || !endpoint : !removing && !text.trim())}
        onClick={() => void act(removing ? 'remove' : review ? 'send' : client ? 'preview' : 'save')}
      >
        {busy ? <Spinner /> : review ? <Send /> : <Check />}
        {removing ? '确认移除' : review ? '确认发送一次' : client ? '核对消息' : '加密保存'}
      </button>
    </>
  )
  return (
    <Dialog
      icon={MessageCircle}
      title={service.name + '群机器人'}
      className="domestic-dialog"
      close={() => {
        if (!busy) close()
      }}
      footer={buttons}
    >
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {review ? (
        <>
          <h3>即将发送到「{review.name}」</h3>
          <pre className="plain-preview">{review.text}</pre>
          <p className="mcp-warn">
            {service.name} · {hosts[kind]}。这会向群内成员发送以上完整消息，确认在 2 分钟内有效。
          </p>
        </>
      ) : removing ? (
        <p>从当前设备移除「{client}」的凭据，历史群消息将保留。</p>
      ) : (
        <>
          <div className="row-buttons">
            <button className="bare small" disabled={!!busy} onClick={more}>
              <Monitor />
              桌面与官网
            </button>
            <button
              className="bare small"
              disabled={!!busy}
              onClick={() => {
                close()
                c.settings('connections', kind)
              }}
            >
              接入 MCP
            </button>
          </div>
          {client ? (
            <>
              <div className="spread">
                <strong>{client}</strong>
                <button className="bare small" onClick={() => setRemoving(true)}>
                  移除配置
                </button>
              </div>
              <Field name="群消息草稿" note={new TextEncoder().encode(text).length + ' / 2000 字节'}>
                <textarea
                  rows={6}
                  value={text}
                  onChange={(e) => {
                    setSent(false)
                    setText(e.target.value)
                  }}
                  placeholder="写好后先核对，确认才会发送。"
                />
              </Field>
              {sent && <p className="subtext">平台已接受发送请求，请在群内确认送达。</p>}
            </>
          ) : busy === 'status' ? (
            <Spinner />
          ) : (
            <>
              <p className="subtext">
                在{service.name}群中创建自定义机器人。凭据只在
                {c.w.status?.mode === 'desktop' ? '本机' : '当前 Linux 主机'}
                加密保存，不参与同步。保存时不发送消息。
              </p>
              <Field name="群名称">
                <input
                  value={name}
                  placeholder="便于核对的名称"
                  maxLength={50}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field name="Webhook 地址" note={'仅接受 ' + hosts[kind] + ' 的官方地址'}>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                />
              </Field>
              {kind !== 'wecom' && (
                <Field name="签名密钥（启用加签时填写）">
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                  />
                </Field>
              )}
            </>
          )}
          {client && <p className="subtext">使用当前设备保存的 Webhook。无法读取历史群消息。</p>}
        </>
      )}
    </Dialog>
  )
}
