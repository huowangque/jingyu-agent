import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyPickerInsertion,
  buildPickerItems,
  filterPickerItems,
  findComposerTrigger,
} from '../src/composerPicker.ts'

test('findComposerTrigger detects @ and / triggers and ignores emails or mid-word chars', () => {
  assert.deepEqual(findComposerTrigger('@', 1), { trigger: '@', start: 0, end: 1, query: '' })
  assert.deepEqual(findComposerTrigger('请用 @ski', 7), { trigger: '@', start: 3, end: 7, query: 'ski' })
  assert.deepEqual(findComposerTrigger('帮我/vo', 5), null)
  assert.deepEqual(findComposerTrigger('帮我 /vo', 6), { trigger: '/', start: 3, end: 6, query: 'vo' })
  assert.equal(findComposerTrigger('email test@example.com', 22), null)
  assert.equal(findComposerTrigger('http://example.com', 18), null)
  assert.equal(findComposerTrigger('hello @tag done', 15), null)
})

test('buildPickerItems and filterPickerItems organize plugins, skills, MCP, SSH, and commands', () => {
  const items = buildPickerItems({
    plugins: [{ id: 'desktop-voice', name: '电脑操作与实时语音', enabled: true }],
    skills: [
      { id: 'research-report', name: '调研报告', description: '生成报告', enabled: true },
      { id: 'disabled-skill', name: '已停用', enabled: false },
    ],
    connections: [
      { id: 'amap', name: '高德地图', active: true, chat: true, count: 4 },
      { id: 'off-mcp', name: '未启用', active: false },
    ],
    sshHosts: [{ id: 'h1', name: 'prod-box', host: '10.0.0.1', enabled: true }],
  })

  const atAll = filterPickerItems(items, '@', '')
  assert.ok(atAll.some((x) => x.insertText === '@plugin:desktop-voice'))
  assert.ok(atAll.some((x) => x.insertText === '@skill:research-report'))
  assert.ok(!atAll.some((x) => x.id === 'skill:disabled-skill'))
  assert.ok(atAll.some((x) => x.insertText === '@mcp:amap'))
  assert.ok(!atAll.some((x) => x.id === 'mcp:off-mcp'))
  assert.ok(atAll.some((x) => x.insertText === '@ssh:prod-box'))
  assert.ok(!atAll.some((x) => x.category === 'command'))

  const slashAll = filterPickerItems(items, '/', '')
  assert.equal(slashAll[0].category, 'command')
  assert.ok(slashAll.some((x) => x.commandAction === 'open_voice'))

  const skillOnly = filterPickerItems(items, '/', 'skill')
  assert.equal(skillOnly.length, 1)
  assert.equal(skillOnly[0].id, 'skill:research-report')

  const mcpByCn = filterPickerItems(items, '@', '高德')
  assert.equal(mcpByCn.length, 1)
  assert.equal(mcpByCn[0].id, 'mcp:amap')
})

test('applyPickerInsertion replaces trigger token cleanly for both insertions and commands', () => {
  const trAt = findComposerTrigger('请用 @ski 检查', 7)!
  const resAt = applyPickerInsertion('请用 @ski 检查', trAt, '@skill:research-report')
  assert.equal(resAt.nextText, '请用 @skill:research-report 检查')
  assert.equal(resAt.nextCursor, '请用 @skill:research-report'.length)

  const trSlash = findComposerTrigger('/plu', 4)!
  const resSlash = applyPickerInsertion('/plu', trSlash, '@plugin:desktop-voice')
  assert.equal(resSlash.nextText, '/plugin:desktop-voice ')

  const trCmd = findComposerTrigger('hi /voice', 9)!
  const resCmd = applyPickerInsertion('hi /voice', trCmd, '')
  assert.equal(resCmd.nextText, 'hi ')
  assert.equal(resCmd.nextCursor, 3)
})

test('default picker items include codegraph, humanizer, and execution mode slash commands', () => {
  const defaults = buildPickerItems({})
  const atItems = filterPickerItems(defaults, '@', '')
  assert.ok(atItems.some((x) => x.insertText === '@plugin:codegraph'))
  assert.ok(atItems.some((x) => x.insertText === '@plugin:humanizer'))
  const slashItems = filterPickerItems(defaults, '/', '')
  assert.ok(slashItems.some((x) => x.commandAction === 'set_exec_plan'))
  assert.ok(slashItems.some((x) => x.commandAction === 'set_exec_auto'))
  assert.ok(slashItems.some((x) => x.commandAction === 'set_exec_yolo'))
  assert.ok(slashItems.some((x) => x.commandAction === 'set_exec_ask'))
})
