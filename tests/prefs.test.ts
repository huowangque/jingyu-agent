import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PREFS,
  PREFS_KEY,
  deliverTaskNotification,
  loadPrefs,
  savePrefs,
} from '../src/prefs'

function installStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial))
  const mock = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, String(v))
    },
    removeItem: (k: string) => {
      data.delete(k)
    },
    clear: () => data.clear(),
  }
  Object.defineProperty(globalThis, 'localStorage', { value: mock, configurable: true })
  return data
}

test('loadPrefs and savePrefs handle defaults, persistence, and invalid values', () => {
  const store = installStorage()
  assert.deepEqual(loadPrefs(), DEFAULT_PREFS)

  const updated = savePrefs({ sendMode: 'steer', notifyMode: 'both' })
  assert.deepEqual(updated, { sendMode: 'steer', notifyMode: 'both' })
  assert.deepEqual(loadPrefs(), { sendMode: 'steer', notifyMode: 'both' })

  store.set(PREFS_KEY, JSON.stringify({ sendMode: 'invalid', notifyMode: 'nope' }))
  assert.deepEqual(loadPrefs(), DEFAULT_PREFS)
})

test('deliverTaskNotification respects silent, toast, sound, desktop, and both modes', () => {
  const toasts: string[] = []
  const toast = (msg: string) => {
    toasts.push(msg)
  }

  deliverTaskNotification({ mode: 'silent', title: 'Done', body: 'Job A', toast })
  assert.equal(toasts.length, 0)

  deliverTaskNotification({ mode: 'toast', title: 'Done', body: 'Job B', toast })
  assert.deepEqual(toasts, ['Done · Job B'])

  deliverTaskNotification({ mode: 'sound', title: 'Done', body: 'Job C', toast })
  assert.equal(toasts.length, 2)

  // Desktop mode falls back to toast when Notification API is unavailable or denied.
  const prevNotif = (globalThis as Record<string, unknown>).Notification
  Object.defineProperty(globalThis, 'Notification', { value: undefined, configurable: true })
  deliverTaskNotification({ mode: 'desktop', title: 'Done', body: 'Fallback', toast })
  assert.equal(toasts.length, 3)

  const desktopCalls: { title: string; body?: string }[] = []
  class MockNotification {
    static permission = 'granted'
    onclick: (() => void) | null = null
    constructor(title: string, opts?: { body?: string }) {
      desktopCalls.push({ title, body: opts?.body })
    }
  }
  Object.defineProperty(globalThis, 'Notification', { value: MockNotification, configurable: true })
  try {
    deliverTaskNotification({ mode: 'desktop', title: 'Task OK', body: 'No toast', toast })
    assert.equal(desktopCalls.length, 1)
    assert.equal(toasts.length, 3)

    deliverTaskNotification({ mode: 'both', title: 'Task Both', body: 'Desktop only', toast })
    assert.equal(desktopCalls.length, 2)
    assert.equal(toasts.length, 3)
  } finally {
    Object.defineProperty(globalThis, 'Notification', { value: prevNotif, configurable: true })
  }
})

test('deliverTaskNotification prefers nativeNotify and falls back cleanly on failure', async () => {
  const toasts: string[] = []
  const nativeCalls: { title: string; body: string; silent: boolean }[] = []
  const toast = (msg: string) => {
    toasts.push(msg)
  }

  const prevNotif = (globalThis as Record<string, unknown>).Notification
  Object.defineProperty(globalThis, 'Notification', { value: undefined, configurable: true })
  try {
    const okRes = await deliverTaskNotification({
      mode: 'desktop',
      title: 'Native OK',
      body: 'Delivered via backend',
      toast,
      nativeNotify: async (title, body, silent) => {
        nativeCalls.push({ title, body, silent })
        return true
      },
    })
    assert.deepEqual(okRes, { delivered: true, channel: 'native' })
    assert.equal(nativeCalls.length, 1)
    assert.equal(nativeCalls[0].silent, true)
    assert.equal(toasts.length, 0)

    const bothRes = await deliverTaskNotification({
      mode: 'both',
      title: 'Native Both',
      body: 'Audio + native',
      toast,
      nativeNotify: async (title, body, silent) => {
        nativeCalls.push({ title, body, silent })
        return true
      },
    })
    assert.deepEqual(bothRes, { delivered: true, channel: 'native' })
    assert.equal(nativeCalls[1].silent, false)
    assert.equal(toasts.length, 0)

    const fallbackToastRes = await deliverTaskNotification({
      mode: 'desktop',
      title: 'Native Fail',
      body: 'Use toast',
      toast,
      nativeNotify: async () => false,
    })
    assert.deepEqual(fallbackToastRes, { delivered: true, channel: 'fallback' })
    assert.equal(toasts.length, 1)

    const bothFallbackRes = await deliverTaskNotification({
      mode: 'both',
      title: 'Both Fail',
      body: 'Use toast fallback',
      toast,
      nativeNotify: async () => false,
    })
    assert.deepEqual(bothFallbackRes, { delivered: true, channel: 'fallback' })
    assert.equal(toasts.length, 2)

    class MockNotification {
      static permission = 'granted'
      onclick: (() => void) | null = null
      constructor(_title: string, _opts?: { body?: string }) {}
    }
    Object.defineProperty(globalThis, 'Notification', { value: MockNotification, configurable: true })
    const browserFallbackRes = await deliverTaskNotification({
      mode: 'desktop',
      title: 'Native Fail Browser OK',
      body: 'Use browser',
      toast,
      nativeNotify: async () => false,
    })
    assert.deepEqual(browserFallbackRes, { delivered: true, channel: 'browser' })
    assert.equal(toasts.length, 2)
  } finally {
    Object.defineProperty(globalThis, 'Notification', { value: prevNotif, configurable: true })
  }
})
