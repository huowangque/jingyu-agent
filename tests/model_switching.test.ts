import test from 'node:test'
import assert from 'node:assert/strict'
import { makePrompt, summarizeTurnTraces, type Context } from '../src/assistant.ts'
import { computeContextUsage, contextBudgetForWindow } from '../src/contextUsage.ts'
import { workingContext } from '../src/mind.ts'
import { defaults, type Message } from '../src/types.ts'

const baseCtx: Context = {
  profile: { ...defaults, provider: 'deepseek', model: 'deepseek-chat', memory: false, agenda: false },
  tasks: [],
  memories: [],
  now: new Date('2026-12-27T12:00:00Z'),
}

test('makePrompt carries prior tool traces, pausedSaved progress, and per-conversation model override', () => {
  const messages: Message[] = [
    { id: 'u1', role: 'user', text: 'Inspect controller.py and add anti-windup', at: 1 },
    {
      id: 'a1',
      role: 'assistant',
      text: 'Added i_limit clamp to controller.py.',
      origin: 'model',
      model: 'deepseek-chat',
      traces: [
        {
          id: 'tc1',
          name: 'fs_edit',
          status: 'done',
          ok: true,
          args: { path: 'controller.py' },
          output: JSON.stringify({
            path: 'controller.py',
            diff: '+ self.i_limit = 10.0',
          }),
        },
        {
          id: 'tc2',
          name: 'desktop_observe',
          status: 'done',
          ok: true,
          args: { action: 'capture' },
          output: 'data:image/png;base64,' + 'A'.repeat(2000),
        },
      ],
      at: 2,
    },
    { id: 'u2', role: 'user', text: 'Run frequency margin verification', at: 3 },
    {
      id: 'a2',
      role: 'assistant',
      text: 'Computed phase margin 31 deg so far.',
      origin: 'model',
      model: 'deepseek-chat',
      stopped: true,
      pausedSaved: true,
      traces: [
        {
          id: 'tc3',
          name: 'python_exec',
          status: 'done',
          ok: true,
          args: { code: 'print(31)' },
          output: '{"exit_code":0,"stdout":"PM=31 deg"}',
        },
      ],
      at: 4,
    },
    { id: 'u3', role: 'user', text: 'Switch to Claude and finish the Lyapunov proof', at: 5 },
  ]

  const payload = makePrompt(messages, [], {
    ...baseCtx,
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    contextLimit: 1_000_000,
  })

  assert.equal(payload.provider, 'anthropic')
  assert.equal(payload.model, 'claude-sonnet-4-6')
  assert.equal(payload.messages.length, 5)
  assert.equal(payload.messages[1].model, 'deepseek-chat')
  assert.ok(payload.messages[1].toolContext?.includes('fs_edit'))
  assert.ok(payload.messages[1].toolContext?.includes('self.i_limit = 10.0'))
  assert.ok(!payload.messages[1].toolContext?.includes('data:image/png;base64,'))
  assert.ok(payload.messages[3].content.includes('此前回复已暂停并保留进度'))
  assert.ok(payload.messages[3].toolContext?.includes('PM=31 deg'))
})

test('summarizeTurnTraces bounds size and ignores pending/running entries', () => {
  const txt = summarizeTurnTraces(
    [
      { id: 'r1', name: 'shell_exec', status: 'running', args: { command: 'pytest' } },
      { id: 'd1', name: 'shell_exec', status: 'done', ok: true, args: { command: 'pytest' }, output: '54 passed' },
    ],
    120,
  )
  assert.ok(txt.includes('shell_exec ok'))
  assert.ok(txt.includes('54 passed'))
  assert.ok(txt.length <= 125)
})

test('switching from large-window to smaller-window model preserves compressed tool gist and recalibrates usage', () => {
  const longHistory: Message[] = []
  for (let i = 0; i < 14; i++) {
    longHistory.push({ id: `u_${i}`, role: 'user', text: `Step ${i}: ` + 'detail '.repeat(350), at: i * 2 + 1 })
    longHistory.push({
      id: `a_${i}`,
      role: 'assistant',
      text: `Completed step ${i}: ` + 'result '.repeat(350),
      model: 'claude-sonnet-4-6',
      traces: [
        { id: `t_${i}`, name: 'fs_edit', status: 'done', ok: true, args: { path: `mod_${i}.py` }, output: 'ok' },
      ],
      at: i * 2 + 2,
    })
  }
  const smallBudget = contextBudgetForWindow(32_768)
  const smallWin = workingContext(longHistory, smallBudget)
  assert.ok(smallWin.compact && smallWin.compact.summary.includes('fs_edit(mod_0.py)'))

  const liveFromPrevModel = {
    provider: 'deepseek',
    model: 'deepseek-chat',
    contextTokens: 20_000,
    contextLimit: 128_000,
    promptTokens: 19_000,
    lastOutputTokens: 1_000,
    lastMessageId: longHistory.at(-1)!.id,
  }
  const usageSmall = computeContextUsage({
    model: 'deepseek-chat',
    providerId: 'deepseek',
    agentEnabled: true,
    messages: longHistory,
    draft: '',
    files: [],
    liveUsage: liveFromPrevModel,
  })
  const usageLarge = computeContextUsage({
    model: 'claude-sonnet-4-6',
    providerId: 'anthropic',
    agentEnabled: true,
    messages: longHistory,
    draft: '',
    files: [],
    liveUsage: liveFromPrevModel,
  })
  assert.equal(usageSmall.limit, 128_000)
  assert.equal(usageLarge.limit, 1_000_000)
  assert.equal(usageLarge.source, 'estimated')
  assert.ok(usageLarge.percent < usageSmall.percent)
})
