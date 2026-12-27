import { Face } from './Faces'
import { memo, useEffect, useMemo, useRef, type ReactNode, type ButtonHTMLAttributes, type MouseEvent } from 'react'
import { Check, Copy, LoaderCircle, X, type LucideIcon } from 'lucide-react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { useApp } from './controller'
import { call, copyText } from './api'
import { normalizeMathDelimiters } from './markdownMath'
import { parseDiffLines } from './traceFormat'

export function Icon({
  label,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" title={label} aria-label={label} className={'icon-btn ' + className} {...rest}>
      {children}
    </button>
  )
}
export function Switch({
  value,
  set,
  label,
  disabled = false,
}: {
  value: boolean
  set: (v: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      className="switch"
      type="button"
      disabled={disabled}
      role="switch"
      aria-label={label}
      aria-checked={value}
      onClick={() => set(!value)}
    >
      <span />
    </button>
  )
}
export function Spinner() {
  return <LoaderCircle className="spin" aria-label="处理中" size={18} />
}
export function Empty({
  icon: Img,
  title,
  desc,
  children,
}: {
  icon: LucideIcon
  title: string
  desc: string
  children?: ReactNode
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Img size={28} />
      </div>
      <h3>{title}</h3>
      <p>{desc}</p>
      {children}
    </div>
  )
}
export function Dialog({
  title,
  icon: Img,
  children,
  close,
  className = '',
  footer,
}: {
  title: string
  icon?: LucideIcon
  children: ReactNode
  close: () => void
  className?: string
  footer?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    const focusTarget = el.querySelector<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>(
      '[data-autofocus]',
    )
    if (focusTarget) focusTarget.focus({ preventScroll: true })
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={'dialog ' + className}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="dialog-inner">
        <header className="dialog-title">
          <h2>
            {Img && <Img size={21} />}
            {title}
          </h2>
          <Icon label="关闭" onClick={close}>
            <X />
          </Icon>
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-footer">{footer}</div>}
      </div>
    </dialog>
  )
}
export function Field({ name, children, note }: { name: string; children: ReactNode; note?: string }) {
  return (
    <label className="field">
      <span>{name}</span>
      {children}
      {note && <small>{note}</small>}
    </label>
  )
}
export function RowOption({
  label,
  desc,
  children,
}: {
  label: string
  desc?: string
  children: ReactNode
}) {
  return (
    <div className="option">
      <div>
        <strong>{label}</strong>
        {desc && <p>{desc}</p>}
      </div>
      {children}
    </div>
  )
}
export function Badge({ children, tone = 'blue' }: { children: ReactNode; tone?: string }) {
  return <span className={'badge ' + tone}>{children}</span>
}
export function SafeLink({ href, children }: { href?: string; children: ReactNode }) {
  const app = useApp()
  if (!href || !/^https?:\/\/[^\s]+$/i.test(href)) return <span>{children}</span>
  let host: string
  try {
    const u = new URL(href)
    if (u.username || u.password) return <span>{children}</span>
    host = u.hostname
  } catch {
    return <span>{children}</span>
  }
  const click = (e: MouseEvent) => {
    if (app.w.status?.mode === 'desktop') {
      e.preventDefault()
      void call(
        'desktop',
        { action: 'open-link', url: href },
        { 'X-OmniCore-Action': 'open-link' },
      ).catch(async () => {
        try {
          await copyText(href)
          app.toast('已复制链接，可粘贴到浏览器访问 ' + host)
        } catch {
          app.toast('打不开网站，请检查默认浏览器')
        }
      })
    }
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" title={host} onClick={click}>
      {children}
    </a>
  )
}
const markdownComponents: Components = {
  a: ({ href, children }) => <SafeLink href={href}>{children}</SafeLink>,
  img: ({ alt }) => <i>{alt || '图片'}</i>,
  table: ({ children }) => (
    <div className="table-scroll">
      <table>{children}</table>
    </div>
  ),
  pre: ({ children }) => (
    <pre>
      <button
        className="copy-code"
        type="button"
        aria-label="复制代码"
        title="复制代码"
        onClick={(e) => {
          const b = e.currentTarget
          void copyText(b.parentElement?.querySelector('code')?.textContent ?? '')
            .then(() => {
              b.classList.add('copied')
              setTimeout(() => b.classList.remove('copied'), 1600)
            })
            .catch(() => {})
        }}
      >
        <Copy size={15} />
        <Check size={15} />
      </button>
      {children}
    </pre>
  ),
}
const remarkPlugins: Options['remarkPlugins'] = [remarkMath, remarkGfm]
const rehypePlugins: Options['rehypePlugins'] = [
  [rehypeKatex, { throwOnError: false, strict: 'ignore' }],
]
export const DiffCodeView = memo(function DiffCodeView({
  text,
  className = '',
}: {
  text: string
  className?: string
}) {
  const lines = useMemo(() => parseDiffLines(text), [text])
  return (
    <div className={'diff-code' + (className ? ' ' + className : '')} role="region" aria-label="代码差异视图">
      {lines.map((line, i) => (
        <div className={'diff-line ' + line.kind} key={i}>
          {line.text || ' '}
        </div>
      ))}
    </div>
  )
})

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={markdownComponents}
        skipHtml
      >
        {normalizeMathDelimiters(text)}
      </ReactMarkdown>
    </div>
  )
})
export function Avatar({ small = false }: { small?: boolean }) {
  return <img className={'avatar' + (small ? ' small' : '')} src="/avatar.svg" alt="" />
}
export function Whale() {
  const c = useApp()
  return (
    <button className="whale-icon" aria-label="打开浏览器" title="打开浏览器" onClick={c.browse}>
      <Face avatar={c.profile.avatar} size={34} />
    </button>
  )
}
