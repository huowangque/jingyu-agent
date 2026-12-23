import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  projectMemories,
  directiveText,
  companyBook,
  createProfile,
  profileKey,
  projectMember,
  readRequest,
  shared,
  sharedIntent,
  sharedUpdate,
  sourceMaterials,
} from '../src/company'
import { exportCompany, prepareRestore } from '../src/backup'
import {
  defaults,
  defaultCommon,
  blankTask,
  type Stored,
  type Row,
  type Message,
  type Edit,
  type Kind,
} from '../src/types'
import { workingContext, recallContext } from '../src/mind'
import { makePrompt } from '../src/assistant'
const fox = 'a_' + 'aa'.repeat(12),
  group = 'group_' + '33'.repeat(12)
const story = 'round_' + '99'.repeat(12)
const make = <T extends Kind>(e: Edit<T>, at = 1): Row<T> => ({
  ...e,
  data: e.data!,
  version: 'v' + at,
  at,
})
const msg = (id: string, text: string, at = 5): Message => ({ id, role: 'user', text, at })
const items: Stored[] = [
  make({ kind: 'profile', id: 'profile', data: { ...defaults, nickname: '主助理私有称呼' } }),
  make({ kind: 'profile', id: profileKey(fox), scope: fox, data: createProfile('知夏', '研究', 'fox') }),
  make({
    kind: 'memory',
    id: 'memory_1',
    data: { text: '只在Omni', category: '个人偏好', active: true },
  }),
  make({
    kind: 'memory',
    id: 'memory_2',
    scope: fox,
    data: { text: '只在知夏', category: '个人偏好', active: true },
  }),
  make({
    kind: 'memory',
    id: 'memory_3',
    scope: shared,
    data: { text: '全员记忆', category: '个人偏好', active: true },
  }),
  make({ kind: 'task', id: 'task_4', scope: shared, data: { ...blankTask, text: '全员会议' } }),
  make({
    kind: 'document',
    id: 'document_5',
    scope: fox,
    data: { text: '保密项目', name: '研发', active: true },
  }),
  make({
    kind: 'document',
    id: 'document_6',
    scope: fox,
    data: { text: '不应借出', name: '法务', active: false },
  }),
  make({ kind: 'turn', id: 'turn_7', data: { messages: [msg('m1', '私聊一')] } }),
  make({ kind: 'turn', id: 'turn_8', scope: fox, data: { messages: [msg('m1', '私聊二')] } }),
  make({
    kind: 'turn',
    id: 'turn_9',
    scope: fox,
    data: { messages: [{ ...msg('m2', '此前借阅'), cited: '片段' }] },
  }),
  make({
    kind: 'turn',
    id: 'turn_10',
    scope: fox,
    data: { messages: [msg('m3', '登录密码：示例数字')] },
  }),
  make({
    kind: 'group',
    id: group,
    scope: group,
    data: { name: '讨论', guide: '目标', members: ['', fox], depth: 2 },
  }),
  make({
    kind: 'round',
    id: story,
    scope: group,
    data: {
      topic: '一轮话题',
      started: 123,
      host: 'h',
      status: 'running',
      mode: 'model',
      people: [
        { name: 'Omni', id: '', role: '综合', avatar: 'whale' },
        { name: '知夏', id: fox, role: '研究', avatar: 'fox' },
      ],
      posts: [],
      phase: 'opinion',
      speaker: '',
      limit: 4,
    },
  }),
]
test('upgrading the default team title preserves custom team details and the original record', () => {
  const saved = { name: '个人公司', soul: '按时复核周报。', enabled: false }
  const common = (name: string) =>
    make({ kind: 'common', id: 'common', scope: shared, data: { ...saved, name } }, 7)
  const row = common(saved.name)
  const book = companyBook([row])
  assert.equal(companyBook([]).common.name, '我的团队')
  assert.deepEqual(book.common, { ...saved, name: defaultCommon.name })
  assert.equal(book.commonVersion, row.version)
  assert.deepEqual(row.data, saved)
  const custom = common('星河工作室')
  assert.deepEqual(companyBook([custom]).common, custom.data)
})

test('Project only this assistant, plus deliberate company memory and rules, to the model', () => {
  const book = companyBook(items),
    current = projectMember(items, fox)
  assert.equal(book.activePeople.length, 2)
  assert.equal(book.sharedTasks.length, 1)
  assert.equal(current.tasks.length, 0)
  const profile = book.people[1].profile
  const p = makePrompt([msg('ask', '记得什么')], [], {
    profile,
    tasks: current.tasks,
    now: new Date(),
    memories: [...book.sharedMemories, ...current.memories],
    shared: book.common.soul,
  })
  assert.ok(p.memories.includes('全员记忆'))
  assert.ok(p.memories.includes('只在知夏'))
  assert.doesNotMatch(JSON.stringify(p), /只在Omni|主助理私有称呼|私聊一|全员会议|保密项目/)
  assert.deepEqual(
    sourceMaterials(items, fox, 'conversation').map((m) => m.id),
    ['m1'],
  )
  assert.deepEqual(
    sourceMaterials(items, fox, 'document').map((m) => m.id),
    ['document_5'],
  )
  assert.deepEqual(
    sourceMaterials(items, shared, 'task').map((m) => m.id),
    ['task_4'],
  )
  assert.equal(sourceMaterials(items, fox, 'memory')[0].body, '只在知夏')
})
test('An explicit request opens a review of the right space and material', () => {
  const people = companyBook(items).activePeople
  assert.deepEqual(readRequest('请读取Omni工作空间的待办', people, fox), { kind: 'task', scope: '' })
  assert.deepEqual(readRequest('看看知夏的上下文', people, ''), { kind: 'conversation', scope: fox })
  assert.deepEqual(readRequest('请分析公司共享空间里的资料', people, fox), {
    kind: 'document',
    scope: shared,
  })
  assert.deepEqual(readRequest('帮我从知夏的工作空间找一下报价表', people, ''), {
    kind: 'document',
    scope: fox,
  })
  assert.deepEqual(readRequest('Omni那里有哪些文件', people, fox), { kind: 'document', scope: '' })
  assert.deepEqual(readRequest('请访问知夏的工作空间', people, ''), { kind: 'document', scope: fox })
  assert.equal(readRequest('以后检查Omni的报告时先列来源', people, fox), undefined)
  assert.equal(readRequest('请勿访问知夏的工作空间', people, ''), undefined)
  assert.deepEqual(readRequest('汇总共享待办', people, fox), { kind: 'task', scope: shared })
  for (const q of [
    '不要读取Omni的私聊',
    '如何引用Omni的文件',
    '读取知夏的上下文',
    '借用Omni和知夏的资料',
    '看看共享记忆',
  ])
    assert.equal(readRequest(q, people, q === '借用Omni和知夏的资料' ? '@group' : fox), undefined, q)
})
test('Explicit shared learning, undo metadata, duplication and private boundaries', () => {
  const citation = sharedUpdate('你们以后做调研要注明来源', [], 'z1')!
  assert.equal(citation.scope, shared)
  assert.equal(citation.data?.category, '灵魂')
  assert.equal(citation.data?.learned?.slot, 'soul:evidence')
  assert.equal(sharedUpdate('你们以后调研只要附上参考文献', [make(citation)], 'z2')!.id, citation.id)
  const original = sharedUpdate('你们以后回答简洁一点', [], 't1')!
  assert.equal(original.scope, shared)
  assert.equal(original.data?.category, '灵魂')
  const memory = make(original)
  assert.equal(sharedUpdate('你们以后回答简洁一点', [memory], 't2'), null)
  const amended = sharedUpdate('你们以后回答详细一点', [memory], 't3')!
  assert.equal(amended.id, memory.id)
  assert.equal(amended.data?.learned?.previous, '回答简洁一点')
  assert.equal(amended.expected, memory.version)
  assert.deepEqual(sharedIntent('大家都记住，我喜欢柠檬水'), {
    category: '个人偏好',
    text: '我喜欢柠檬水',
  })
  assert.equal(sharedIntent('设置共享灵魂：用中文沟通')?.category, '灵魂')
  for (const q of [
    '你们以后回答先给结论吗',
    '我喜欢柠檬水',
    '不要让大家记住我住在哪',
    '共享记忆里有哪些',
    '共享记忆在哪',
    '告诉大家记住我的手机号是 15800000000',
    '大家都记住我家密码是随机的',
    '共享记忆：a@example.org',
    '所有助理记住某个 bearer 令牌',
  ])
    assert.equal(sharedIntent(q), undefined, q)
})
test('A one-use citation and paraphrase stay out of all future compactions and excerpts', () => {
  const list = Array.from({ length: 142 }, (_, i) => msg('m' + i, '公开段落 ' + i, i))
  const secret = { ...msg('once', '越界引用交付日期甲辰日', 1), cited: '材料一' }
  list.splice(1, 0, secret, { ...secret, id: 'answer', role: 'assistant', text: '复述甲辰日' })
  list.push({ ...secret, id: 'again' })
  const c = workingContext(list)
  assert.ok(c.compact)
  assert.doesNotMatch(JSON.stringify(c), /甲辰日/)
  assert.doesNotMatch(recallContext(c, [...c.earlier, secret], '甲辰日'), /甲辰日/)
})
test('Backup v2 never collapses owners, restores from a different desk and stops interrupted calls', () => {
  const data = JSON.parse(JSON.stringify(exportCompany(items)))
  assert.equal(data.format, 'omnicore-v2')
  const restored = prepareRestore(data, [])
  assert.equal(restored.length, items.length)
  assert.ok(restored.find((e) => e.id === 'turn_8' && e.scope === fox))
  assert.ok(restored.find((e) => e.id === 'turn_7' && e.scope === ''))
  assert.equal((restored.find((e) => e.id === story)?.data as { status: string }).status, 'stopped')
  assert.equal(prepareRestore(data, items).length, 0)
  assert.equal(
    prepareRestore(
      data,
      items.filter((r) => r.scope !== fox),
    ).length,
    items.filter((r) => r.scope === fox).length,
  )
  const inside = data.items.find((r: Stored) => r.id === 'document_5')
  delete inside.scope
  assert.throws(() => prepareRestore(data, []), /归属/)
  assert.throws(
    () => prepareRestore(exportCompany(items.filter((r) => r.id === 'document_5')), []),
    /缺少/,
  )
  assert.throws(() => prepareRestore(exportCompany(items), [{ ...items[1], scope: '' }]), /冲突/)
  const old = { format: 'omnicore-v1', items: [items[0], items[2], items[8]] }
  assert.equal(prepareRestore(old, []).filter((r) => r.scope === '').length, 3)
})

test('只识别当前助理的称呼，禁用共享灵魂保留个人风格和共享事实', () => {
  assert.equal(directiveText('知夏，大家都记住我喜欢茶', '知夏'), '大家都记住我喜欢茶')
  assert.equal(directiveText('Omni，记住茶', '知夏'), 'Omni，记住茶')
  assert.equal(directiveText('知夏与我讨论了两小时', '知夏'), '知夏与我讨论了两小时')
  assert.equal(directiveText('知夏，', '知夏'), '知夏，')
  const common = companyBook(items).sharedMemories
  const sharedStyle = make({
    kind: 'memory',
    id: 'memory_s',
    scope: shared,
    data: { text: '公司风格', category: '灵魂', active: true },
  })
  const own = make({
    kind: 'memory',
    id: 'memory_a',
    scope: fox,
    data: { text: '自己的风格', category: '灵魂', active: true },
  })
  assert.deepEqual(projectMemories([...common, sharedStyle], [own], false), [...common, own])
  assert.deepEqual(projectMemories([...common, sharedStyle], [own], true), [...common, sharedStyle, own])
})
