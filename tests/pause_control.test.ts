import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PAUSE_POLICY,
  PAUSE_POLICY_KEY,
  extractFileSnapshots,
  loadPausePolicy,
  savePausePolicy,
} from '../src/pauseControl.ts'

function installStorage() {
  const data = new Map<string, string>()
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

test('pause policy persists, validates, and falls back safely', () => {
  const store = installStorage()
  assert.deepEqual(loadPausePolicy(), DEFAULT_PAUSE_POLICY)

  const updated = savePausePolicy({ mode: 'every_step', milestoneSteps: 6 })
  assert.deepEqual(updated, { mode: 'every_step', milestoneSteps: 6 })
  assert.deepEqual(loadPausePolicy(), { mode: 'every_step', milestoneSteps: 6 })

  store.set(PAUSE_POLICY_KEY, JSON.stringify({ mode: 'bogus', milestoneSteps: -5 }))
  assert.deepEqual(loadPausePolicy(), { mode: 'key_decisions', milestoneSteps: 4 })
})

test('extractFileSnapshots collects unique snapshot IDs from completed fs_write/fs_edit traces', () => {
  const snaps = extractFileSnapshots([
    {
      id: 't1',
      name: 'fs_write',
      status: 'done',
      args: { path: 'D:\\work\\demo.py', content: 'x=1' },
      output: JSON.stringify({ ok: true, path: 'D:\\work\\demo.py', snapshotId: 'snap_111' }),
    },
    {
      id: 't2',
      name: 'fs_edit',
      status: 'done',
      args: { path: 'D:/work/demo.py', target: 'x=1', replacement: 'x=2' },
      output: JSON.stringify({ ok: true, path: 'D:/work/demo.py', snapshotId: 'snap_222' }),
    },
    {
      id: 't3',
      name: 'fs_edit',
      status: 'done',
      args: { path: 'D:/work/demo.py', target: 'x=1', replacement: 'x=2' },
      output: JSON.stringify({ ok: true, path: 'D:/work/demo.py', snapshotId: 'snap_222' }),
    },
    {
      id: 't4',
      name: 'fs_write',
      status: 'error',
      args: { path: 'D:/work/bad.py', content: 'x' },
      output: JSON.stringify({ snapshotId: 'snap_err' }),
    },
    {
      id: 't5',
      name: 'python_exec',
      status: 'done',
      args: { code: 'print(1)' },
      output: JSON.stringify({ stdout: '1', snapshotId: 'snap_py' }),
    },
  ])
  assert.deepEqual(snaps, [
    { snapshotId: 'snap_111', path: 'D:\\work\\demo.py', name: 'demo.py', tool: 'fs_write' },
    { snapshotId: 'snap_222', path: 'D:/work/demo.py', name: 'demo.py', tool: 'fs_edit' },
  ])
})
