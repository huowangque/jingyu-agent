import { test } from 'node:test'
import assert from 'node:assert/strict'
import { companyBook, documentProjectId, documentsForProject, shared, SHARED_LIBRARY, sourceMaterials } from '../src/company'
import { decodeRow } from '../src/api'
import { makePrompt } from '../src/assistant'
import { conversation, exchangeToSave } from '../src/conversation'
import { defaults, turnSchema, type Edit, type Kind, type Message, type Row, type Stored } from '../src/types'

const makeRow = <T extends Kind>(e: Edit<T>, at: number): Row<T> => ({
  ...e,
  data: e.data!,
  at,
  version: 'v' + at,
})

const msg = (id: string, role: 'user' | 'assistant', text: string, at: number): Message => ({
  id,
  role,
  text,
  at,
})

test('conversation isolates threads strictly while keeping undefined backward-compatible', () => {
  const thA = 'thread_' + '11'.repeat(12)
  const thB = 'thread_' + '22'.repeat(12)
  const mainTurn = makeRow(
    exchangeToSave(undefined, 'turn_m1', msg('m1', 'user', 'Main hello', 1), msg('m2', 'assistant', 'Main reply', 2)),
    2,
  ) as Row<'turn'>
  const turnA = makeRow(
    exchangeToSave(
      undefined,
      'turn_a1',
      msg('a1', 'user', 'Thread A question', 3),
      msg('a2', 'assistant', 'Thread A answer', 4),
      thA,
    ),
    4,
  ) as Row<'turn'>
  const turnB = makeRow(
    exchangeToSave(
      undefined,
      'turn_b1',
      msg('b1', 'user', 'Thread B question', 5),
      msg('b2', 'assistant', 'Thread B answer', 6),
      thB,
    ),
    6,
  ) as Row<'turn'>

  assert.equal(conversation([mainTurn, turnA, turnB], [], []).chat.messages.length, 6)
  assert.deepEqual(
    conversation([mainTurn, turnA, turnB], [], [], '').chat.messages.map((m) => m.id),
    ['m1', 'm2'],
  )
  assert.deepEqual(
    conversation([mainTurn, turnA, turnB], [], [], thA).chat.messages.map((m) => m.id),
    ['a1', 'a2'],
  )
  assert.deepEqual(
    conversation([mainTurn, turnA, turnB], [], [], thB).chat.messages.map((m) => m.id),
    ['b1', 'b2'],
  )
})

test('companyBook classifies projects, project groups, and collective groups', () => {
  const pid = 'project_' + 'aa'.repeat(12)
  const a1 = 'a_' + '11'.repeat(12)
  const a2 = 'a_' + '22'.repeat(12)
  const gProj = 'group_' + '33'.repeat(12)
  const gAll = 'group_' + '44'.repeat(12)

  const all: Stored[] = [
    makeRow(
      { id: pid, scope: shared, kind: 'project', data: { name: 'Alpha', description: 'Research', created: 1 } },
      1,
    ),
    makeRow(
      { id: 'profile_' + a1, scope: a1, kind: 'profile', data: { ...defaults, name: 'A1', projectId: pid } },
      2,
    ),
    makeRow(
      { id: 'profile_' + a2, scope: a2, kind: 'profile', data: { ...defaults, name: 'A2', projectId: pid } },
      3,
    ),
    makeRow(
      {
        id: gProj,
        scope: gProj,
        kind: 'group',
        data: { name: 'Alpha Team', members: [a1, a2], guide: '', depth: 1, kind: 'project', projectId: pid },
      },
      4,
    ),
    makeRow(
      {
        id: gAll,
        scope: gAll,
        kind: 'group',
        data: { name: 'All Hands', members: ['', a1], guide: '', depth: 1, kind: 'collective' },
      },
      5,
    ),
  ]

  const book = companyBook(all)
  assert.equal(book.activeProjects.length, 1)
  assert.equal(book.projectName(pid), 'Alpha')
  assert.equal(book.projectName(''), '默认项目')
  assert.equal(book.projectGroups.length, 1)
  assert.equal(book.projectGroups[0].id, gProj)
  assert.equal(book.collectiveGroups.length, 1)
  assert.equal(book.collectiveGroups[0].id, gAll)
})

test('sourceMaterials extracts messages per thread or across all threads with labels', () => {
  const thA = 'thread_' + 'ab'.repeat(12)
  const all: Stored[] = [
    makeRow(
      {
        id: thA,
        scope: '',
        kind: 'thread',
        data: { title: 'MathNotes', summary: '', status: 'active', origin: 'assistant', created: 1, updated: 2 },
      },
      1,
    ),
    makeRow(
      { id: 'turn_m', scope: '', kind: 'turn', data: { messages: [msg('m1', 'user', 'Main note', 2)] } },
      2,
    ),
    makeRow(
      {
        id: 'turn_a',
        scope: '',
        kind: 'turn',
        data: { threadId: thA, messages: [msg('a1', 'user', 'Eigenvalue proof', 3)] },
      },
      3,
    ),
  ]

  const crossAll = sourceMaterials(all, '', 'conversation')
  assert.equal(crossAll.length, 2)
  assert.ok(crossAll.some((item) => item.title.includes('[MathNotes]')))
  assert.ok(crossAll.some((item) => item.title.includes('[助理会话]')))

  const onlyA = sourceMaterials(all, '', 'conversation', thA)
  assert.equal(onlyA.length, 1)
  assert.ok(onlyA[0].body.includes('Eigenvalue proof'))
})

test('assistant opening turn validates cleanly, isolates per thread, and stays in makePrompt', () => {
  const scope = 'a_' + '55'.repeat(12)
  const thId = 'thread_' + '66'.repeat(12)
  const threadRow: Stored = {
    id: thId,
    scope,
    kind: 'thread',
    at: 100,
    version: 'v100',
    data: {
      title: 'Subtask Review',
      summary: 'Review logs',
      status: 'active',
      origin: 'assistant',
      createdBy: scope,
      reason: 'Split independent review task',
      created: 100,
      updated: 100,
    },
  }
  const openingMsg: Message = {
    id: 'msg_open_1',
    role: 'assistant',
    text: 'I opened this thread to inspect the training logs.',
    at: 100,
    origin: 'model',
    opening: true,
  }
  const openingTurn: Stored = {
    id: 'turn_msg_open_1',
    scope,
    kind: 'turn',
    at: 100,
    version: 'v100',
    data: { threadId: thId, messages: [openingMsg] },
  }
  assert.ok(decodeRow(threadRow))
  assert.ok(decodeRow(openingTurn))
  assert.equal(turnSchema.safeParse(openingTurn.data).success, true)

  const plainAssistantOnly = {
    threadId: thId,
    messages: [{ id: 'msg_bad', role: 'assistant', text: 'No notice or opening', at: 101 }],
  }
  assert.equal(turnSchema.safeParse(plainAssistantOnly).success, false)

  const replyMsg: Message = { id: 'msg_u1', role: 'user', text: 'Focus on step 500.', at: 120 }
  const replyTurn = makeRow(
    exchangeToSave(undefined, 'turn_msg_u1', replyMsg, undefined, thId),
    120,
  ) as Row<'turn'>
  const { chat } = conversation([openingTurn as Row<'turn'>, replyTurn], [], [], thId)
  assert.deepEqual(
    chat.messages.map((m) => m.id),
    ['msg_open_1', 'msg_u1'],
  )
  assert.equal(conversation([openingTurn as Row<'turn'>, replyTurn], [], [], '').chat.messages.length, 0)

  const prompt = makePrompt(chat.messages, [], {
    profile: { ...defaults, name: 'Atlas' },
    tasks: [],
    memories: [],
    now: new Date(120),
    scope,
    threadId: thId,
  })
  assert.equal(prompt.messages[0].role, 'user')
  assert.ok(prompt.messages.some((m) => m.role === 'assistant' && m.content.includes('training logs')))
  assert.equal(prompt.messages.at(-1)?.content, 'Focus on step 500.')
})

test('documentProjectId and documentsForProject partition documents strictly by project', () => {
  const pidA = 'project_' + '1a'.repeat(12)
  const pidB = 'project_' + '2b'.repeat(12)
  const a1 = 'a_' + '11'.repeat(12)
  const b1 = 'a_' + '22'.repeat(12)

  const docAProj = makeRow(
    {
      id: 'doc_a_proj',
      scope: shared,
      kind: 'document',
      data: { name: 'A lib', text: 'alpha', active: true, projectId: pidA },
    },
    1,
  )
  const docAOwn = makeRow(
    {
      id: 'doc_a_own',
      scope: a1,
      kind: 'document',
      data: { name: 'A legacy', text: 'alpha legacy', active: true },
    },
    2,
  )
  const docBProj = makeRow(
    {
      id: 'doc_b_proj',
      scope: shared,
      kind: 'document',
      data: { name: 'B lib', text: 'beta', active: true, projectId: pidB },
    },
    3,
  )
  const docDef = makeRow(
    {
      id: 'doc_def',
      scope: shared,
      kind: 'document',
      data: { name: 'Default lib', text: 'default', active: true, projectId: '' },
    },
    4,
  )
  const docShared = makeRow(
    {
      id: 'doc_shared',
      scope: shared,
      kind: 'document',
      data: { name: 'Cross shared', text: 'shared', active: true },
    },
    5,
  )
  const docMoved = makeRow(
    {
      id: 'doc_moved',
      scope: b1,
      kind: 'document',
      data: { name: 'Moved shared', text: 'moved', active: true, projectId: SHARED_LIBRARY },
    },
    6,
  )

  const all: Stored[] = [
    makeRow(
      { id: 'profile_' + a1, scope: a1, kind: 'profile', data: { ...defaults, name: 'A1', projectId: pidA } },
      10,
    ),
    makeRow(
      { id: 'profile_' + b1, scope: b1, kind: 'profile', data: { ...defaults, name: 'B1', projectId: pidB } },
      11,
    ),
    docAProj,
    docAOwn,
    docBProj,
    docDef,
    docShared,
    docMoved,
  ]
  const people = companyBook(all).people

  assert.equal(documentProjectId(docAProj, people), pidA)
  assert.equal(documentProjectId(docAOwn, people), pidA)
  assert.equal(documentProjectId(docBProj, people), pidB)
  assert.equal(documentProjectId(docDef, people), '')
  assert.equal(documentProjectId(docShared, people), SHARED_LIBRARY)
  assert.equal(documentProjectId(docMoved, people), SHARED_LIBRARY)

  assert.deepEqual(
    documentsForProject(all, people, pidA, false).map((d) => d.id).sort(),
    ['doc_a_own', 'doc_a_proj'],
  )
  assert.deepEqual(
    documentsForProject(all, people, pidA, true).map((d) => d.id).sort(),
    ['doc_a_own', 'doc_a_proj', 'doc_moved', 'doc_shared'],
  )
  assert.deepEqual(
    documentsForProject(all, people, pidB, true).map((d) => d.id).sort(),
    ['doc_b_proj', 'doc_moved', 'doc_shared'],
  )
  assert.deepEqual(
    documentsForProject(all, people, '', true).map((d) => d.id).sort(),
    ['doc_def', 'doc_moved', 'doc_shared'],
  )
  assert.deepEqual(
    documentsForProject(all, people, SHARED_LIBRARY, false).map((d) => d.id).sort(),
    ['doc_moved', 'doc_shared'],
  )
})
