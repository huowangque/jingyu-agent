import { useEffect, useState } from 'react'
import { request } from './api'

export interface LiveFrame {
  revision?: string
  image: string
  title?: string
  url?: string
  progress?: number
}

declare global {
  interface Window {
    xiaojingHidden?: boolean
  }
}

// The front end is the browser's visible surface. The scheduling connection
// is independent: aborting the live stream never aborts the user's task.
export function useBrowserSurface(
  scope: string,
  remote: boolean,
  target: string | number | undefined,
  active = true,
) {
  const key = target === undefined ? '' : String(remote) + '/' + scope + '/' + target
  const [display, setDisplay] = useState<{ key: string; frame?: LiveFrame; online: boolean }>({
    key: '',
    online: false,
  })
  useEffect(() => {
    if (!key || !active) return
    let closed = false,
      controller: AbortController | undefined,
      timer: number | undefined
    let hidden = false,
      delay = 170
    const visible = () => !hidden && !closed && !document.hidden && !window.xiaojingHidden
    const markOffline = () =>
      setDisplay((last) => (last.key === key && last.online ? { ...last, online: false } : last))
    const connect = async () => {
      if (!visible() || controller) return
      const session = new AbortController()
      controller = session
      const renew = window.setTimeout(() => session.abort(), 32000)
      try {
        const body = {
          action: 'browser-live',
          scope,
          ...(typeof target === 'string' ? { id: target } : { panel: target }),
        }
        const res = await request('agent/command' + (remote ? '?remote=1' : ''), body, {
          signal: session.signal,
        })
        if (!res.body || !res.headers.get('Content-Type')?.startsWith('application/x-ndjson')) return
        const messages = res.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        try {
          while (visible() && !session.signal.aborted) {
            const { value, done } = await messages.read()
            if (done || !visible() || session.signal.aborted) break
            buffer += value
            const lines = buffer.split('\n')
            buffer = lines.pop() ?? ''
            if (buffer.length > 3000000) throw Error('画面过大')
            let newest: LiveFrame | undefined
            for (const line of lines) {
              if (!line) continue
              const next = JSON.parse(line)
              if (typeof next.image === 'string' && next.image.startsWith('/9j/')) newest = next
            }
            if (newest) {
              delay = 40
              setDisplay({ key, frame: newest, online: true })
            }
          }
        } finally {
          void messages.cancel().catch(() => {})
        }
      } catch {
        if (!session.signal.aborted && controller === session) markOffline()
      } finally {
        window.clearTimeout(renew)
        if (controller === session) {
          controller = undefined
          if (visible()) {
            timer = window.setTimeout(() => void connect(), delay)
            delay = Math.min(1800, Math.ceil(delay * 1.6))
          }
        }
      }
    }
    const pause = () => {
      window.clearTimeout(timer)
      controller?.abort()
      controller = undefined
      if (!closed) markOffline()
    }
    const update = () => {
      if (visible()) void connect()
      else pause()
    }
    const hide = () => {
      hidden = true
      pause()
    }
    const show = () => {
      hidden = false
      update()
    }
    document.addEventListener('visibilitychange', update)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    window.addEventListener('xiaojing:visibility', update)
    update()
    return () => {
      closed = true
      pause()
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', show)
      window.removeEventListener('xiaojing:visibility', update)
    }
  }, [key, scope, remote, target, active])
  return display.key === key
    ? { ...display, online: active && display.online }
    : { online: false, frame: undefined }
}
