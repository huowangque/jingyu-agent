import test from 'node:test'
import assert from 'node:assert/strict'
import { companyBook } from '../src/company.ts'
import { exportCompany, prepareRestore } from '../src/backup.ts'
import { defaults, type Stored } from '../src/types.ts'

const aid = 'a_' + '1'.repeat(24)
const tidArchived = 'thread_' + '2'.repeat(24)
const tidActive = 'thread_' + '3'.repeat(24)
const gidArchived = 'group_' + '4'.repeat(24)
const turnId = 'turn_' + '5'.repeat(24)

test('companyBook tracks archivedThreads, archivedPeople, archivedGroups and drops tombstones', () => {
  const base: Stored[] = [
    {
      id: 'profile_' + aid,
      scope: aid,
      kind: 'profile',
      at: 10,
      version: 'v1',
      data: { ...defaults, name: 'Helper', role: 'Research', archived: true },
    },
    {
      id: tidArchived,
      scope: aid,
      kind: 'thread',
      at: 20,
      version: 'v1',
      data: {
        title: 'Old Chat',
        summary: 'sum',
        status: 'archived',
        origin: 'user',
        created: 10,
        updated: 200,
      },
    },
    {
      id: tidActive,
      scope: '',
      kind: 'thread',
      at: 25,
      version: 'v1',
      data: {
        title: 'Open Chat',
        summary: '',
        status: 'active',
        origin: 'user',
        created: 15,
        updated: 250,
      },
    },
    {
      id: gidArchived,
      scope: gidArchived,
      kind: 'group',
      at: 30,
      version: 'v1',
      data: {
        name: 'Old Group',
        members: ['', aid],
        guide: '',
        depth: 2,
        archived: true,
      },
    },
  ]

  const book = companyBook(base)
  assert.equal(book.activePeople.length, 1)
  assert.equal(book.archivedPeople.length, 1)
  assert.equal(book.archivedPeople[0].id, aid)
  assert.equal(book.archivedThreads.length, 1)
  assert.equal(book.archivedThreads[0].id, tidArchived)
  assert.equal(book.archivedGroups.length, 1)

  const tombstoned: Stored[] = base.map((r) =>
    r.scope === aid ? { ...r, at: r.at + 100, version: 'v2', data: null } : r,
  )
  const after = companyBook(tombstoned)
  assert.equal(after.archivedPeople.length, 0)
  assert.equal(after.archivedThreads.length, 0)
})

test('exportCompany and prepareRestore stay valid after tombstoning an archived assistant', () => {
  const afterPurge: Stored[] = [
    {
      id: 'profile_' + aid,
      scope: aid,
      kind: 'profile',
      at: 100,
      version: 'v2',
      data: null,
    },
    {
      id: turnId,
      scope: aid,
      kind: 'turn',
      at: 100,
      version: 'v2',
      data: null,
    },
    {
      id: tidActive,
      scope: '',
      kind: 'thread',
      at: 50,
      version: 'v1',
      data: {
        title: 'Main Open',
        summary: '',
        status: 'active',
        origin: 'user',
        created: 10,
        updated: 50,
      },
    },
  ]
  const exported = exportCompany(afterPurge)
  assert.equal(exported.items.length, 1)
  const restored = prepareRestore(exported, [])
  assert.equal(restored.length, 1)
  assert.equal(restored[0].id, tidActive)
})
