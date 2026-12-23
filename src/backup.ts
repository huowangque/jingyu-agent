import { decodeRow } from './api'
import { groupId, profileKey, projectMember, scopeOf, shared, validMember } from './company'
import { conversation, restoreLegacy } from './conversation'
import { rows, type Edit, type Stored } from './types'

// Do not let an older client treat the whole company as a single chat.
// Every row in a v2 file carries an explicit owner, including the original whale.
export function exportCompany(all: Stored[]) {
  return {
    format: 'omnicore-v2',
    exported: new Date(),
    items: all.filter((r) => r.data).map((r) => ({ ...r, scope: scopeOf(r) })),
  }
}
function belongsHere(item: Stored) {
  const scope = scopeOf(item)
  switch (item.kind) {
    case 'profile':
      return validMember(scope) && item.id === profileKey(scope)
    case 'common':
      return scope === shared && item.id === 'common'
    case 'project':
      return scope === shared && /^project_[a-f0-9]{24}$/.test(item.id)
    case 'group':
      return groupId(scope) && item.id === scope
    case 'round':
      return groupId(scope) && /^round_[a-f0-9]{24}$/.test(item.id)
    case 'chat':
    case 'history':
      return !scope && item.id.startsWith(item.kind + '_')
    case 'task':
    case 'document':
    case 'memory':
      return (scope === shared || validMember(scope)) && item.id.startsWith(item.kind + '_')
    default:
      return validMember(scope) && item.id.startsWith(item.kind + '_')
  }
}
export function prepareRestore(data: unknown, current: Stored[]) {
  if (
    !data ||
    typeof data !== 'object' ||
    !('format' in data) ||
    !('items' in data) ||
    !['omnicore-v1', 'omnicore-v2'].includes(String(data.format)) ||
    !Array.isArray(data.items) ||
    data.items.length > 50000
  ) {
    throw Error('请使用灵核导出的备份文件')
  }
  const out = new Map<string, Edit>()
  const existing = new Map(current.map((item) => [item.id, item]))
  const old: Stored[] = []
  const messages = new Map<string, Set<string>>()
  const seenMessages = (scope: string) => {
    let seen = messages.get(scope)
    if (!seen) {
      const own = projectMember(current, scope)
      const history = conversation(own.turns, own.legacy, own.history)
      seen = new Set(history.chat.messages.map((m) => m.id))
      messages.set(scope, seen)
    }
    return seen
  }
  for (const r of data.items) {
    const item = decodeRow(r)
    if (!item?.data) throw Error('备份中有无法识别的记录，未导入。请检查文件或更新客户端。')
    if ((data.format === 'omnicore-v2' && typeof r.scope !== 'string') || !belongsHere(item)) {
      throw Error('记录归属不完整，为避免混合不同助理的数据，本次未导入。')
    }
    const scope = scopeOf(item)
    const prior = existing.get(item.id)
    if (prior && (scopeOf(prior) !== scope || prior.kind !== item.kind))
      throw Error('有记录与现有工作空间冲突，本次未导入。')
    if (prior?.data || out.has(item.id)) continue
    if (item.kind === 'chat' || item.kind === 'history') {
      old.push(item)
      continue
    }
    if (item.kind === 'round' && 'status' in item.data && item.data.status === 'running')
      item.data.status = 'stopped'
    if (item.kind === 'turn' && 'messages' in item.data) {
      const seen = seenMessages(scope)
      if (item.data.messages.some((m) => seen.has(m.id))) continue
      item.data.messages.forEach((m) => seen.add(m.id))
    }
    out.set(item.id, {
      id: item.id,
      kind: item.kind,
      scope,
      data: item.data,
      expected: prior?.version ?? '',
    })
  }
  for (const turn of restoreLegacy(rows(old, 'chat'), rows(old, 'history'), seenMessages(''))) {
    const prior = existing.get(turn.id)
    if (!prior?.data && !out.has(turn.id) && !prior?.scope)
      out.set(turn.id, { ...turn, scope: '', expected: prior?.version ?? '' })
  }
  // Refuse orphaned records before submitting any batches. Saving the parent
  // definitions first also keeps a partially completed import navigable.
  const present = (id: string) => out.has(id) || !!existing.get(id)?.data
  for (const item of out.values()) {
    const scope = item.scope ?? ''
    if (scope && scope !== shared && !present(groupId(scope) ? scope : profileKey(scope)))
      throw Error('备份缺少对应的助理或群组，请使用完整的备份文件。')
  }
  const priority = (item: Edit) =>
    item.kind === 'profile' || item.kind === 'common' || item.kind === 'project'
      ? 0
      : item.kind === 'group'
        ? 1
        : 2
  return [...out.values()].sort((a, b) => priority(a) - priority(b))
}
