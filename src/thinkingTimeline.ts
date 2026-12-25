import type { AgentTrace, Message, ThinkingStep } from './types'

export type TimelineGroup = {
  step: number
  thinking?: string
  traces: AgentTrace[]
}

export function appendThinkingStep(
  steps: ThinkingStep[] | undefined,
  part: string,
  step?: number,
): { steps: ThinkingStep[]; combined: string; activeStep: number } {
  const prev = steps ? steps.map((s) => ({ ...s })) : []
  const targetStep =
    typeof step === 'number' && Number.isFinite(step) && step >= 1
      ? Math.floor(step)
      : (prev.at(-1)?.step ?? 1)
  const existing = prev.find((s) => s.step === targetStep)
  if (existing) {
    existing.text += part
  } else {
    prev.push({ step: targetStep, text: part })
    prev.sort((a, b) => a.step - b.step)
  }
  const combined =
    prev.length === 1
      ? prev[0].text
      : prev.map((s) => `[第 ${s.step} 轮思考]\n${s.text.trimEnd()}`).join('\n\n')
  return { steps: prev, combined, activeStep: targetStep }
}

export function buildReactTimeline(
  m: Pick<Message, 'thinking' | 'thinkingSteps' | 'traces'>,
): TimelineGroup[] {
  const thinkingSteps = (m.thinkingSteps ?? []).filter((s) => s.text.length > 0)
  const traces = m.traces ?? []
  const hasStructuredSteps =
    thinkingSteps.length > 0 || traces.some((t) => typeof t.step === 'number' && t.step >= 1)

  if (!hasStructuredSteps) {
    if (!m.thinking && !traces.length) return []
    return [{ step: 1, thinking: m.thinking || undefined, traces }]
  }

  const groups = new Map<number, TimelineGroup>()
  const ensure = (step: number): TimelineGroup => {
    const existing = groups.get(step)
    if (existing) return existing
    const created: TimelineGroup = { step, traces: [] }
    groups.set(step, created)
    return created
  }

  for (const s of thinkingSteps) {
    ensure(s.step).thinking = s.text
  }
  for (const t of traces) {
    const step = typeof t.step === 'number' && t.step >= 1 ? Math.floor(t.step) : 1
    ensure(step).traces.push(t)
  }

  return Array.from(groups.values()).sort((a, b) => a.step - b.step)
}
