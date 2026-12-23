import test from 'node:test'
import assert from 'node:assert/strict'
import { meetingActivity, taskActivity } from '../src/activity.ts'
import type { JobSummary } from '../src/engine.ts'
import type { Round } from '../src/types.ts'

const task = (patch: Partial<JobSummary> = {}): JobSummary => ({
  id: 'run',
  goal: '私人数据',
  mode: 'research',
  status: 'running',
  activity: 'search',
  started: 1,
  updated: 1,
  info: '不可显示的文件名.pdf',
  unread: false,
  count: 0,
  ...patch,
})

test('activity prefers live work, stays on the selected desk, and clears at each terminal state', () => {
  const waiting = task({ id: 'pause', status: 'waiting', inChat: true })
  const queued = task({ id: 'queue', status: 'queued' })
  const other = task({ scope: 'fox', id: 'private', activity: 'mail_read' })
  const jobs = [other, waiting, queued, task()]
  assert.deepEqual(taskActivity(jobs, ''), { job: 'run', label: '正在搜索资料' })
  assert.deepEqual(taskActivity(jobs, 'fox'), { job: 'private', label: '正在阅读邮件' })
  assert.equal(taskActivity(jobs, 'bear'), null)
  assert.deepEqual(taskActivity(jobs.slice(0, 3), ''), { label: '任务排队中', job: 'queue' })
  assert.deepEqual(taskActivity([waiting], ''), { job: 'pause', waiting: true, label: '等你确认' })
  assert.equal(taskActivity([{ ...waiting, handoff: true }], '')?.label, '等你交还浏览器')
  assert.equal(taskActivity([{ ...waiting, activity: 'question' }], '')?.label, '等你补充信息')
  for (const status of ['done', 'stopped', 'failed'] as const) {
    assert.equal(taskActivity([task({ status, unread: true })], ''), null)
  }
})

test('a tool or host cannot put arbitrary text in the contact', () => {
  for (const activity of ['constructor', '__proto__', '敏感内容', '', undefined]) {
    const job = task({ activity, mode: 'digest' })
    assert.equal(taskActivity([job], '')?.label, '正在整理资料')
  }
  assert.equal(taskActivity([task({ activity: 'browser_open' })], '')?.label, '正在打开网页')
  assert.equal(taskActivity([task({ activity: 'review_files' })], '')?.label, '正在整理资料')
  assert.equal(taskActivity([task({ activity: 'write_file' })], '')?.label, '正在生成文件')
})

test('only the active participant and public stage appear in a group caption', () => {
  const round: Round = {
    topic: '不展示讨论内容',
    started: 1,
    host: 'device',
    status: 'running',
    mode: 'model',
    limit: 3,
    people: [
      { id: '', name: 'Omni', avatar: 'whale', role: '主持' },
      { id: 'fox', name: '知夏', avatar: 'fox', role: '研究' },
    ],
    posts: [],
    speaker: '',
    phase: 'opinion',
  }
  assert.deepEqual(meetingActivity(round), { speaker: 'Omni', label: '正在思考' })
  assert.deepEqual(meetingActivity({ ...round, speaker: 'fox', phase: 'response' }), {
    speaker: '知夏',
    label: '正在回应',
  })
  assert.deepEqual(meetingActivity({ ...round, phase: 'summary' }), {
    speaker: 'Omni',
    label: '正在总结',
  })
  for (const status of ['done', 'stopped', 'failed'] as const) {
    assert.equal(meetingActivity({ ...round, status }), null)
  }
  assert.equal(meetingActivity(), null)
})
