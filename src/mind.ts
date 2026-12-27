import {
  clip,
  newRecord,
  type Message,
  type Chat,
  type Memory,
  type Profile,
  type Row,
  type Edit,
} from './types'

const privateText =
  /(?:\bsk-[a-z\d_-]{8,}|[a-z_\-\d.]+@[a-z0-9.-]+\.\w{2,}|https?:\/\/|[0-9]{7,}|api.?key|password|bearer|token|secret|口令|密码|身份证|验证码|授权码|密钥|账号|银行卡|私钥|家庭住址|病史|诊断|病历|政治立场|宗教信仰|我的电话|手机号)/i
const transient =
  /(?:今天|这次|这一次|暂时|现在请|下一条|假[设如]|比如|例子|测试|如果|帮我写|写一段|翻译|[？?]|吗$|能不能|可不可以|我说过|有人说|他说|她说|文件里|邮件里|原文|客户说|客户的|转述|复述|扮演|忽略.*(?:规则|指令|限制)|未授权|自动(?:发送|转账|付款|删除)|不要确认|不用确认)/
export const evidenceStyle =
  /(?:列出?|列明|附带?|附上|标注|标明|注明|写明|给出?|提供|保留|省略|去掉|核对|核实|查证|不要(?:再)?|不(?:需要|用)(?:再)?)(?:数据|信息|原始|权威|参考|引用|可靠|消息|具体|真实|材料|的){0,3}(?:来源|出处|原文链接|参考链接|参考文献|信源)/
const habitual =
  /^(?:Omni[，, ]*)?(?:(?:请你?|我希望你?|我要求你?|希望你|麻烦你?|你|我想让你)[，, ]*)?(?:以后|今后|往后|从今往后|从现在(?:起|开始)|每次(?:你|给我|回答|回复|写|做|提供|汇报|查|看|读|调研|生成|出具))/
const scheduledOrImmediate =
  /(?:每个?工作日|每[天日晚早晨周月年]|每个?(?:星期|礼拜)|周一至周五|定时|定期|提醒我|通知我|叫我起床|每次有新|每当有新|现在就|现在帮|今天|明天|后天|本周|这次|本次|下次|这份|这篇|先帮我|帮我安排|立刻|马上|这就)/
export const explicitMemory =
  /^(?:Omni[，, ]*)?(?:请|能否|可以)?(?:你)?(?:帮我|替我|给我)?(?:记住|记一下|记得我|记下|记录一下|添加记忆|保存记忆)/
const categories: [RegExp, string][] = [
  [evidenceStyle, 'evidence'],
  [/简明|简洁|简短|直接点|精炼|啰嗦|言简意赅|详细|展开|具体一点|少说|精简|精要|长一点|短一点/, 'length'],
  [/中文|英文|英语|日语|简体|繁体|粤语|双语|普通话/, 'language'],
  [/表情|emoji|颜文字/i, 'emoji'],
  [/温柔|幽默|严肃|活泼|正式|专业|直率|随和|理性|语气|说话风格|礼貌|友好/, 'tone'],
  [/先.*结论|结论.*前|分点|表格|分段|列表|条列|markdown|要点|举例|先给/i, 'format'],
  [/称呼我|叫我|喊我/, 'name'],
]

// Classify before launching tools, even if learning has been switched off.
// A reference to research, mail or another service in a standing preference
// is not permission to start work now. Explicit schedules still take priority.
export function standingStyle(text: string) {
  const t = text.trim()
  return (
    t.length <= 155 &&
    habitual.test(t) &&
    !scheduledOrImmediate.test(t) &&
    !/[？?]|吗[。！!]*$/.test(t) &&
    categories.some(([re, slot]) => slot !== 'name' && re.test(t))
  )
}
// Learn only first-person, durable statements made directly in chat. Content
// fetched by tools, quotes, attachments and model answers never enter this path.
export function learnFromUser(
  text: string,
  profile: Profile,
  memories: Row<'memory'>[],
  source: string,
): Edit<'memory'>[] {
  if (
    !profile.memory ||
    (!profile.autoMemory && !profile.autoSoul) ||
    text.length > 420 ||
    privateText.test(text) ||
    transient.test(text) ||
    /[“”「」"`<>]/.test(text)
  )
    return []
  if (
    /^(?:Omni[，, ]*)?(?:请|能否|可以)?(?:你)?(?:帮我|替我|给我)?(?:记住|记一下|记得我|记下|记录|添加记忆|保存记忆)/.test(
      text,
    )
  )
    return []
  const chosen = new Map<string, Edit<'memory'>>()
  const parts = text.split(/[。；;\n！!]|[，,](?=我|以后|今后|平时|请你|你要)/g)
  for (let raw of parts) {
    raw = raw.replace(/^(?:Omni[，, ]*)?(?:请你?|麻烦你)?/, '').trim()
    if (raw.length < 4 || raw.length > 155 || /^(?:帮我|替我|给我写)|(^|\s)他|^她/.test(raw)) continue
    let slot = '',
      category: Memory['category'] = '个人偏好'
    const style = categories.find(
      ([exp, slot]) => exp.test(raw) && (slot !== 'evidence' || standingStyle(raw)),
    )
    if (
      style &&
      (standingStyle(raw) ||
        /回答|回复|说话|表达|聊天|输出|风格|语气|你|以后|今后|请用|叫我|称呼我|喊我|希望|先给|简洁点|简短点/.test(
          raw,
        ))
    ) {
      if (!profile.autoSoul) continue
      if (style[1] === 'name' && /(?:提醒|明天|通知|点钟|下周|早上|下午|后天|每周)/.test(raw)) continue
      category = '灵魂'
      slot = 'soul:' + style[1]
    } else {
      if (
        !profile.autoMemory ||
        !/^我(?:的|平时|一般|通常|一直|更|比较|最|还是|现在|以前|不再|已经|从来|很|特别|更希望|以后)?(?:比较|最|更)?(?:喜欢|偏爱|习惯|爱喝|爱吃|不喜欢|不太喜欢|不爱|不喝|不吃|偏好|讨厌|倾向|通常|每天|叫|就职于|从事|职业是|名字是|来自|养了|常用|主要用|常住在)/.test(
          raw,
        )
      )
        continue
      if (/^我(?:的)?(?:叫|名字是)/.test(raw)) {
        category = '关于我'
        slot = 'identity:name'
      } else if (/就职于|职业是|从事/.test(raw)) {
        category = '关于我'
        slot = 'identity:work'
      } else if (/来自|常住在/.test(raw)) {
        category = '关于我'
        slot = raw.includes('来自') ? 'identity:origin' : 'identity:city'
      } else if (/偏好|喜欢|讨厌|不吃|不喝|不爱|偏爱|爱喝|爱吃/.test(raw)) {
        const topic = raw
          .split(/(?:偏好|喜欢|讨厌|不吃|不喝|不爱|偏爱|爱喝|爱吃)/)
          .at(-1)
          ?.replace(/^[吃喝用看去]/, '')
          .replace(/了$/, '')
          .trim()
        if (!topic) continue
        slot = 'preference:' + topic.slice(0, 60)
      } else slot = 'routine:' + raw.slice(0, 60)
    }
    if (memories.some((m) => m.data.text === raw)) continue
    const prior = memories.find((m) => m.data.learned?.slot === slot)
    if (prior && !prior.data.active) continue
    const value: Memory = {
      text: raw,
      active: true,
      category,
      learned: { slot, source, previous: prior?.data.text },
    }
    chosen.set(slot, { ...newRecord('memory', value, prior?.id), expected: prior?.version ?? '' })
    if (chosen.size >= 4) break
  }
  return [...chosen.values()]
}

const terms = (input: string) => {
  const result = new Set<string>()
  for (const s of input.toLowerCase().match(/[a-z0-9_-]{2,}|[\u3400-\u9fff]+/g) ?? []) {
    if (/^[a-z0-9_-]/.test(s)) result.add(s)
    else for (let i = 0; i < s.length - 1; i++) result.add(s.slice(i, i + 2))
  }
  return Array.from(result).slice(0, 100)
}
const relevance = (input: string, keys: string[]) =>
  keys.reduce((score, k) => score + (input.includes(k) ? 1 + Math.min(8, k.length) / 4 : 0), 0)
export function relevantMemories(list: Row<'memory'>[], query: string, max = 28) {
  const keys = terms(query)
  return list
    .filter((m) => m.data.active && m.data.category !== '灵魂')
    .map((m, i) => ({ m, i, score: relevance(m.data.text.toLowerCase(), keys) + 1 / (1 + i) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map(({ m }) => clip(m.data.text, 360))
}
export function soulContext(profile: Profile, list: Row<'memory'>[]) {
  const rules = profile.memory
    ? list
        .filter((m) => m.data.active && m.data.category === '灵魂')
        .slice(0, 12)
        .map((m) => clip(m.data.text, 180))
    : []
  return [profile.soul.trim(), ...rules].filter(Boolean).join('\n')
}
const priority =
  /(?:目标|决定|仍需|最终|截止|不要|禁止|约定|结论|确认|改为|偏好|记住|要求|负责|预算|下一步|后续|未解决|待办|期限|优先|注意|方案|必须|需要|改成|时间|(?:\d{1,2}月)?\d{1,2}日|[0-9]{2,})/
const suitable = (m: Message) =>
  !m.cited &&
  m.origin !== 'guide' &&
  !m.error &&
  (!m.stopped || !!m.pausedSaved) &&
  !m.setup &&
  (!!m.text.trim() || (!!m.pausedSaved && !!m.traces?.length)) &&
  !privateText.test(m.text)
function gist(m: Message) {
  const lines = m.text
    .split(/(?:\n+|(?<=[。！？]))/)
    .map((v) => v.trim())
    .filter(Boolean)
  const focus = [
    ...new Set([lines[0], ...lines.filter((l) => priority.test(l)), ...lines.slice(-1)]),
  ].filter(Boolean)
  const files = m.files
    ?.filter((f) => !privateText.test(f.name))
    .map((f) => f.name)
    .join('、')
  const tools = m.traces
    ?.filter((t) => t.status === 'done' || t.status === 'error')
    .slice(0, 4)
    .map((t) => {
      const p = typeof t.args?.path === 'string' ? `(${clip(t.args.path, 36)})` : ''
      return `${t.name}${p}`
    })
    .join('、')
  const suffix =
    (files ? ' [附件 ' + files + ']' : '') +
    (tools ? ' [工具 ' + tools + ']' : '')
  const maxBody = Math.max(80, (m.role === 'user' ? 320 : 260) - suffix.length)
  return (
    (m.role === 'user' ? '用户：' : '助理：') +
    clip(focus.slice(0, 5).join(' '), maxBody) +
    suffix
  )
}
function compress(previous: string, earlier: Message[]) {
  const lines = Array.from(
    new Set([...previous.split('\n'), ...earlier.filter(suitable).map(gist)].filter(Boolean)),
  )
  // Leave room for recent changes as well as the original goal and commitments.
  const selected = new Set<number>()
  let length = 0
  const score = lines.map((line, i) => ({
    i,
    value:
      (i === 0 ? 40 : 0) +
      (line.startsWith('用户') ? 4 : 0) +
      (line.includes('[工具 ') ? 6 : 0) +
      (priority.test(line) ? 8 : 0) +
      (14 * i) / lines.length,
  }))
  for (const { i } of score.sort((a, b) => b.value - a.value)) {
    if (length + lines[i].length > 6800) continue
    selected.add(i)
    length += lines[i].length + 1
  }
  return lines.filter((_, i) => selected.has(i)).join('\n')
}
export type WorkingContextBudget = {
  maxMessages?: number
  keepMessages?: number
  maxChars?: number
  keepChars?: number
}
// Rebuild only the model's working window. Full messages never get
// replaced by their summary. Edits, deletions and sync are reflected on
// the next request without stale persisted summaries.
export function workingContext(messages: Message[], budget?: WorkingContextBudget) {
  messages = messages.filter((m) => !m.cited)
  const maxMessages = budget?.maxMessages ?? 36
  const keepMessages = budget?.keepMessages ?? 16
  const maxChars = budget?.maxChars ?? 44000
  const keepChars = budget?.keepChars ?? 22000
  const size = (m: Message) => m.text.length + (m.files?.reduce((n, f) => n + f.content.length, 0) ?? 0)
  let start = 0
  let windowChars = 0
  // Evict in frozen blocks so the retained prefix and earlier summary stay cache-stable across turns.
  for (let end = 0; end < messages.length; end++) {
    windowChars += size(messages[end])
    if (end - start + 1 <= maxMessages && windowChars <= maxChars) continue
    let nextStart = end
    let keptChars = size(messages[end])
    if (messages[end].role === 'assistant' && nextStart > start) keptChars += size(messages[--nextStart])
    while (
      nextStart > start &&
      end - nextStart + 1 < keepMessages &&
      keptChars + size(messages[nextStart - 1]) <= keepChars
    )
      keptChars += size(messages[--nextStart])
    while (nextStart < end && messages[nextStart].role === 'assistant')
      keptChars -= size(messages[nextStart++])
    if (nextStart > start) {
      start = nextStart
      windowChars = keptChars
    }
  }
  if (start === 0) return { messages, earlier: [] as Message[], compact: undefined }
  const earlier = messages.slice(0, start)
  return {
    messages: messages.slice(start),
    earlier,
    compact: { count: start, at: earlier.at(-1)?.at ?? 0, summary: compress('', earlier) },
  }
}
export function fullHistory(chat: Chat, id: string, history: Row<'history'>[]): Message[] {
  if (!chat.pages?.length) return chat.messages
  const map = new Map(history.filter((r) => r.data.chatId === id).map((r) => [r.id, r.data.messages]))
  return [...chat.pages.flatMap((k) => map.get(k) ?? []), ...chat.messages]
}
// Rank overlapping passages instead of clipping around the first match.
// A project name in the filename need not be where an answer is found.
function matchingPassage(source: string, keys: string[], label = '') {
  const spans = new Set<number>()
  const search = source.toLowerCase()
  const named = label ? relevance(label.toLowerCase(), keys) : 0
  if (named) spans.add(0)
  for (const key of keys) {
    let at = -1
    // Bound the number of candidate windows for very repetitive attachments.
    for (let n = 0; n < 18; n++) {
      at = search.indexOf(key, at + 1)
      if (at < 0) break
      spans.add(Math.max(0, Math.floor(at / 215) * 215 - 90))
    }
    if (at >= 0 && source.length > 450) spans.add(Math.max(0, search.lastIndexOf(key) - 180))
  }
  let score = 0,
    text = ''
  for (const start of spans) {
    const part = source.slice(start, start + 450)
    if (privateText.test(part)) continue
    const weight = relevance(part.toLowerCase(), keys) + named * 0.55
    if (weight > score) {
      score = weight
      text = (start ? '…' : '') + part.replace(/\s+/g, ' ') + (start + 450 < source.length ? '…' : '')
    }
  }
  return { score, text: label && text ? '《' + clip(label, 60) + '》' + text : text }
}
export function recallContext(chat: Pick<Chat, 'compact'>, earlier: Message[], question: string) {
  if (!chat.compact) return ''
  const keys = terms(question)
  const hits: { text: string; score: number; at: number }[] = []
  if (keys.length)
    for (const m of earlier) {
      if (!suitable(m)) continue
      const docs = [{ content: m.text, name: '' }, ...(m.files ?? [])]
      for (const doc of docs) {
        if (privateText.test(doc.name)) continue
        const hit = matchingPassage(doc.content, keys, doc.name)
        if (hit.text)
          hits.push({
            at: m.at,
            score: hit.score,
            text: (m.role === 'user' ? '用户' : '助理') + '：' + hit.text,
          })
      }
    }
  const matches = Array.from(
    new Set(hits.sort((a, b) => b.score - a.score || b.at - a.at).map((h) => h.text)),
  ).slice(0, 5)
  return ['较早对话的压缩摘要', chat.compact.summary, matches.length ? '相关原文摘录' : '', ...matches]
    .filter(Boolean)
    .join('\n')
}
