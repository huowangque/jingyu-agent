// Mountain-ridge waveform visualizer and dB loudness mapping adapted from OpenSky (MIT).
function hash(n: number): number {
  const s = Math.sin(n * 127.1) * 43758.5453
  return s - Math.floor(s)
}

function noise(x: number): number {
  const i = Math.floor(x)
  const f = x - i
  const u = f * f * (3 - 2 * f)
  return hash(i) * (1 - u) + hash(i + 1) * u
}

export function ridge(x: number, seed: number): number {
  let value = 0
  let size = 0.56
  let rate = 1
  for (let octave = 0; octave < 6; octave++) {
    value += size * (1 - Math.abs(2 * noise(x * rate + seed + octave * 17) - 1))
    size *= 0.46
    rate *= 2.07
  }
  return value
}

export function loudness(samples: Int16Array): number {
  if (!samples.length) return 0
  let power = 0
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    power += v * v
  }
  const db = 10 * Math.log10(power / samples.length / 2 ** 30 + 1e-9)
  return Math.max(0, Math.min(1, (db + 52) / 36))
}

function drawWave(canvas: HTMLCanvasElement, level: number, time: number): void {
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (!width || !height) return
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const style = getComputedStyle(canvas)
  const secondary = style.getPropertyValue('--md-sys-color-primary-container').trim() || '#c7e8c9'
  const primary = style.getPropertyValue('--md-sys-color-primary').trim() || '#2e6b3e'
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, width, height)
  const base = height - 1.5
  const layers: [string, number, number, number][] = [
    [secondary, 0.72, 1.7, 1.08],
    [primary, 0.9, 1.0, 0.8],
  ]
  for (const [color, alpha, pace, stretch] of layers) {
    ctx.beginPath()
    ctx.moveTo(0, base)
    for (let x = 0; x <= width; x += 2) {
      const edge = Math.sin((Math.PI * x) / width)
      const peak = ridge((x / width) * 4.5 + time / (900 * pace), 5 + pace * 9)
      ctx.lineTo(x, base - edge * (2 + peak * (4 + level * 18) * (height / 28)) * stretch)
    }
    ctx.lineTo(width, base)
    ctx.closePath()
    ctx.globalAlpha = alpha
    ctx.fillStyle = color
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

export class WaveAnimator {
  private canvas: HTMLCanvasElement
  private level = 0
  private target = 0
  private frame: number | null = null
  private still: MediaQueryList | null

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.still =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
  }

  set(level: number): void {
    this.target = Math.max(0, Math.min(1, level))
  }

  start(): void {
    if (this.frame !== null) return
    const step = (time: number) => {
      this.level += (this.target - this.level) * 0.22
      drawWave(this.canvas, this.level, this.still?.matches ? 0 : time)
      this.frame = requestAnimationFrame(step)
    }
    this.frame = requestAnimationFrame(step)
  }

  stop(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    this.level = 0
    this.target = 0
  }
}
