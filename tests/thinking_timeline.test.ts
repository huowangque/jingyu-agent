import test from 'node:test'
import assert from 'node:assert/strict'
import { appendThinkingStep, buildReactTimeline } from '../src/thinkingTimeline.ts'
import type { AgentTrace } from '../src/types.ts'

test('appendThinkingStep aggregates deltas per step and formats combined multi-round text', () => {
  const r1a = appendThinkingStep(undefined, 'Plan ', 1)
  assert.equal(r1a.activeStep, 1)
  assert.equal(r1a.combined, 'Plan ')

  const r1b = appendThinkingStep(r1a.steps, 'step 1', 1)
  assert.deepEqual(r1b.steps, [{ step: 1, text: 'Plan step 1' }])
  assert.equal(r1b.combined, 'Plan step 1')

  const r2 = appendThinkingStep(r1b.steps, 'Inspect output', 2)
  assert.equal(r2.activeStep, 2)
  assert.deepEqual(r2.steps, [
    { step: 1, text: 'Plan step 1' },
    { step: 2, text: 'Inspect output' },
  ])
  assert.equal(r2.combined, '[第 1 轮思考]\nPlan step 1\n\n[第 2 轮思考]\nInspect output')

  const r2cont = appendThinkingStep(r2.steps, ' carefully')
  assert.equal(r2cont.activeStep, 2)
  assert.equal(r2cont.steps[1].text, 'Inspect output carefully')

  const r3 = appendThinkingStep(r2cont.steps, 'Finalize', 3)
  assert.equal(r3.activeStep, 3)
  assert.equal(r3.steps.length, 3)
})

test('buildReactTimeline interleaves thinking and traces chronologically and supports legacy messages', () => {
  const t1: AgentTrace = { id: 'c1', name: 'fs_read', status: 'done', step: 1 }
  const t2: AgentTrace = { id: 'c2', name: 'python_exec', status: 'done', step: 2 }

  const timeline = buildReactTimeline({
    thinkingSteps: [
      { step: 2, text: 'Check math' },
      { step: 1, text: 'Read file' },
      { step: 3, text: 'Summarize' },
    ],
    traces: [t2, t1],
  })
  assert.deepEqual(timeline, [
    { step: 1, thinking: 'Read file', traces: [t1] },
    { step: 2, thinking: 'Check math', traces: [t2] },
    { step: 3, thinking: 'Summarize', traces: [] },
  ])

  const legacyTrace: AgentTrace = { id: 'old1', name: 'web_search', status: 'done' }
  assert.deepEqual(buildReactTimeline({ thinking: 'Legacy thought', traces: [legacyTrace] }), [
    { step: 1, thinking: 'Legacy thought', traces: [legacyTrace] },
  ])
  assert.deepEqual(buildReactTimeline({ thinking: '', traces: [] }), [])
})
