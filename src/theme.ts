export type M3Seed = 'graphite' | 'warm' | 'cool' | 'indigo' | 'sage' | 'plum'
export type M3Mode = 'light' | 'dark'
export type UIFontPreset = 'sans' | 'serif' | 'fangsong'
export type ThemeState = { seed: M3Seed; mode: M3Mode; font: UIFontPreset }

export type M3SeedMeta = {
  id: M3Seed
  name: string
  primary: string
  container: string
  tertiary: string
  surfaceLight: string
  surfaceDark: string
}

export type UIFontMeta = {
  id: UIFontPreset
  name: string
  desc: string
  stack: string
  sample: string
}

export const M3_SEEDS: readonly M3SeedMeta[] = [
  {
    id: 'graphite',
    name: '宣纸朱印',
    primary: '#B84A39',
    container: '#F4E4DF',
    tertiary: '#2D6A52',
    surfaceLight: '#F7F4EE',
    surfaceDark: '#151412',
  },
  {
    id: 'sage',
    name: '竹笺松烟',
    primary: '#2A634B',
    container: '#E2EFE8',
    tertiary: '#A86D26',
    surfaceLight: '#F5F6F0',
    surfaceDark: '#121513',
  },
  {
    id: 'indigo',
    name: '素笺藏蓝',
    primary: '#315280',
    container: '#E5ECF6',
    tertiary: '#B44B3C',
    surfaceLight: '#F5F5F7',
    surfaceDark: '#121318',
  },
  {
    id: 'warm',
    name: '古籍赭石',
    primary: '#9A592A',
    container: '#F3E7DA',
    tertiary: '#4B694E',
    surfaceLight: '#F8F4EB',
    surfaceDark: '#161311',
  },
  {
    id: 'cool',
    name: '青瓷石绿',
    primary: '#256367',
    container: '#E1EFEF',
    tertiary: '#A64E3E',
    surfaceLight: '#F3F6F5',
    surfaceDark: '#111516',
  },
  {
    id: 'plum',
    name: '笺纸绛紫',
    primary: '#6D4875',
    container: '#EFE6F2',
    tertiary: '#2B686C',
    surfaceLight: '#F7F4F7',
    surfaceDark: '#161217',
  },
] as const

export const UI_FONT_PRESETS: readonly UIFontMeta[] = [
  {
    id: 'sans',
    name: '现代无衬线',
    desc: 'Segoe UI · 思源黑体',
    stack:
      "'Segoe UI Variable Text', 'Segoe UI', 'Noto Sans SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif",
    sample: '灵核 OmniCore 123',
  },
  {
    id: 'serif',
    name: '现代衬线',
    desc: 'Times New Roman · 思源宋体',
    stack: "'Times New Roman', 'Noto Serif SC', 'Source Han Serif SC', 'STSong', 'SimSun', serif",
    sample: '灵核 OmniCore 123',
  },
  {
    id: 'fangsong',
    name: '经典仿宋',
    desc: 'Times New Roman · 仿宋',
    stack: "'Times New Roman', 'FangSong', '仿宋', 'FangSong_GB2312', 'STFangsong', serif",
    sample: '灵核 OmniCore 123',
  },
] as const

const SEED_KEY = 'oc:m3-seed'
const MODE_KEY = 'oc:m3-mode'
const FONT_KEY = 'oc:ui-font'
const THEME_EVENT = 'oc-theme-change'

const isSeed = (v: unknown): v is M3Seed =>
  typeof v === 'string' && M3_SEEDS.some((item) => item.id === v)

const isMode = (v: unknown): v is M3Mode => v === 'light' || v === 'dark'

const isFont = (v: unknown): v is UIFontPreset =>
  typeof v === 'string' && UI_FONT_PRESETS.some((item) => item.id === v)

// Normalize legacy or unknown seed and font options safely.
const normalizeSeed = (v: unknown): M3Seed => (isSeed(v) ? v : 'graphite')
const normalizeFont = (v: unknown): UIFontPreset => (isFont(v) ? v : 'sans')

export function loadTheme(): ThemeState {
  try {
    const rawSeed = globalThis.localStorage?.getItem(SEED_KEY)
    const rawMode = globalThis.localStorage?.getItem(MODE_KEY)
    const rawFont = globalThis.localStorage?.getItem(FONT_KEY)
    return {
      seed: normalizeSeed(rawSeed),
      mode: isMode(rawMode) ? rawMode : 'light',
      font: normalizeFont(rawFont),
    }
  } catch {
    return { seed: 'graphite', mode: 'light', font: 'sans' }
  }
}

export function applyTheme(seed: M3Seed, mode: M3Mode, font?: UIFontPreset): void {
  const safeSeed: M3Seed = normalizeSeed(seed)
  const safeMode: M3Mode = isMode(mode) ? mode : 'light'
  const safeFont: UIFontPreset = font !== undefined ? normalizeFont(font) : loadTheme().font
  try {
    globalThis.localStorage?.setItem(SEED_KEY, safeSeed)
    globalThis.localStorage?.setItem(MODE_KEY, safeMode)
    globalThis.localStorage?.setItem(FONT_KEY, safeFont)
  } catch {}
  if (typeof document !== 'undefined') {
    const root = document.documentElement
    root.dataset.m3Seed = safeSeed
    root.dataset.m3Mode = safeMode
    root.dataset.uiFont = safeFont
    root.style.colorScheme = safeMode
    const meta = M3_SEEDS.find((s) => s.id === safeSeed) ?? M3_SEEDS[0]
    const surface = safeMode === 'dark' ? meta.surfaceDark : meta.surfaceLight
    const themeMeta = document.querySelector('meta[name="theme-color"]')
    if (themeMeta) themeMeta.setAttribute('content', surface)
    if (document.body) document.body.style.background = surface
  }
  const next: ThemeState = { seed: safeSeed, mode: safeMode, font: safeFont }
  if (typeof globalThis.window?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    globalThis.window.dispatchEvent(new CustomEvent<ThemeState>(THEME_EVENT, { detail: next }))
  }
}

export const UI_ZOOM_OPTIONS = [0.8, 0.9, 1, 1.1, 1.25, 1.4] as const
const ZOOM_KEY = 'oc:ui-zoom'
const ZOOM_EVENT = 'oc-zoom-change'

const clampZoom = (raw: unknown): number => {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n)) return 1
  const rounded = Math.round(n * 100) / 100
  return Math.min(1.4, Math.max(0.8, rounded))
}

export function loadZoom(): number {
  try {
    const raw = globalThis.localStorage?.getItem(ZOOM_KEY)
    return raw ? clampZoom(raw) : 1
  } catch {
    return 1
  }
}

export function applyZoom(scale: number): number {
  const safe = clampZoom(scale)
  try {
    globalThis.localStorage?.setItem(ZOOM_KEY, String(safe))
  } catch {}
  if (typeof document !== 'undefined') {
    const root = document.documentElement
    root.style.setProperty('--ui-zoom', String(safe))
    ;(root.style as CSSStyleDeclaration & { zoom?: string }).zoom = String(safe)
  }
  if (typeof globalThis.window?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    globalThis.window.dispatchEvent(new CustomEvent<number>(ZOOM_EVENT, { detail: safe }))
  }
  return safe
}

export function subscribeZoom(listener: (zoom: number) => void): () => void {
  if (typeof globalThis.window?.addEventListener !== 'function') return () => {}
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<number>).detail
    listener(typeof detail === 'number' ? detail : loadZoom())
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === ZOOM_KEY || e.key === null) listener(loadZoom())
  }
  globalThis.window.addEventListener(ZOOM_EVENT, onCustom)
  globalThis.window.addEventListener('storage', onStorage)
  return () => {
    globalThis.window.removeEventListener(ZOOM_EVENT, onCustom)
    globalThis.window.removeEventListener('storage', onStorage)
  }
}

export function subscribeTheme(listener: (next: ThemeState) => void): () => void {
  if (typeof globalThis.window?.addEventListener !== 'function') return () => {}
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<ThemeState>).detail
    listener(detail ?? loadTheme())
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === SEED_KEY || e.key === MODE_KEY || e.key === FONT_KEY || e.key === null) {
      listener(loadTheme())
    }
  }
  globalThis.window.addEventListener(THEME_EVENT, onCustom)
  globalThis.window.addEventListener('storage', onStorage)
  return () => {
    globalThis.window.removeEventListener(THEME_EVENT, onCustom)
    globalThis.window.removeEventListener('storage', onStorage)
  }
}
