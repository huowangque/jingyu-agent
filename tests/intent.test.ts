import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type Context, localReply, makePrompt } from '../src/assistant.ts'
import { goalLimits, goalRequest, inferAgent } from '../src/intent.ts'
import { parseWhen, shortDate, dateKey, addDays, overdue } from '../src/time.ts'
import { defaults, type Message, blankTask, type Row } from '../src/types.ts'

const now = new Date(2026, 11, 18, 10, 30)
const context: Context = { profile: defaults, memories: [], tasks: [], now }
const ask = (q: string, c = context) => localReply(q, [], c, false)
const task = (text: string, time: string): Row<'task'> => ({
  kind: 'task',
  version: '123',
  at: 1,
  id: 'task_a',
  data: { ...blankTask, text, date: dateKey(now), time },
})

test('Chinese calendar expressions, durations and calendar boundaries', () => {
  for (const [input, date, time] of [
    ['明天下午三点半提醒我开会', '2026-12-19', '15:30'],
    ['明晚七点一刻', '2026-12-19', '19:15'],
    ['后天13:05', '2026-12-20', '13:05'],
    ['大后天上午9点', '2026-12-21', '09:00'],
    ['下周一上午十点三刻', '2026-12-21', '10:45'],
    ['下个星期天早上六点', '2026-12-27', '06:00'],
    ['下下周三早上七点', '2026-12-30', '07:00'],
    ['1月1日早上9点', '2027-01-01', '09:00'],
    ['2028年2月29号中午十二点', '2028-02-29', '12:00'],
    ['三十五分钟后', '2026-12-18', '11:05'],
    ['一个半小时后', '2026-12-18', '12:00'],
    ['1小时15分钟后', '2026-12-18', '11:45'],
    ['半小时后', '2026-12-18', '11:00'],
    ['过两个小时提醒我喝水', '2026-12-18', '12:30'],
    ['提醒我明天上午９：０５交材料', '2026-12-19', '09:05'],
    ['2天后下午4点', '2026-12-20', '16:00'],
    ['项目增长12.1% 明天15:00见', '2026-12-19', '15:00'],
  ]) {
    const p = parseWhen(input, now)
    assert.deepEqual([p.date, p.time, p.unclear], [date, time, false], input)
  }
  assert.equal(parseWhen('明天三点', now).unclear, true)
  assert.equal(parseWhen('2026年2月29日16:00', now).date, '')
  assert.equal(parseWhen('明天25:00', now).unclear, true)
  assert.equal(shortDate(dateKey(addDays(now, 1)), now), '明天')
  assert.ok(overdue(task('call', '09:30').data, now))
})

test('Only clear single instructions create records, with time and collision checks', () => {
  const x = ask('明天下午三点提醒我开会')
  assert.equal(x?.auto, true)
  assert.match(x?.text ?? '', /明天 15:00 提醒你/)
  assert.deepEqual(x?.suggestions, [{ kind: 'task', text: '开会', date: '2026-12-19', time: '15:00' }])
  assert.equal(ask('添加一个待办：买菜')?.suggestions?.[0].text, '买菜')
  for (const q of [
    '今天15:00会下雨吗',
    '明天下午三点北京的天气',
    '提醒我买菜',
    '明天三点提醒我开会',
    '明天和后天下午三点提醒我开会',
    '不要提醒我',
    '今天下午三点有什么安排？',
    '翻译“明天下午五点提醒我煮饭”',
    '明天上午有空吗',
    '明天下午跑步吗？',
    '明天16点天气预报',
  ]) {
    assert.notEqual(ask(q)?.auto, true, q)
  }
  const c = { ...context, tasks: [task('评审', '11:00')] }
  assert.notEqual(ask('今天11:00提醒我听讲座', c)?.auto, true)
  assert.match(ask('今天11:00提醒我评审', c)?.text ?? '', /没有重复/)
  assert.match(ask('今天有哪些安排', c)?.text ?? '', /评审/)
})
test('Preferences are explicit and controllable, with sensitive inputs rejected', () => {
  assert.equal(ask('记住我喜欢冷萃咖啡')?.suggestions?.[0].category, '个人偏好')
  assert.equal(ask('记下一个灵感：会议中自动识别待办')?.suggestions?.[0].category, '灵感')
  assert.equal(ask('记住我的密码是 123456')?.suggestions, undefined)
  assert.equal(ask('你记得我的偏好吗？')?.suggestions, undefined)
  const memory: Row<'memory'> = {
    id: 'memory_a',
    kind: 'memory',
    version: '123',
    at: 1,
    data: { text: '我喜欢热茶', category: '个人偏好', active: true },
  }
  const c = { ...context, memories: [memory] }
  assert.ok(ask('我的偏好有哪些？', c)?.text.includes('我喜欢热茶'))
  assert.equal(ask('记住我喜欢热茶', c)?.auto, undefined)
  const disabled = { ...c, profile: { ...defaults, memory: false, agenda: false } }
  assert.equal(ask('记住我想养只猫', disabled)?.auto, undefined)
  assert.ok(!ask('我的偏好有哪些？', disabled)?.text.includes('我喜欢热茶'))
  const messages: Message[] = [
    { id: 'a', text: '测试', role: 'user', at: 1 },
    { id: 'b', text: '连接密钥', role: 'assistant', at: 1, setup: true },
    { id: 'c', text: '读附件', role: 'user', at: 2 },
  ]
  const request = makePrompt(messages, [{ name: 'text.md', content: '附件正文' }], {
    ...disabled,
    tasks: [task('开会', '11:30')],
  })
  assert.deepEqual(request.memories, [])
  assert.deepEqual(request.agenda, [])
  assert.equal(request.messages.length, 2)
  assert.match(request.messages[1].content, /附件正文/)
})

test('Route multi-tool goals, watch conditions and recurrence as drafts', () => {
  for (const q of [
    '查资料、读文件、生成报告、归档并安排跟进',
    '帮我查一下芯片近期价格，整理成报告',
    '搜集资料并核对来源',
    '深度调研电池行业近况',
  ]) {
    assert.equal(inferAgent(q, true), 'research', q)
  }
  assert.equal(inferAgent('明天下午三点提醒我交报告'), undefined)
  assert.equal(inferAgent('整理资料并提取行动项', true), 'digest')
  assert.equal(inferAgent('帮我梳理日程与待办'), 'brief')
  assert.equal(inferAgent('整理会议资料，生成报告并安排跟进'), 'digest')
  assert.equal(inferAgent('回顾本周工作，给出本周总结'), 'review')
  assert.equal(inferAgent('帮我整理工作文件夹'), 'organize')
  assert.equal(inferAgent('我想聊一聊旅行'), undefined)
  assert.equal(goalRequest('总结一下', [{ name: '纪要.md', content: '开会' }], true)?.mode, 'digest')
  const week = goalRequest('每周五下午三点提醒我提交周报', [], false, now)
  assert.equal(week?.goal, '提交周报')
  assert.equal(week?.mode, 'reminder')
  assert.deepEqual(week?.trigger, { cadence: 'weekly', time: '15:00', weekday: 5 })
  const brief = goalRequest('每个工作日早上八点生成今日简报', [], false, now)
  assert.equal(brief?.trigger?.cadence, 'weekdays')
  assert.equal(brief?.trigger?.time, '08:00')
  assert.equal(goalRequest('每次有新资料就自动整理成报告', [], false, now)?.trigger?.cadence, 'watch')
  assert.ok(goalLimits('等我确认后再加入待办').confirm)
  assert.equal(goalLimits('无需我确认，直接完成').confirm, false)
  assert.ok(goalLimits('只生成报告，不要安排跟进').readOnly)
  assert.ok(goalLimits('不要归档到资料库').noArchive)
  assert.equal(inferAgent('不要联网查资料，整理会议记录', true), 'digest')
})
