import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarPreview } from '../src/calendar'
import {
  categories,
  requestService,
  executeService,
  serviceAddress,
  services,
  safeTerm,
} from '../src/services'
import {
  connectionRequest,
  mcpWork,
  paramValues,
  safeArguments,
  selectedConnection,
  serviceSetupHint,
  type ConnectionInfo,
} from '../src/mcp'
import { directWork } from '../src/initiative'
import { defaults } from '../src/types'
import { dateKey, clock } from '../src/time'
const driver: ConnectionInfo = {
  id: 'didi',
  name: '滴滴',
  aliases: ['DiDi', '打车', '叫车'],
  label: '沙盒',
  host: 'example.invalid',
  revision: 'sample',
  count: 2,
  active: true,
  checked: 0,
  chat: true,
  index: 0,
  autoRead: true,
  server: 'mock',
  protocol: 'mock',
  transport: 'http',
}
test('Chinese ecosystem entries and public searches encode exactly one user-supplied term', () => {
  assert.ok(services.length >= 60)
  assert.equal(new Set(services.map((s) => s.id)).size, services.length)
  for (const cat of categories) assert.ok(services.some((m) => m.group === cat))
  for (const s of services)
    if (s.search) {
      const addr = serviceAddress(s, '新能源 & 星河#')
      assert.ok(addr && addr.startsWith('https://'))
      assert.equal(addr!.split('#').length, s.search.split('#').length)
      assert.match(addr!, /%23/)
      assert.match(addr!, /%26/)
    }
  for (const q of [
    '家庭住址',
    '验证码：123456',
    'https://example.com',
    'sample@example.com',
    '13900000000',
  ])
    assert.equal(safeTerm(q), false, q)
  const news = requestService('查看百度和知乎各前 3 条热榜')
  assert.deepEqual(news?.query?.providers, ['baidu', 'zhihu'])
  assert.equal(news?.query?.limit, 3)
  assert.equal(requestService('查下深圳明天天气')?.query?.city, '深圳')
  assert.equal(requestService('北京明天天气怎么样')?.query?.offset, 1)
  const rail = requestService('查明天北京南到上海虹桥的高铁')?.query
  assert.equal(rail?.from, '北京南')
  assert.equal(rail?.to, '上海虹桥')
  assert.equal(rail?.kind, 'rail')
  const route = requestService('帮我查杭州东站到西湖的公交路线')
  assert.deepEqual(route?.query, { kind: 'route', from: '杭州东站', to: '西湖', way: 'bus' })
  const action = requestService('帮忙发一条飞书群消息：明天 3 点开会')!
  assert.equal(action.draft, '明天 3 点开会')
  assert.equal(executeService(action, '帮忙发一条飞书群消息：明天 3 点开会', defaults), undefined)
})
test('No automatic dispatch for examples, explicit negatives, schedules, sensitive terms or review requests', () => {
  const high = defaults
  for (const text of [
    '别查滴滴打车',
    '不要调用美团帮我查订单',
    '不要用百度搜索茶叶',
    '别去查深圳天气',
    '我喜欢看科技新闻',
    '假设你要查看今日新闻',
  ]) {
    assert.equal(requestService(text), undefined, text)
    assert.equal(selectedConnection(text, [driver]), undefined, text)
    assert.equal(serviceSetupHint(text), undefined, text)
  }
  for (const text of ['每天给我一份科技新闻简报', '查北京天气先确认', '请先给我看今日新闻']) {
    const launch = requestService(text)
    if (launch) assert.equal(executeService(launch, text, high), undefined, text)
  }
  const url = 'https://example.org/reading'
  for (const text of [
    '不要打开',
    '先别查',
    '不要帮我打开',
    '如何打开',
    '别访问',
    '请先确认再打开',
    '不用继续浏览',
    '比如打开',
    '登录后打开',
  ]) {
    assert.equal(
      directWork({ mode: 'browse', goal: text + url, startUrl: url }, high, false, 'Asia/Shanghai'),
      undefined,
      text,
    )
  }
  const goal = '阅读公开资料，打开 ' + url
  const fast = directWork({ mode: 'browse', goal, startUrl: url }, high, false, 'Asia/Shanghai')
  assert.ok(fast?.readOnly && fast.access.browser && !fast.access.memory && !fast.access.agenda)
  assert.ok(
    !directWork(
      { mode: 'browse', goal, startUrl: url },
      { ...high, initiative: 'quiet' },
      false,
      'Asia/Shanghai',
    ),
  )
  assert.ok(
    !directWork(
      { mode: 'digest', goal: '帮我整理文件', files: [{ name: 'example.txt', content: '内部资料' }] },
      high,
      true,
      'Asia/Shanghai',
    ),
  )
  const follow = directWork(
    {
      mode: 'digest',
      goal: '请总结文件并归档，安排跟进',
      files: [{ name: 'example.txt', content: '工作计划' }],
    },
    high,
    false,
    'Asia/Shanghai',
  )
  assert.ok(
    follow?.archive &&
      follow.follow &&
      follow.access.agenda &&
      !follow.access.web &&
      !follow.access.library,
  )
})
test('Connectors require naming a single active service, with separate review and call parameters', () => {
  assert.equal(connectionRequest('帮我接入滴滴'), '滴滴')
  assert.equal(connectionRequest('我想接入美团 MCP'), '美团')
  assert.equal(connectionRequest('接入美团和滴滴'), '')
  for (const text of ['连接模型', '接入QQ邮箱', '不要接入美团', '怎么接入滴滴', '打开微信'])
    assert.equal(connectionRequest(text), undefined)
  assert.equal(serviceSetupHint('帮我用滴滴估算车费'), 'didi')
  assert.equal(serviceSetupHint('查美团门店订单'), 'meituan')
  assert.equal(selectedConnection('帮我打车', [driver]), undefined)
  assert.equal(selectedConnection('用滴滴打车', [{ ...driver, active: false }]), undefined)
  assert.equal(
    selectedConnection('请用滴滴和美团查订单', [driver, { ...driver, id: 'meituan', name: '美团' }]),
    undefined,
  )
  assert.equal(selectedConnection('用滴滴预估车费，不要下单', [driver]), driver)
  const read = mcpWork(driver, '用滴滴预估车费，不要下单', defaults)
  assert.equal(read.readOnly, true)
  assert.ok(Object.values(read.access).every((allowed) => !allowed))
  assert.equal(mcpWork(driver, '用滴滴预估车费，先问我', defaults).auto, false)
  const params = paramValues(
    {
      type: 'object',
      required: ['n'],
      properties: { n: { type: 'integer' }, z: { type: 'boolean' }, items: { type: 'array' } },
    },
    { n: '42', z: 'false', items: '[1,2]' },
  )
  assert.equal(params.n, 42)
  assert.equal(params.z, false)
  assert.deepEqual(params.items, [1, 2])
  assert.throws(() => paramValues({ properties: { n: { type: 'integer' } } }, { n: '0.33' }))
  for (const raw of ['{"code":9007199254740993}', '{"nested":{"__proto__":true}}', '{"n":1e1000}'])
    assert.throws(() => safeArguments(raw))
})
test('ICS preview handles time zones, folds, alarms, duplicates, recurring and cancelled entries', () => {
  const str = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'SUMMARY:团队会',
    ' 议',
    'LOCATION:上海\\,徐汇',
    'DTSTART;TZID=China Standard Time:20270301T120000',
    'BEGIN:VALARM',
    'DESCRIPTION:不应覆盖',
    'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:团队会议',
    'DTSTART:20270301T040000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:已取消',
    'DTSTART;VALUE=DATE:20270310',
    'STATUS:CANCELLED',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:周期会议',
    'DTSTART;VALUE=DATE:20270310',
    'RRULE:FREQ=DAILY',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:无效日期',
    'DTSTART;VALUE=DATE:20270230',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:全天',
    'DTSTART;VALUE=DATE:20270320',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const batch = calendarPreview(str, [])
  const date = new Date('2027-03-01T04:00:00Z')
  assert.equal(batch.draft.length, 2)
  assert.equal(batch.duplicates, 1)
  assert.equal(batch.omitted, 3)
  assert.equal(batch.draft[0].time, clock(date))
  assert.equal(batch.draft[0].date, dateKey(date))
  assert.equal(batch.draft[0].note, '上海,徐汇')
  assert.equal(batch.draft[1].date, '2027-03-20')
  assert.equal(calendarPreview(str, batch.draft).draft.length, 0)
})
