import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeContextUsage,
  contextBudgetForWindow,
  estimateTokens,
  formatTokens,
  modelContextWindow,
  resolveProviderContextLimit,
} from '../src/contextUsage.ts'
import type { Message } from '../src/types.ts'

test('modelContextWindow maps 2026 catalog, API discovered map, suffixes, and overrides', () => {
  assert.equal(modelContextWindow('grok-4.2'), 2_000_000)
  assert.equal(modelContextWindow('gpt-5.4'), 1_050_000)
  assert.equal(modelContextWindow('gemini-4-neon'), 1_000_000)
  assert.equal(modelContextWindow('gpt-4.1'), 1_000_000)
  assert.equal(modelContextWindow('gpt-6.3-astra'), 1_000_000)
  assert.equal(modelContextWindow('claude-sonnet-5-5'), 1_000_000)
  assert.equal(modelContextWindow('claude-opus-4-6'), 1_000_000)
  assert.equal(modelContextWindow('claude-3-7-sonnet'), 200_000)
  assert.equal(modelContextWindow('deepseek-v4-pro'), 1_000_000)
  assert.equal(modelContextWindow('deepseek-flash'), 1_000_000)
  assert.equal(modelContextWindow('deepseek-chat'), 128_000)
  assert.equal(modelContextWindow('kimi-k2.5'), 262_144)
  assert.equal(modelContextWindow('qwen3.5'), 262_144)
  assert.equal(modelContextWindow('glm-5'), 204_800)
  assert.equal(modelContextWindow('minimax-m2.7'), 204_800)
  assert.equal(modelContextWindow('qwen3:14b', 'ollama'), 32_768)
  assert.equal(modelContextWindow('custom-model'), 128_000)
  assert.equal(modelContextWindow('custom-model', '', 0, { 'custom-model': 512_000 }), 512_000)
  assert.equal(modelContextWindow('custom-model', '', 65_536, { 'custom-model': 512_000 }), 65_536)
  assert.equal(modelContextWindow('foo-2m-preview'), 2_000_000)
  assert.equal(modelContextWindow('foo-200k'), 200_000)
})

test('estimateTokens and formatTokens handle bilingual text and units', () => {
  assert.equal(estimateTokens(''), 0)
  assert.ok(estimateTokens('你好世界') >= 3)
  assert.ok(estimateTokens('hello world test') >= 4)
  assert.equal(formatTokens(420), '420')
  assert.equal(formatTokens(12_400), '12.4K')
  assert.equal(formatTokens(128_000), '128K')
  assert.equal(formatTokens(1_000_000), '1M')
  assert.equal(formatTokens(1_250_000), '1.25M')
})

test('computeContextUsage calibrates with live API usage and falls back on draft/history changes', () => {
  const m1: Message = { id: 'm1', role: 'user', text: 'First question', at: 1 }
  const m2: Message = { id: 'm2', role: 'assistant', text: 'Answer text', at: 2 }

  const est = computeContextUsage({
    model: 'deepseek-chat',
    agentEnabled: true,
    messages: [m1, m2],
    draft: 'hello draft',
    files: [],
  })
  assert.equal(est.source, 'estimated')
  assert.equal(est.limit, 128_000)
  assert.equal(est.level, 'normal')
  assert.equal(est.used, est.breakdown.system + est.breakdown.history + est.breakdown.draft)

  const api = computeContextUsage({
    model: 'deepseek-flash',
    agentEnabled: true,
    messages: [m1, m2],
    draft: 'extra words',
    files: [],
    liveUsage: {
      model: 'deepseek-flash',
      contextTokens: 96_000,
      contextLimit: 128_000,
      promptTokens: 95_000,
      lastOutputTokens: 1_000,
      cachedTokens: 40_000,
      estimated: false,
      lastMessageId: 'm2',
    },
  })
  assert.equal(api.source, 'api')
  assert.equal(api.used, 96_000 + estimateTokens('extra words'))
  assert.equal(api.level, 'warn')
  assert.equal(api.lastOutputTokens, 1_000)
  assert.equal(api.cachedTokens, 40_000)

  const stale = computeContextUsage({
    model: 'deepseek-flash',
    agentEnabled: true,
    messages: [m1, m2, { id: 'm3', role: 'user', text: 'Follow up', at: 3 }],
    draft: '',
    files: [],
    liveUsage: {
      model: 'deepseek-flash',
      contextTokens: 120_000,
      contextLimit: 128_000,
      promptTokens: 119_000,
      estimated: false,
      lastMessageId: 'm2',
    },
  })
  assert.equal(stale.source, 'estimated')

  const danger = computeContextUsage({
    model: 'deepseek-flash',
    agentEnabled: false,
    messages: [m1, m2],
    draft: '',
    files: [],
    liveUsage: {
      model: 'deepseek-flash',
      contextTokens: 118_000,
      contextLimit: 128_000,
      promptTokens: 117_000,
      estimated: false,
      lastMessageId: 'm2',
    },
  })
  assert.equal(danger.level, 'danger')
})

test('computeContextUsage tracks compacted count for long conversations', () => {
  const longMsgs: Message[] = Array.from({ length: 44 }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `Message number ${i} with context content`,
    at: i + 1,
  }))
  const snap = computeContextUsage({
    model: 'claude-3-7-sonnet',
    agentEnabled: true,
    messages: longMsgs,
    draft: '',
    files: [],
  })
  assert.equal(snap.limit, 200_000)
  assert.ok(snap.compactedCount > 0)
})

test('contextBudgetForWindow scales dynamically and breakdown sums match used tokens with clamped cache', () => {
  const b32 = contextBudgetForWindow(32_768)
  const b128 = contextBudgetForWindow(128_000)
  const b400 = contextBudgetForWindow(400_000)
  const b1m = contextBudgetForWindow(1_000_000)
  assert.ok(b32.promptMaxChars < b128.promptMaxChars)
  assert.ok(b128.promptMaxChars < b400.promptMaxChars)
  assert.ok(b400.promptMaxChars < b1m.promptMaxChars)
  assert.equal(modelContextWindow('custom-local', 'ollama', 65_536), 65_536)

  const m1: Message = { id: 'm1', role: 'user', text: 'Inspect', at: 1 }
  const m2: Message = { id: 'm2', role: 'assistant', text: 'Done', at: 2 }

  // Backend-supplied breakdown sums exactly to contextTokens, and cachedTokens clamps <= promptTokens.
  const exact = computeContextUsage({
    model: 'deepseek-flash',
    agentEnabled: true,
    messages: [m1, m2],
    draft: 'follow up',
    files: [],
    liveUsage: {
      model: 'deepseek-flash',
      contextTokens: 39_000,
      contextLimit: 128_000,
      promptTokens: 38_934,
      lastOutputTokens: 66,
      cachedTokens: 66_600,
      breakdown: { system: 10_000, history: 8_934, tools: 20_000 },
      estimated: false,
      lastMessageId: 'm2',
    },
  })
  assert.equal(
    exact.breakdown.system + exact.breakdown.history + exact.breakdown.tools + exact.breakdown.draft,
    exact.used,
  )
  assert.equal(exact.breakdown.tools, 20_000)
  assert.equal(exact.cachedTokens, 38_934)
  assert.equal(exact.cacheHitRate, 100)

  const half = computeContextUsage({
    model: 'deepseek-chat',
    agentEnabled: true,
    messages: [m1, m2],
    draft: '',
    files: [],
    liveUsage: {
      model: 'deepseek-chat',
      contextTokens: 80_010,
      contextLimit: 128_000,
      promptTokens: 80_000,
      lastOutputTokens: 10,
      cachedTokens: 40_000,
      estimated: false,
      lastMessageId: 'm2',
    },
  })
  assert.equal(half.cacheHitRate, 50)

  // Fallback without backend breakdown still sums exactly to used.
  const fallback = computeContextUsage({
    model: 'deepseek-flash',
    agentEnabled: true,
    messages: [m1, m2],
    draft: 'abc',
    files: [],
    liveUsage: {
      model: 'deepseek-flash',
      contextTokens: 39_000,
      contextLimit: 128_000,
      promptTokens: 38_934,
      lastOutputTokens: 66,
      estimated: false,
      lastMessageId: 'm2',
    },
  })
  assert.equal(fallback.breakdown.system + fallback.breakdown.history + fallback.breakdown.tools + fallback.breakdown.draft, fallback.used)
  assert.ok(fallback.breakdown.tools > 0)
  assert.equal(fallback.cacheHitRate, 0)
})

test('ollama priority, provider context resolution, override precedence, carry-forward, and trailing errors', () => {
  // Ollama defaults to 32K even when model name matches a cloud 1M family, unless discovered/overridden.
  assert.equal(modelContextWindow('llama4:scout', 'ollama'), 32_768)
  assert.equal(modelContextWindow('llama4:scout'), 1_000_000)
  assert.equal(modelContextWindow('llama4:scout', 'ollama', 0, { 'llama4:scout': 131_072 }), 131_072)

  const status = {
    activeProvider: 'openai',
    activeModel: 'gpt-6.2-sol',
    activeContextLimit: 1_000_000,
    activeContextSource: 'catalog' as const,
    providerContexts: {
      local_vllm: { kind: 'ollama', contextWindow: 0, modelContextWindows: { 'qwen3:32b': 65_536 } },
      custom_ov: { kind: 'openai_compat', contextWindow: 196_608, modelContextWindows: { 'deepseek-chat': 128_000 } },
    },
  }
  const ovRes = resolveProviderContextLimit('deepseek-chat', 'custom_ov', status)
  assert.equal(ovRes.limit, 196_608)
  assert.equal(ovRes.source, 'override')
  const apiRes = resolveProviderContextLimit('qwen3:32b', 'local_vllm', status)
  assert.equal(apiRes.limit, 65_536)
  assert.equal(apiRes.source, 'api')
  const catOllamaRes = resolveProviderContextLimit('llama4:scout', 'local_vllm', status)
  assert.equal(catOllamaRes.limit, 32_768)
  assert.equal(catOllamaRes.source, 'catalog')

  const m1: Message = { id: 'm1', role: 'user', text: 'Analyze architecture', at: 1 }
  const m2: Message = { id: 'm2', role: 'assistant', text: 'Summary complete.', at: 2 }
  const m3: Message = { id: 'm3', role: 'user', text: 'Now check token accounting in detail', at: 3 }
  const baseLive = {
    model: 'deepseek-chat',
    contextTokens: 20_000,
    contextLimit: 128_000,
    promptTokens: 19_500,
    lastOutputTokens: 500,
    cachedTokens: 10_000,
    breakdown: { system: 3_000, history: 11_000, tools: 6_000 },
    estimated: false,
    lastMessageId: 'm2',
  }

  // Explicit customLimit overrides stale liveUsage.contextLimit immediately.
  const overridden = computeContextUsage({
    model: 'deepseek-chat',
    customLimit: 64_000,
    agentEnabled: true,
    messages: [m1, m2],
    draft: '',
    files: [],
    liveUsage: baseLive,
  })
  assert.equal(overridden.limit, 64_000)
  assert.equal(overridden.limitSource, 'override')

  // During streaming before the new turn reports usage, carry forward previous API total + new question tokens.
  const carry = computeContextUsage({
    model: 'deepseek-chat',
    agentEnabled: true,
    messages: [m1, m2, m3],
    draft: '',
    files: [],
    liveUsage: baseLive,
    streaming: true,
    streamingMessageId: 'm4',
  })
  assert.equal(carry.source, 'estimated')
  assert.equal(carry.used, 20_000 + estimateTokens(m3.text))
  assert.equal(carry.breakdown.system, 3_000)
  assert.equal(carry.breakdown.tools, 6_000)
  assert.equal(carry.breakdown.draft, 0)
  assert.equal(carry.breakdown.system + carry.breakdown.history + carry.breakdown.tools + carry.breakdown.draft, carry.used)

  // Trailing error/stopped messages do not invalidate apiFresh for the prior valid turn.
  const trailingErr: Message = { id: 'm_err', role: 'assistant', text: 'boom', error: 'timeout', at: 3 }
  const trailingStop: Message = { id: 'm_stop', role: 'assistant', text: 'partial', stopped: true, at: 4 }
  const withErr = computeContextUsage({
    model: 'deepseek-chat',
    agentEnabled: true,
    messages: [m1, m2, trailingErr, trailingStop],
    draft: '',
    files: [],
    liveUsage: baseLive,
  })
  assert.equal(withErr.source, 'api')
  assert.equal(withErr.used, 20_000)

  // A new valid user message while idle invalidates apiFresh and falls back to estimated.
  const idleNewUser = computeContextUsage({
    model: 'deepseek-chat',
    agentEnabled: true,
    messages: [m1, m2, m3],
    draft: '',
    files: [],
    liveUsage: baseLive,
  })
  assert.equal(idleNewUser.source, 'estimated')
})
