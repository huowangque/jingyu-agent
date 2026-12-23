import { fullHistory, workingContext } from './mind'
import type { Row, Message, Edit, Chat } from './types'

export const conversationTitle = '与Omni的对话'
export type TurnOwner = Row<'turn'> | Row<'chat'> | Row<'history'>
type Pair = { at: number; key: string; messages: Message[] }

// Filter by threadId when provided: undefined returns all, '' returns main thread,
// and a non-empty id returns strictly that isolated thread.
export function conversation(
  turns: Row<'turn'>[],
  legacy: Row<'chat'>[],
  pages: Row<'history'>[],
  threadId?: string,
) {
  const groups: Pair[] = []
  const owners = new Map<string, TurnOwner>()
  const add = (list: Message[], owner: TurnOwner) => {
    let current: Pair | undefined
    for (const m of list) {
      if (m.origin === 'guide' || owners.has(m.id)) continue
      owners.set(m.id, owner)
      if (
        !current ||
        m.role === 'user' ||
        current.messages.length >= 2 ||
        current.messages[0].role !== 'user'
      ) {
        current = { at: m.at, key: m.id, messages: [] }
        groups.push(current)
      }
      current.messages.push(m)
    }
  }
  const filteredTurns =
    threadId === undefined ? turns : turns.filter((row) => (row.data.threadId ?? '') === threadId)
  for (const row of filteredTurns) add(row.data.messages, row)
  if (threadId === undefined || threadId === '') {
    for (const row of legacy) {
      const related = pages.filter((p) => p.data.chatId === row.id)
      const byPage = new Map(related.map((p) => [p.id, p]))
      for (const id of row.data.pages ?? []) {
        const segment = byPage.get(id)
        if (segment) add(segment.data.messages, segment)
      }
      add(row.data.messages, row)
    }
  }
  groups.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const messages = groups.flatMap((g) => g.messages)
  const { compact } = workingContext(messages)
  const chat: Chat = { title: conversationTitle, messages, compact }
  return { chat, owners }
}

// Replacing a failed answer or accepting a suggestion updates only its
// owning record. Legacy sources keep their original structure for rollback.
export function updateMessages(owner: TurnOwner, messages: Message[]): Edit {
  return { id: owner.id, kind: owner.kind, expected: owner.version, data: { ...owner.data, messages } }
}

export function exchangeToSave(
  owner: TurnOwner | undefined,
  turnID: string,
  question: Message,
  answer?: Message,
  threadId?: string,
): Edit {
  const messages = answer ? [question, answer] : [question]
  if (!owner) {
    const data = threadId ? { threadId, messages } : { messages }
    return { kind: 'turn', id: turnID, expected: '', data }
  }
  const before = owner.data.messages
  const i = before.findIndex((m) => m.id === question.id)
  if (i < 0) throw new Error('该消息已变更')
  return updateMessages(owner, [
    ...before.slice(0, i),
    ...messages,
    ...before.slice(i + (before[i + 1]?.role === 'assistant' ? 2 : 1)),
  ])
}

// Convert old imported chats to deterministic turns without exposing a choice
// of conversation, overwriting a local edit, or duplicating an original.
export function restoreLegacy(legacy: Row<'chat'>[], pages: Row<'history'>[], existing: Set<string>) {
  const out: Edit<'turn'>[] = []
  for (const row of legacy) {
    const list = fullHistory(row.data, row.id, pages)
    for (let i = 0; i < list.length; i++) {
      const question = list[i]
      if (question.role !== 'user' || existing.has(question.id)) continue
      const messages = [question]
      if (list[i + 1]?.role === 'assistant' && !existing.has(list[i + 1].id)) messages.push(list[++i])
      existing.add(question.id)
      for (const message of messages) existing.add(message.id)
      const safe = /^[a-zA-Z0-9_-]{1,78}$/.test(question.id)
      if (!safe) continue
      out.push({ kind: 'turn', id: 'turn_' + question.id, data: { messages } })
    }
  }
  return out
}
