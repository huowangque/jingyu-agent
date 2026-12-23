import type { Toast } from './types'

export type SendMode = 'steer' | 'queue'
export type NotifyMode = 'toast' | 'desktop' | 'sound' | 'both' | 'silent'
export type AppPrefs = { sendMode: SendMode; notifyMode: NotifyMode }

export const PREFS_KEY = 'oc:app-prefs'
export const DEFAULT_PREFS: AppPrefs = { sendMode: 'queue', notifyMode: 'toast' }

const SEND_MODES = new Set<string>(['steer', 'queue'])
const NOTIFY_MODES = new Set<string>(['toast', 'desktop', 'sound', 'both', 'silent'])

export function loadPrefs(): AppPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')
    return {
      sendMode: SEND_MODES.has(raw?.sendMode) ? (raw.sendMode as SendMode) : DEFAULT_PREFS.sendMode,
      notifyMode: NOTIFY_MODES.has(raw?.notifyMode)
        ? (raw.notifyMode as NotifyMode)
        : DEFAULT_PREFS.notifyMode,
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function savePrefs(patch: Partial<AppPrefs>): AppPrefs {
  const cur = loadPrefs()
  const next: AppPrefs = {
    sendMode: patch.sendMode && SEND_MODES.has(patch.sendMode) ? patch.sendMode : cur.sendMode,
    notifyMode:
      patch.notifyMode && NOTIFY_MODES.has(patch.notifyMode) ? patch.notifyMode : cur.notifyMode,
  }
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next))
  } catch {}
  return next
}

export function playCompletionChime(): void {
  try {
    const Ctx =
      (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
        .AudioContext ||
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const now = ctx.currentTime
    const notes = [523.25, 659.25]
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.11)
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11)
      gain.gain.exponentialRampToValueAtTime(0.07, now + idx * 0.11 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.18)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.11)
      osc.stop(now + idx * 0.11 + 0.2)
    })
    window.setTimeout(() => void ctx.close().catch(() => {}), 500)
  } catch {}
}

export type NotifyChannel = 'silent' | 'toast' | 'sound' | 'native' | 'browser' | 'fallback'
export type NotifyResult = { delivered: boolean; channel: NotifyChannel }

export function deliverTaskNotification(opts: {
  mode: NotifyMode
  title: string
  body: string
  toast: Toast
  onAction?: () => void
  actionLabel?: string
  nativeNotify?: (title: string, body: string, silent: boolean) => Promise<boolean>
}): Promise<NotifyResult> {
  const { mode, title, body, toast, onAction, actionLabel, nativeNotify } = opts
  if (mode === 'silent') return Promise.resolve({ delivered: false, channel: 'silent' })
  const text = title + (body ? ' · ' + body : '')
  const fireDesktop = (): boolean => {
    try {
      const N = (globalThis as unknown as { Notification?: typeof Notification }).Notification
      if (!N || N.permission !== 'granted') return false
      const n = new N(title, { body, icon: '/logo.svg' })
      if (onAction) {
        n.onclick = () => {
          try {
            window.focus()
          } catch {}
          onAction()
        }
      }
      return true
    } catch {
      return false
    }
  }
  if (mode === 'toast') {
    toast(text, onAction, actionLabel)
    return Promise.resolve({ delivered: true, channel: 'toast' })
  }
  if (mode === 'sound') {
    playCompletionChime()
    toast(text, onAction, actionLabel)
    return Promise.resolve({ delivered: true, channel: 'sound' })
  }
  if (mode === 'both') playCompletionChime()
  if (nativeNotify) {
    return nativeNotify(title, body, mode === 'desktop')
      .catch(() => false)
      .then((ok): NotifyResult => {
        if (ok) return { delivered: true, channel: 'native' }
        if (fireDesktop()) return { delivered: true, channel: 'browser' }
        toast(text, onAction, actionLabel)
        return { delivered: true, channel: 'fallback' }
      })
  }
  if (fireDesktop()) return Promise.resolve({ delivered: true, channel: 'browser' })
  toast(text, onAction, actionLabel)
  return Promise.resolve({ delivered: true, channel: 'fallback' })
}
