import test from 'node:test'
import assert from 'node:assert/strict'
import { M3_SEEDS, applyTheme, loadTheme } from '../src/theme.ts'

test('M3_SEEDS exposes 5 unique Material You palettes', () => {
  assert.equal(M3_SEEDS.length, 5)
  const ids = new Set(M3_SEEDS.map((s) => s.id))
  assert.equal(ids.size, 5)
  for (const s of M3_SEEDS) {
    assert.match(s.primary, /^#[0-9A-Fa-f]{6}$/)
    assert.match(s.container, /^#[0-9A-Fa-f]{6}$/)
    assert.match(s.tertiary, /^#[0-9A-Fa-f]{6}$/)
    assert.match(s.surfaceLight, /^#[0-9A-Fa-f]{6}$/)
    assert.match(s.surfaceDark, /^#[0-9A-Fa-f]{6}$/)
  }
})

test('loadTheme and applyTheme fall back safely and persist selections', () => {
  const store = new Map<string, string>()
  const prevStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
    },
  })
  try {
    assert.deepEqual(loadTheme(), { seed: 'sage', mode: 'light' })
    applyTheme('indigo', 'dark')
    assert.deepEqual(loadTheme(), { seed: 'indigo', mode: 'dark' })
    store.set('oc:m3-seed', 'invalid')
    store.set('oc:m3-mode', 'neon')
    assert.deepEqual(loadTheme(), { seed: 'sage', mode: 'light' })
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      })
    }
  }
})
