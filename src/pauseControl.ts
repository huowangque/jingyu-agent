import type { AgentTrace } from './types'

export type AutoPauseMode = 'key_decisions' | 'every_step' | 'manual'

export type PausePolicy = {
  mode: AutoPauseMode
  milestoneSteps: number
}

export const PAUSE_POLICY_KEY = 'oc:pause-policy'
export const DEFAULT_PAUSE_POLICY: PausePolicy = {
  mode: 'key_decisions',
  milestoneSteps: 4,
}

const VALID_MODES = new Set<string>(['key_decisions', 'every_step', 'manual'])
const listeners = new Set<(policy: PausePolicy) => void>()

export function loadPausePolicy(): PausePolicy {
  try {
    const raw = JSON.parse(localStorage.getItem(PAUSE_POLICY_KEY) || '{}')
    const mode = VALID_MODES.has(raw?.mode)
      ? (raw.mode as AutoPauseMode)
      : DEFAULT_PAUSE_POLICY.mode
    const num = Number(raw?.milestoneSteps)
    const milestoneSteps = Number.isFinite(num) && num >= 0 ? Math.min(50, Math.floor(num)) : DEFAULT_PAUSE_POLICY.milestoneSteps
    return { mode, milestoneSteps }
  } catch {
    return { ...DEFAULT_PAUSE_POLICY }
  }
}

export function savePausePolicy(patch: Partial<PausePolicy>): PausePolicy {
  const cur = loadPausePolicy()
  const mode = patch.mode && VALID_MODES.has(patch.mode) ? patch.mode : cur.mode
  const num = patch.milestoneSteps !== undefined ? Number(patch.milestoneSteps) : cur.milestoneSteps
  const milestoneSteps = Number.isFinite(num) && num >= 0 ? Math.min(50, Math.floor(num)) : cur.milestoneSteps
  const next: PausePolicy = { mode, milestoneSteps }
  try {
    localStorage.setItem(PAUSE_POLICY_KEY, JSON.stringify(next))
  } catch {}
  for (const fn of listeners) fn(next)
  return next
}

export function subscribePausePolicy(fn: (policy: PausePolicy) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export type FileSnapshotRef = {
  snapshotId: string
  path: string
  name: string
  tool: 'fs_write' | 'fs_edit'
}

export function extractFileSnapshots(traces?: readonly AgentTrace[]): FileSnapshotRef[] {
  if (!traces?.length) return []
  const seen = new Set<string>()
  const out: FileSnapshotRef[] = []
  for (const tr of traces) {
    if (tr.status !== 'done' || (tr.name !== 'fs_write' && tr.name !== 'fs_edit') || !tr.output) {
      continue
    }
    try {
      const parsed = JSON.parse(tr.output) as Record<string, unknown>
      const sid = typeof parsed.snapshotId === 'string' ? parsed.snapshotId.trim() : ''
      const rawPath = String(parsed.path || tr.args?.path || '').trim()
      if (!sid || !rawPath || seen.has(sid)) continue
      seen.add(sid)
      const norm = rawPath.replace(/\\/g, '/').replace(/\/+$/, '')
      const idx = norm.lastIndexOf('/')
      const name = idx >= 0 ? norm.slice(idx + 1) : norm
      out.push({ snapshotId: sid, path: rawPath, name: name || rawPath, tool: tr.name })
    } catch {
      continue
    }
  }
  return out
}
