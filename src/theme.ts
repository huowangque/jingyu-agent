export type M3Seed = 'sage' | 'indigo' | 'terracotta' | 'teal' | 'iris'
export type M3Mode = 'light' | 'dark'

export type M3SeedMeta = {
  id: M3Seed
  name: string
  primary: string
  container: string
  tertiary: string
  surfaceLight: string
  surfaceDark: string
}

export const M3_SEEDS: readonly M3SeedMeta[] = [
  {
    id: 'sage',
    name: '鼠尾草绿',
    primary: '#3B6939',
    container: '#BCF0B4',
    tertiary: '#BCEBF1',
    surfaceLight: '#F7FBF1',
    surfaceDark: '#10150F',
  },
  {
    id: 'indigo',
    name: '雾岚钴蓝',
    primary: '#3E5AA9',
    container: '#DBE1FF',
    tertiary: '#FED7F9',
    surfaceLight: '#FAF8FF',
    surfaceDark: '#121318',
  },
  {
    id: 'terracotta',
    name: '陶土暖棕',
    primary: '#8F4C38',
    container: '#FFDBD1',
    tertiary: '#F5E1A7',
    surfaceLight: '#FFF8F6',
    surfaceDark: '#1A110F',
  },
  {
    id: 'teal',
    name: '青瓷海蓝',
    primary: '#006874',
    container: '#9EEFFD',
    tertiary: '#DAE2FF',
    surfaceLight: '#F5FAFB',
    surfaceDark: '#0E1415',
  },
  {
    id: 'iris',
    name: '丁香紫',
    primary: '#6750A4',
    container: '#EADDFF',
    tertiary: '#FFD8E4',
    surfaceLight: '#FEF7FF',
    surfaceDark: '#141218',
  },
] as const

const SEED_KEY = 'oc:m3-seed'
const MODE_KEY = 'oc:m3-mode'

const isSeed = (v: unknown): v is M3Seed =>
  typeof v === 'string' && M3_SEEDS.some((item) => item.id === v)

const isMode = (v: unknown): v is M3Mode => v === 'light' || v === 'dark'

export function loadTheme(): { seed: M3Seed; mode: M3Mode } {
  try {
    const rawSeed = globalThis.localStorage?.getItem(SEED_KEY)
    const rawMode = globalThis.localStorage?.getItem(MODE_KEY)
    return {
      seed: isSeed(rawSeed) ? rawSeed : 'sage',
      mode: isMode(rawMode) ? rawMode : 'light',
    }
  } catch {
    return { seed: 'sage', mode: 'light' }
  }
}

export function applyTheme(seed: M3Seed, mode: M3Mode): void {
  const safeSeed: M3Seed = isSeed(seed) ? seed : 'sage'
  const safeMode: M3Mode = isMode(mode) ? mode : 'light'
  try {
    globalThis.localStorage?.setItem(SEED_KEY, safeSeed)
    globalThis.localStorage?.setItem(MODE_KEY, safeMode)
  } catch {}
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.m3Seed = safeSeed
  root.dataset.m3Mode = safeMode
  root.style.colorScheme = safeMode
  const meta = M3_SEEDS.find((s) => s.id === safeSeed) ?? M3_SEEDS[0]
  const surface = safeMode === 'dark' ? meta.surfaceDark : meta.surfaceLight
  const themeMeta = document.querySelector('meta[name="theme-color"]')
  if (themeMeta) themeMeta.setAttribute('content', surface)
  if (document.body) document.body.style.background = surface
}
