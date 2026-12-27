import { workingContext } from './mind'
import { isImageAttachment } from './files'
import type { Attachment, Message, Status } from './types'

export type ContextUsageBreakdown = {
  system?: number
  history?: number
  tools?: number
}

export type ContextUsageEvent = {
  provider?: string
  model: string
  contextTokens: number
  contextLimit: number
  promptTokens: number
  outputTokens?: number
  lastOutputTokens?: number
  inputTokens?: number
  reasoningTokens?: number
  cachedTokens?: number
  totalCachedTokens?: number
  breakdown?: ContextUsageBreakdown
  estimated?: boolean
}

export type ThreadUsageRecord = ContextUsageEvent & {
  lastMessageId: string
}

export type ContextUsageSnapshot = {
  model: string
  limit: number
  limitSource?: 'override' | 'api' | 'catalog'
  used: number
  percent: number
  level: 'normal' | 'warn' | 'danger'
  source: 'api' | 'estimated'
  breakdown: { system: number; history: number; tools: number; draft: number }
  compactedCount: number
  lastOutputTokens: number
  cachedTokens: number
  cacheHitRate: number
}

export type ContextBudget = {
  maxMessages: number
  keepMessages: number
  maxChars: number
  keepChars: number
  promptMaxChars: number
  promptMaxMessages: number
}

export function contextBudgetForWindow(limit: number): ContextBudget {
  if (limit <= 40_000) {
    return {
      maxMessages: 24,
      keepMessages: 12,
      maxChars: 24_000,
      keepChars: 12_000,
      promptMaxChars: 48_000,
      promptMaxMessages: 28,
    }
  }
  if (limit <= 140_000) {
    return {
      maxMessages: 38,
      keepMessages: 18,
      maxChars: 64_000,
      keepChars: 34_000,
      promptMaxChars: 160_000,
      promptMaxMessages: 44,
    }
  }
  if (limit <= 240_000) {
    return {
      maxMessages: 42,
      keepMessages: 22,
      maxChars: 110_000,
      keepChars: 60_000,
      promptMaxChars: 260_000,
      promptMaxMessages: 52,
    }
  }
  if (limit <= 450_000) {
    return {
      maxMessages: 64,
      keepMessages: 32,
      maxChars: 200_000,
      keepChars: 110_000,
      promptMaxChars: 420_000,
      promptMaxMessages: 72,
    }
  }
  if (limit <= 1_200_000) {
    return {
      maxMessages: 96,
      keepMessages: 48,
      maxChars: 380_000,
      keepChars: 210_000,
      promptMaxChars: 680_000,
      promptMaxMessages: 108,
    }
  }
  return {
    maxMessages: 120,
    keepMessages: 60,
    maxChars: 520_000,
    keepChars: 280_000,
    promptMaxChars: 960_000,
    promptMaxMessages: 140,
  }
}

const SUFFIX_M_RE = /(?:^|[-_:/\s])(1|2|4|8|10)m(?:$|[-_:/\s])/
const SUFFIX_K_RE = /(?:^|[-_:/\s])(\d{2,4})k(?:$|[-_:/\s])/

function parseExplicitWindowSuffix(m: string): number {
  const mm = SUFFIX_M_RE.exec(m)
  if (mm) return Number(mm[1]) * 1_000_000
  const mk = SUFFIX_K_RE.exec(m)
  if (mk) {
    const val = Number(mk[1])
    if (val >= 16 && val <= 2048) return val * 1_000
  }
  return 0
}

function lookupDiscovered(model: string, discovered?: Record<string, number>): number {
  if (!discovered) return 0
  const raw = (model || '').trim()
  if (raw in discovered && discovered[raw] >= 4096) return Math.round(discovered[raw])
  const low = raw.toLowerCase()
  for (const [k, v] of Object.entries(discovered)) {
    if (k.trim().toLowerCase() === low && v >= 4096) return Math.round(v)
  }
  return 0
}

export function modelContextWindow(
  model: string,
  providerId = '',
  customLimit = 0,
  discovered?: Record<string, number>,
): number {
  const ov = Math.round(Number(customLimit) || 0)
  if (ov >= 4096) return ov
  const found = lookupDiscovered(model, discovered)
  if (found) return found
  const m = (model || '').trim().toLowerCase()
  const suffixVal = parseExplicitWindowSuffix(m)
  if (suffixVal) return suffixVal
  if ((providerId || '').trim().toLowerCase() === 'ollama') return 32_768
  if (
    m.includes('grok-4.1-fast') ||
    m.includes('grok-4-fast') ||
    m.includes('grok-4.2') ||
    m.includes('grok-5') ||
    m.includes('gemini-1.5-pro')
  )
    return 2_000_000
  if (m.includes('gpt-5.4')) return 1_050_000
  if (
    m.includes('gemini-') ||
    m.includes('gpt-6') ||
    m.includes('gpt-4.1') ||
    m.includes('claude-opus-4-6') ||
    m.includes('claude-sonnet-4-6') ||
    m.includes('claude-opus-4.6') ||
    m.includes('claude-sonnet-4.6') ||
    m.includes('claude-4-6') ||
    m.includes('claude-4.6') ||
    m.includes('claude-opus-5') ||
    m.includes('claude-sonnet-5') ||
    m.includes('claude-fable-5') ||
    m.includes('claude-5') ||
    m.includes('deepseek-v4') ||
    m.includes('deepseek-flash') ||
    m.includes('llama4') ||
    m.includes('llama-4') ||
    m.includes('minimax-m1')
  )
    return 1_000_000
  if (m.includes('gpt-5') || m.includes('codex')) return 400_000
  if (
    m.includes('grok-4') ||
    m.includes('kimi-k2') ||
    m.includes('qwen3.5') ||
    m.includes('qwen-3.5') ||
    m.includes('qwen3-coder') ||
    m.includes('qwen3-max') ||
    m.includes('doubao-seed')
  )
    return 262_144
  if (
    m.includes('glm-5') ||
    m.includes('glm-4.5') ||
    m.includes('glm-4.6') ||
    m.includes('glm-4.7') ||
    m.includes('minimax')
  )
    return 204_800
  if (m.includes('claude-') || m.includes('o3') || m.includes('o4')) return 200_000
  if (
    m.includes('deepseek-') ||
    m.includes('gpt-4o') ||
    m.includes('o1') ||
    m.includes('qwen3') ||
    m.includes('glm-4') ||
    m.includes('mistral') ||
    m.includes('grok-3') ||
    m.includes('kimi') ||
    m.includes('moonshot')
  )
    return 128_000
  return 128_000
}

export function resolveProviderContextLimit(
  model: string,
  providerId: string,
  status?: Pick<
    Status,
    'activeProvider' | 'activeModel' | 'activeContextLimit' | 'activeContextSource' | 'providerContexts'
  > | null,
): {
  limit: number
  source: 'override' | 'api' | 'catalog'
  providerKind: string
  override: number
  discovered?: Record<string, number>
} {
  const pctx =
    status?.providerContexts?.[providerId] ??
    (!providerId && status?.activeProvider ? status.providerContexts?.[status.activeProvider] : undefined)
  const providerKind = pctx?.kind || ''
  const override = Math.round(Number(pctx?.contextWindow) || 0)
  const discovered = pctx?.modelContextWindows
  if (override >= 4096) {
    return { limit: override, source: 'override', providerKind, override, discovered }
  }
  const found = lookupDiscovered(model, discovered)
  if (found >= 4096) {
    return { limit: found, source: 'api', providerKind, override: 0, discovered }
  }
  const statusLimit = Math.round(Number(status?.activeContextLimit) || 0)
  const sameActive =
    !!status?.activeModel &&
    status.activeModel.trim().toLowerCase() === (model || '').trim().toLowerCase() &&
    (!providerId ||
      (status.activeProvider || '').trim().toLowerCase() === providerId.trim().toLowerCase())
  if (sameActive && statusLimit >= 4096) {
    const src =
      status.activeContextSource === 'override'
        ? 'override'
        : status.activeContextSource === 'api'
          ? 'api'
          : 'catalog'
    return {
      limit: statusLimit,
      source: src,
      providerKind,
      override: src === 'override' ? statusLimit : 0,
      discovered,
    }
  }
  const kindOrId = providerKind || providerId
  return {
    limit: modelContextWindow(model, kindOrId, 0, undefined),
    source: 'catalog',
    providerKind,
    override: 0,
    discovered,
  }
}

function isPromptMessage(m: Message): boolean {
  return (
    !m.error &&
    !m.setup &&
    m.origin !== 'guide' &&
    (!m.stopped || !!m.pausedSaved) &&
    (!!m.text.trim() || !!m.files?.length || (!!m.pausedSaved && !!m.traces?.length))
  )
}

function lastMeasurableMessage(list: Message[]): Message | undefined {
  for (let i = list.length - 1; i >= 0; i--) {
    if (isPromptMessage(list[i])) return list[i]
  }
  return undefined
}

function estimateMessageTokens(m?: Message): number {
  if (!m) return 0
  let total = estimateTokens(m.text)
  if (m.files) {
    for (const f of m.files) total += isImageAttachment(f) ? 1000 : estimateTokens(f.content)
  }
  if (m.role === 'assistant' && m.traces?.length) {
    const doneCount = m.traces.filter((t) => t.status === 'done' || t.status === 'error').length
    total += Math.min(500, doneCount * 65)
  }
  return total
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x3000 && code <= 0x9fff) cjk++
  }
  const other = text.length - cjk
  return Math.ceil(cjk * 0.85 + other / 3.8)
}

export function formatTokens(n: number): string {
  const safe = Math.max(0, Math.round(n))
  if (safe < 1000) return String(safe)
  if (safe < 100_000) return (safe / 1000).toFixed(1).replace(/\.0$/, '') + 'K'
  if (safe < 1_000_000) return Math.round(safe / 1000) + 'K'
  return (safe / 1_000_000).toFixed(2).replace(/\.?0+$/, '') + 'M'
}

export function computeContextUsage(params: {
  model: string
  providerId?: string
  providerKind?: string
  customLimit?: number
  discovered?: Record<string, number>
  limitSource?: 'override' | 'api' | 'catalog'
  agentEnabled: boolean
  messages: Message[]
  draft: string
  files: Attachment[]
  citationText?: string
  soulText?: string
  sharedSoulText?: string
  memoriesCount?: number
  tasksCount?: number
  threadsCount?: number
  liveUsage?: ThreadUsageRecord
  streaming?: boolean
  streamingMessageId?: string
}): ContextUsageSnapshot {
  const {
    model,
    providerId = '',
    providerKind = '',
    customLimit = 0,
    discovered,
    limitSource,
    agentEnabled,
    messages,
    draft,
    files,
    citationText = '',
    soulText = '',
    sharedSoulText = '',
    memoriesCount = 0,
    tasksCount = 0,
    threadsCount = 0,
    liveUsage,
    streaming = false,
    streamingMessageId = '',
  } = params

  const norm = (s?: string) => (s || '').trim().toLowerCase()
  const modelMatches = !norm(model) || !norm(liveUsage?.model) || norm(liveUsage?.model) === norm(model)
  const lastMeasurable = lastMeasurableMessage(messages)
  const apiFresh =
    !!liveUsage &&
    liveUsage.contextTokens > 0 &&
    modelMatches &&
    ((streaming && liveUsage.lastMessageId === streamingMessageId) ||
      (!streaming && lastMeasurable?.id === liveUsage.lastMessageId))
  const prevMeasurable = streaming ? lastMeasurableMessage(messages.slice(0, -1)) : undefined
  const streamingCarryForward =
    streaming &&
    !apiFresh &&
    !!liveUsage &&
    liveUsage.contextTokens > 0 &&
    modelMatches &&
    !!prevMeasurable &&
    prevMeasurable.id === liveUsage.lastMessageId

  const hasOverride = Math.round(Number(customLimit) || 0) >= 4096
  const hasDiscovered = lookupDiscovered(model, discovered) >= 4096
  const baseLimit = modelContextWindow(model, providerKind || providerId, customLimit, discovered)
  const limit =
    hasOverride || hasDiscovered
      ? baseLimit
      : (apiFresh || streamingCarryForward) && liveUsage.contextLimit > 0
        ? liveUsage.contextLimit
        : baseLimit
  const resolvedLimitSource: 'override' | 'api' | 'catalog' = hasOverride
    ? 'override'
    : hasDiscovered
      ? 'api'
      : (limitSource ?? 'catalog')
  const budget = contextBudgetForWindow(limit)
  const promptMessages = messages.filter(isPromptMessage)
  const working = workingContext(promptMessages, budget)

  const system =
    750 +
    (agentEnabled ? 2800 : 0) +
    estimateTokens(soulText) +
    estimateTokens(sharedSoulText) +
    Math.min(memoriesCount, 28) * 28 +
    Math.min(tasksCount, 48) * 18 +
    Math.min(threadsCount + 1, 21) * 22

  let history = estimateTokens(working.compact?.summary ?? '')
  for (const m of working.messages) history += estimateMessageTokens(m)

  let draftTokens = estimateTokens(draft) + estimateTokens(citationText)
  for (const f of files) draftTokens += isImageAttachment(f) ? 1000 : estimateTokens(f.content)

  const pendingMsgTokens = streamingCarryForward ? estimateMessageTokens(messages.at(-1)) : 0
  const used = apiFresh
    ? liveUsage.contextTokens + (streaming ? 0 : draftTokens)
    : streamingCarryForward
      ? liveUsage.contextTokens + pendingMsgTokens
      : system + history + draftTokens
  const source: 'api' | 'estimated' = apiFresh && !liveUsage.estimated ? 'api' : 'estimated'

  let bSystem = system
  let bHistory = history
  let bTools = 0
  const bDraft = (apiFresh && streaming) || streamingCarryForward ? 0 : draftTokens

  if (apiFresh || streamingCarryForward) {
    const apiTotal = Math.max(0, liveUsage.contextTokens)
    if (liveUsage.breakdown) {
      bSystem = Math.max(0, Math.min(apiTotal, Math.round(liveUsage.breakdown.system ?? 0)))
      bTools = Math.max(0, Math.min(apiTotal - bSystem, Math.round(liveUsage.breakdown.tools ?? 0)))
    } else if (system + history <= apiTotal) {
      bSystem = system
      bTools = apiTotal - system - history
    } else {
      const rawSum = Math.max(1, system + history)
      bSystem = Math.round((apiTotal * system) / rawSum)
      bTools = 0
    }
    bHistory = Math.max(0, apiTotal - bSystem - bTools) + pendingMsgTokens
  }

  const promptRef = apiFresh ? liveUsage.promptTokens || liveUsage.contextTokens : 0
  const clampedCached = apiFresh ? Math.min(Math.max(0, liveUsage.cachedTokens ?? 0), promptRef) : 0
  const cacheHitRate =
    promptRef > 0 && clampedCached > 0 ? Math.min(100, Math.round((clampedCached / promptRef) * 100)) : 0
  const percent = limit > 0 ? Math.min(100, Math.max(0, (used / limit) * 100)) : 0
  const level: 'normal' | 'warn' | 'danger' =
    percent >= 90 ? 'danger' : percent >= 70 ? 'warn' : 'normal'

  return {
    model,
    limit,
    limitSource: resolvedLimitSource,
    used,
    percent,
    level,
    source,
    breakdown: { system: bSystem, history: bHistory, tools: bTools, draft: bDraft },
    compactedCount: working.compact?.count ?? 0,
    lastOutputTokens: apiFresh ? (liveUsage.lastOutputTokens ?? liveUsage.outputTokens ?? 0) : 0,
    cachedTokens: clampedCached,
    cacheHitRate,
  }
}
