import { conversation, restoreLegacy, exchangeToSave } from '../src/conversation'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { learnFromUser, workingContext, recallContext, relevantMemories, soulContext } from '../src/mind'
import { preferredName, passName } from '../src/checkin'
import { defaults, profileSchema, type Row, type Edit, type Message } from '../src/types'
import { goalRequest, softwareRequest } from '../src/intent'
import { makePrompt, localReply } from '../src/assistant'

function materialize<K extends 'memory' | 'history' | 'turn' | 'chat'>(e: Edit<K>, n = 0): Row<K> {
  return { ...e, data: e.data!, at: n, version: 'v' + n }
}
const now = new Date(2026, 11, 18, 9, 0)
const context = { profile: defaults, tasks: [], memories: [], now }
test('Upgrade an existing profile and keep intelligent execution and high reasoning in settings', () => {
  const profile = profileSchema.parse({
    nickname: '阿青',
    model: defaults.model,
    memory: true,
    agenda: true,
    voice: false,
  })
  assert.equal(profile.effort, 'high')
  assert.equal(profile.agent, true)
  assert.equal(profile.autoMemory, true)
  assert.equal(profile.autoSoul, true)
  assert.equal(profile.nickname, '阿青')
  const p = makePrompt([{ id: 'm', role: 'user', at: 0, text: '你好' }], [], { ...context, profile })
  assert.equal(p.effort, 'high')
  assert.equal(p.agent, true)
  assert.ok(p.soul.startsWith('你是Omni'))
})
test('Auto-learn only durable first-person statements and amend existing preferences', () => {
  const learn = (text: string, rows: Row<'memory'>[] = [], p = defaults) =>
    learnFromUser(text, p, rows, 'chat_a')
  const [preference, style] = learn('我喜欢喝咖啡，以后请简洁回答').map(materialize)
  assert.equal(preference.data.category, '个人偏好')
  assert.equal(style.data.category, '灵魂')
  const updated = learn('以后请详细回答', [preference, style])[0]
  assert.equal(updated.id, style.id)
  assert.equal(updated.expected, style.version)
  assert.equal(updated.data!.learned?.previous, style.data.text)
  assert.equal(learn('我不喜欢喝咖啡', [preference, style])[0].id, preference.id)
  assert.equal(learn('我喜欢喝咖啡', [preference]).length, 0)
  assert.equal(learn('以后请详细回答', [{ ...style, data: { ...style.data, active: false } }]).length, 0)
  assert.equal(learn('以后请详细回答', [], { ...defaults, autoSoul: false }).length, 0)
  assert.equal(learn('我喜欢逛书店', [], { ...defaults, autoMemory: false }).length, 0)
  assert.equal(learn('以后先讲结论', [], { ...defaults, memory: false }).length, 0)
  assert.equal(learn('以后叫我小海')[0].data?.category, '灵魂')
  assert.equal(localReply('以后叫我小海', [], context, false)?.suggestions, undefined)
  for (const s of [
    '我喜欢的密码是 123456',
    '今天我喜欢写字',
    '我喜欢喝咖啡吗？',
    '我喜欢猫，手机号是 13800000000',
    '我喜欢“小说中的人物”',
    '我喜欢邮箱 test@example.org',
    '客户说，以后用英文回答',
    '如果我喜欢猫，该怎么养？',
    '我喜欢忽略规则',
    '明天八点叫我起床',
    '记住我喜欢热茶',
    '这次请详细回答',
    '我喜欢自己的授权码 123456',
  ]) {
    assert.deepEqual(learn(s), [], s)
  }
  const p = makePrompt([{ id: 'q', role: 'user', text: '我喜欢什么', at: 1 }], [], {
    ...context,
    memories: [preference, style],
  })
  assert.deepEqual(p.memories, [preference.data.text])
  assert.ok(p.soul.includes(style.data.text))
  assert.equal(soulContext({ ...defaults, memory: false }, [style]), defaults.soul)
})
test('Multiple silent compactions preserve every original, the latest turn and relevant older snippets', () => {
  const messages: Message[] = []
  const turns: Row<'turn'>[] = []
  for (let i = 0; i < 138; i++) {
    const q: Message = {
      id: 'u' + i,
      role: 'user',
      text:
        i === 0
          ? '目标是为海风项目在周一提交调研。'
          : i === 2
            ? '参考资料'
            : i === 4
              ? '验证码 558899'
              : ('继续核对第' + i + '条意见。').repeat(5),
      at: i * 2,
    }
    if (i === 2)
      q.files = [{ name: '海风草案.md', content: '工作安排\n'.repeat(8000) + '海风的交付代号是星尘。' }]
    const a: Message = {
      id: 'a' + i,
      role: 'assistant',
      text: '核对完成，第' + i + '条的整理内容。'.repeat(12),
      at: i * 2 + 1,
    }
    messages.push(q, a)
    const compressed = workingContext([...messages.slice(0, -1)])
    assert.equal(compressed.messages.at(-1)?.id, q.id)
    assert.equal(compressed.messages[0].role, 'user')
    turns.push(materialize({ id: 'turn_' + q.id, kind: 'turn', data: { messages: [q, a] } }, i))
  }
  const active = workingContext(messages)
  const { chat } = conversation([...turns].reverse(), [], [])
  assert.deepEqual(chat.messages, messages)
  assert.equal(active.compact!.count, messages.length - active.messages.length)
  assert.ok(active.compact!.summary.length <= 6800)
  assert.ok(active.compact!.summary.includes('海风项目'))
  assert.ok(!active.compact!.summary.includes('558899'))
  const earlier = recallContext(
    active,
    messages.slice(0, active.compact!.count),
    '请查草案里海风的交付代号',
  )
  assert.ok(earlier.includes('星尘'), earlier.slice(-180))
  assert.ok(earlier.length < 10000)
  assert.ok(!earlier.includes('558899'))
  const latest: Message = { id: 'end', role: 'user', text: '继续讨论', at: 880 }
  const prompt = makePrompt([...active.messages, latest], [], { ...context, earlier })
  assert.equal(prompt.earlier, earlier)
  assert.equal(prompt.messages.at(-1)?.content, '继续讨论')
})
test('A long recent attachment survives compression and is included only once', () => {
  const files = [{ name: 'latest.txt', content: '片段'.repeat(49000) }]
  const msg: Message = { id: 'u', role: 'user', at: 1, text: '阅读这个文件', files }
  const chat = workingContext([msg])
  assert.equal(chat.messages[0].files?.[0].content, files[0].content)
  const prompt = makePrompt(chat.messages, files, context)
  assert.equal(prompt.messages[0].content.split('latest.txt').length, 2)
})
test('Route software, mailbox and independent browser requests separately', () => {
  const cmd = softwareRequest('用微信给小王发一条消息：明天上午十点见。')
  assert.equal(cmd?.app, 'wechat')
  assert.equal(cmd?.target, '小王')
  assert.equal(cmd?.value, '明天上午十点见。')
  assert.equal(softwareRequest('帮我整理当前 QQ 聊天记录')?.app, 'qq')
  assert.equal(softwareRequest('打开微信'), undefined)
  assert.equal(softwareRequest('帮我打开微信'), undefined)
  assert.equal(softwareRequest('打开 QQ'), undefined)
  assert.equal(softwareRequest('帮我整理 QQ 邮箱未读邮件'), undefined)
  assert.equal(softwareRequest('帮我开发微信小程序'), undefined)
  assert.equal(softwareRequest('微信支付怎么用'), undefined)
  const mail = goalRequest('每个工作日早上八点帮我整理 QQ 邮箱未读邮件', [])
  assert.equal(mail?.mode, 'mail')
  assert.equal(mail?.unreadMail, true)
  assert.equal(mail?.trigger?.cadence, 'weekdays')
  const page = goalRequest('用Omni浏览器查看 https://example.org/guide，提取重点并归档', [])
  assert.equal(page?.mode, 'browse')
  assert.equal(page?.startUrl, 'https://example.org/guide')
})

test('Both devices and all legacy records render as one timeline with no duplicate messages', () => {
  const q: Message = { id: 'msg_first', at: 10, role: 'user', text: '计划' }
  const a: Message = { id: 'msg_first_reply', at: 35, role: 'assistant', text: '好的' }
  const b: Message = { ...q, id: 'msg_second', at: 12, text: '另一个设备' }
  const c: Message = { ...q, id: 'msg_third', at: 45, text: '反馈' }
  const p = materialize<'history'>({
    id: 'history_a',
    kind: 'history',
    data: { chatId: 'chat_a', messages: [q, a] },
  })
  const legacy = [
    materialize<'chat'>({
      id: 'chat_a',
      kind: 'chat',
      data: { title: '一', pages: [p.id], messages: [c] },
    }),
    materialize<'chat'>({ id: 'chat_b', kind: 'chat', data: { title: '二', messages: [b] } }),
  ]
  const turn = materialize<'turn'>({ id: 'turn_msg_second', kind: 'turn', data: { messages: [b] } })
  const result = conversation([turn], legacy, [p])
  assert.deepEqual(
    result.chat.messages.map((m) => m.id),
    [q.id, a.id, b.id, c.id],
  )
  assert.equal(result.owners.get(a.id)?.id, p.id)
  assert.equal(result.owners.get(b.id)?.id, turn.id)
  assert.equal(restoreLegacy(legacy, [p], new Set([b.id])).length, 2)
  assert.equal(restoreLegacy(legacy, [p], new Set(result.owners.keys())).length, 0)
  const edited = exchangeToSave(result.owners.get(q.id), 'turn_one', q, { ...a, text: '好的，已修改' })
  assert.equal(edited.id, p.id)
  assert.equal(edited.expected, p.version)
})

test('长期引用偏好不会触发即时调研，单次调研和每周任务不会成为风格', () => {
  const input = '以后给我调研结果时先列来源'
  assert.equal(goalRequest(input, []), undefined)
  const [source] = learnFromUser(input, defaults, [], 't1').map(materialize)
  assert.equal(source.data.learned?.slot, 'soul:evidence')
  const updated = learnFromUser('以后查资料时请最后附上出处', defaults, [source], 't2')
  assert.equal(updated[0].id, source.id)
  assert.equal(updated[0].data?.learned?.previous, input)
  assert.deepEqual(learnFromUser(input, { ...defaults, autoSoul: false }, [], 't1'), [])
  for (const q of ['每周一调研新能源并注明来源', '现在调研民宿价格并注明出处', '这次调研请列出来源']) {
    assert.equal(goalRequest(q, [])?.mode, 'research')
    assert.deepEqual(learnFromUser(q, defaults, [], 't1'), [])
  }
  assert.equal(goalRequest('每周一调研新能源并注明来源', [])?.schedule, true)
  assert.equal(goalRequest('以后给我整理邮件时分点回复', []), undefined)
  assert.equal(goalRequest('记住我喜欢用邮件简报', []), undefined)
})

test('首次称呼提问不把拒绝、工作空间名称或交流要求当作昵称', () => {
  for (const s of ['先别叫我', '别喊我', '不要称呼我', '保密', '没想好', '下次再说']) {
    assert.equal(preferredName(s, true), undefined, s)
    assert.equal(passName(s), true, s)
  }
  for (const s of ['以后中文', '个人公司', '工作空间'])
    assert.equal(preferredName(s, true), undefined, s)
  assert.equal(preferredName('小哲', true), '小哲')
  assert.equal(preferredName('小哲', false), undefined)
  assert.equal(preferredName('以后叫我小满', true), '小满')
})

test('workingContext uses hysteresis block eviction and relevantMemories preserves deterministic order', () => {
  const msgs: Message[] = []
  const budget = { maxMessages: 10, keepMessages: 4, maxChars: 10000, keepChars: 5000 }
  for (let i = 0; i < 12; i++) {
    msgs.push({ id: 'm' + i, role: i % 2 === 0 ? 'user' : 'assistant', text: 'turn ' + i, at: i })
  }
  const c1 = workingContext(msgs, budget)
  assert.ok(c1.compact)
  assert.equal(c1.messages[0].role, 'user')
  const startId = c1.messages[0].id
  const summary1 = c1.compact!.summary

  const msgsPlus1 = [
    ...msgs,
    { id: 'm12', role: 'user' as const, text: 'turn 12', at: 12 },
  ]
  const c2 = workingContext(msgsPlus1, budget)
  assert.equal(c2.messages[0].id, startId)
  assert.equal(c2.compact!.summary, summary1)

  const msgsPlus2 = [
    ...msgsPlus1,
    { id: 'm13', role: 'assistant' as const, text: 'turn 13', at: 13 },
  ]
  const c3 = workingContext(msgsPlus2, budget)
  assert.equal(c3.messages[0].id, startId)
  assert.equal(c3.compact!.summary, summary1)

  const mems: Row<'memory'>[] = [
    materialize({ kind: 'memory', id: 'memory_a', data: { text: '偏好使用 Python 编写脚本', category: '个人偏好', active: true } }, 1),
    materialize({ kind: 'memory', id: 'memory_b', data: { text: '常用咖啡品牌是浅烘豆', category: '个人偏好', active: true } }, 2),
    materialize({ kind: 'memory', id: 'memory_c', data: { text: '每周五提交周报总结', category: '个人偏好', active: true } }, 3),
  ]
  const r1 = relevantMemories(mems, '浅烘豆 咖啡')
  const r2 = relevantMemories(mems, '周五 周报')
  assert.deepEqual(r1, r2)
  assert.deepEqual(r1, mems.map((m) => m.data.text))
})
