import test from 'node:test'
import assert from 'node:assert/strict'
import { M3_SEEDS, UI_FONT_PRESETS, UI_ZOOM_OPTIONS, applyTheme, applyZoom, loadTheme, loadZoom } from '../src/theme.ts'

test('M3_SEEDS exposes 6 unique mineral color themes', () => {
  assert.equal(M3_SEEDS.length, 6)
  const ids = new Set(M3_SEEDS.map((s) => s.id))
  assert.equal(ids.size, 6)
  for (const s of M3_SEEDS) {
    assert.match(s.primary, /^#[0-9A-Fa-f]{6}$/)
    assert.match(s.container, /^#[0-9A-Fa-f]{6}$/)
    assert.match(s.tertiary, /^#[0-9A-Fa-f]{6}$/)
    assert.match(s.surfaceLight, /^#[0-9A-Fa-f]{6}$/)
    assert.match(s.surfaceDark, /^#[0-9A-Fa-f]{6}$/)
  }
})

test('UI_FONT_PRESETS exposes 3 unique font presets', () => {
  assert.equal(UI_FONT_PRESETS.length, 3)
  const ids = new Set(UI_FONT_PRESETS.map((f) => f.id))
  assert.equal(ids.size, 3)
  for (const f of UI_FONT_PRESETS) {
    assert.ok(f.name.trim().length > 0)
    assert.ok(f.stack.trim().length > 0)
    assert.ok(f.desc.trim().length > 0)
  }
})

test('loadTheme and applyTheme migrate legacy values, preserve font, and persist selections', () => {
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
    assert.deepEqual(loadTheme(), { seed: 'graphite', mode: 'light', font: 'sans' })
    applyTheme('warm', 'dark', 'fangsong')
    assert.deepEqual(loadTheme(), { seed: 'warm', mode: 'dark', font: 'fangsong' })
    applyTheme('sage', 'light')
    assert.deepEqual(loadTheme(), { seed: 'sage', mode: 'light', font: 'fangsong' })
    applyTheme('plum', 'dark')
    assert.deepEqual(loadTheme(), { seed: 'plum', mode: 'dark', font: 'fangsong' })
    // Removed font and invalid theme values migrate gracefully.
    store.set('oc:m3-seed', 'invalid')
    store.set('oc:m3-mode', 'neon')
    store.set('oc:ui-font', 'yahei')
    assert.deepEqual(loadTheme(), { seed: 'graphite', mode: 'light', font: 'sans' })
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

test('loadZoom and applyZoom clamp bounds and persist UI scale', () => {
  assert.ok(UI_ZOOM_OPTIONS.includes(1))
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
    assert.equal(loadZoom(), 1)
    assert.equal(applyZoom(1.25), 1.25)
    assert.equal(loadZoom(), 1.25)
    assert.equal(applyZoom(2.5), 1.4)
    assert.equal(applyZoom(0.2), 0.8)
    store.set('oc:ui-zoom', 'bad')
    assert.equal(loadZoom(), 1)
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
