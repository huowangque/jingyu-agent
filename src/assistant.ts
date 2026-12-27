import { relevantMemories, soulContext } from './mind'
import { isImageAttachment } from './files'
import { contextBudgetForWindow, modelContextWindow } from './contextUsage'
import { dateKey, addDays, shortDate, when, orderTasks, overdue, localStamp, parseWhen } from './time.ts'
import { clip, type AgentTrace, type Message, type Attachment, type Profile, type Row, type Suggestion } from './types.ts'

import type { PausePolicy } from './pauseControl.ts'

export interface Context {
  profile: Profile
  tasks: Row<'task'>[]
  memories: Row<'memory'>[]
  now: Date
  shared?: string
  cited?: string
  earlier?: string
  scope?: string
  threadId?: string
  provider?: string
  model?: string
  projectInfo?: string
  threadsIndex?: string
  plugins?: Record<string, boolean>
  contextLimit?: number
  pausePolicy?: PausePolicy
}
export type LocalReply = {
  text: string
  suggestions?: Suggestion[]
  auto?: boolean
  link?: Message['link']
  setup?: boolean
}
const clean = (s: string) => s.replace(/^[\s,，！。:：、]+|[，。！!；;：:\s]+$/g, '').trim()
const safe = (s: string) =>
  !/(?:\bsk-[a-z0-9_-]{12,}|\b(?:api[_ -]?key|password|token)\b|密码|密钥|口令|验证码|私钥|授权码|动态码)/i.test(
    s,
  )
const escaped = (s: string) => s.replace(/[\\\[\]*~_`<>#|]/g, '\\$&').replace(/\r?\n/g, ' ')
export function inferCategory(text: string): Suggestion['category'] {
  if (/喜欢|不吃|偏好|希望|讨厌|习惯|爱喝|过敏|爱吃|回答|称呼|倾向|忌口/.test(text)) return '个人偏好'
  if (/灵感|点子|创意|想做|方案/.test(text)) return '灵感'
  return '关于我'
}

function maybeMemory(q: string, c: Context): LocalReply | undefined {
  const match = q.match(
    /^(?:Omni[，, ]*)?(?:请|能否|可以)?(?:你)?(?:帮我|替我|给我)?(记住|记一下|请记住|记得我|记下|记录一下|记录|添加记忆|保存记忆)(?:这(?:一)?点|这个(?:偏好|想法|灵感)|一个(?:想法|灵感))?[，,：: ]*(.+)$/s,
  )
  if (
    !match ||
    /(?:你还?记得我|记得我(?:什么|哪些|的偏好|的名字|喜欢什么))/.test(q) ||
    /[吗呢？?]$/.test(q) ||
    (/^(?:今天|明天|下周|昨天)/.test(match[2]) && q.includes('提醒'))
  )
    return
  const text = clean((match[1] === '记得我' ? '我' : '') + match[2])
  if (!text) return
  if (!safe(text))
    return {
      text: '这句话可能含有敏感凭据，我没有把它加入记忆。请使用设置中的密钥输入框，其他密码请保管在密码管理器里。',
    }
  if (!c.profile.memory)
    return {
      text: '记忆功能已关闭，这次没有保存。你可以在设置的「记忆与灵魂」中打开「参考个人记忆」，再告诉我需要记住的内容。',
      link: 'memories',
    }
  if (c.memories.some((m) => m.data.text === text))
    return { text: '这条已经在记忆里了，保留一份就好。', link: 'memories' }
  if (text.length > 1000) return { text: '这段话有点长，请把希望我记住的内容缩短到 1,000 字以内。' }
  const category = /灵感|点子|想法/.test(q) ? '灵感' : inferCategory(text)
  return {
    text: category === '个人偏好' ? '已记下这条偏好，以后我会留意。' : '好，已记下。',
    suggestions: [{ kind: 'memory', text, category }],
    auto: true,
  }
}

function maybeTask(q: string, c: Context, connected: boolean): LocalReply | undefined {
  const parsed = parseWhen(q, c.now)
  if (!parsed.time && !parsed.date && /叫我/.test(q) && !/提醒|通知|点钟|以后再|起床|起来/.test(q))
    return
  const direct =
    /(?:提醒我|叫我|通知我|帮我提醒|[新添]加(?:一[个条项份])?(?:待办|日程|提醒|任务)|新建(?:一[个条项份])?(?:待办|任务|日程|提醒)|设(?:置)?(?:一个|个)?提醒|列入(?:待办|日程)|加入(?:待办|日程)|安排(?:一[个场项])?(?:日程|会议)|^待办[ :：]|^日程[ :：]|^提醒[ :：]|记得要)/
  const scheduled =
    parsed.date &&
    parsed.time &&
    !/怎么|为什么|几点|哪里|要不要|可[以否]|有哪些|看看|怎么样|记得吗|是否|天气|下雨|预报|温度|高铁|机票|票价|有空|冲突|查询|查查|多少|[吗呢么吧？?]$/.test(
      q,
    )
  const scheduleAsk =
    /^(?:请)?(?:Omni[，, ]*)?(?:帮我|帮忙|替我|给我)?(?:把|在)?(?:安排|加上|预约|计划)/.test(q)
  const isAction =
    /^(?:我\s*)?(?:要|需要|去|请)?(?:开会|会[面议]|买|提交|准备|面试|出发|出门|上课|上班|锻炼|复习|健身|运动|跑步|吃|喝|检查|参加|去|汇报|交|送|找|联系|拜访|给|接|打电话|看|见|复盘|读|学习|预订|预约|坐|前往|更新|处理|取|领取)/.test(
      parsed.rest,
    )
  if (
    !direct.test(q) &&
    !(scheduled && (scheduleAsk || isAction)) &&
    !/^(?:新增|创建)(?:一[个条项份])?(?:待办|日程|提醒|任务)/.test(q)
  )
    return
  if (
    /别提醒|不用提醒|不需要提醒|不(?:要|用)|取消|改成|改到|修改|如何|怎么|写一|帮我写|告诉我|翻译|[?？]$|如果|下次|举个例子|你能不能/.test(
      q,
    )
  )
    return
  let text = parsed.rest
    .replace(/^(?:Omni[，, ]*)?(?:请你|请|你)?(?:帮我|给我|替我|帮忙)?(?:把|在|于)?\s*/, '')
    .replace(
      /(?:请你|请)?(?:帮我|给我|替我)?(?:提醒我(?:要)?|记得要|通知我|叫我|帮我提醒|(?:添加|新建|增加|新增|创建|加|记)(?:一?[个条项份])?(?:待办事项|待办|任务|日程|提醒)|设(?:置)?(?:一个|个)?提醒|放进日程|加入(?:到)?(?:待办|日程)|列入(?:待办|日程))/g,
      ' ',
    )
    .replace(/^\s*(?:提醒|待办|日程|安排)(?:事项|一个|一下|一场|日程)?\s*/, '')
    .replace(/(?:的时候|时)?\s*[，,:]?\s*(?:请)?(?:帮我|给我|替我)?(?:安排一下|安排|提醒一下)\s*$/, '')
    .replace(/^(?:的时候|时|要|需要|我想|我得|我需要|我要|帮我|替我|给我|我\s+)\s*/, '')
    .replace(/\s+/g, ' ')
  text = clean(text)
  if (!text || text.length > 800 || /^(?:什么|什么事|什么了|干嘛|做什么|一下|一个)$/.test(text)) return
  const anotherTime = parseWhen(text, c.now)
  if (anotherTime.date || anotherTime.time || /(?:每[天周年月个]|工作日|重复|每隔)/.test(q)) {
    if (connected) return
    return { text: '我识别到多个时间。请分开安排，或通过「定时任务」设置重复提醒。', link: 'tasks' }
  }
  const task: Suggestion = { kind: 'task', text, date: parsed.date, time: parsed.time }
  if (
    c.tasks.some(
      (t) =>
        !t.data.done &&
        t.data.text === text &&
        t.data.date === parsed.date &&
        t.data.time === parsed.time,
    )
  ) {
    return { text: '这件事已经在你的待办里了，我没有重复添加。', link: 'tasks' }
  }
  const conflict =
    parsed.date &&
    parsed.time &&
    c.tasks.find((t) => !t.data.done && t.data.date === parsed.date && t.data.time === parsed.time)
  if (conflict)
    return {
      text: '这个时间已有「' + escaped(conflict.data.text) + '」，要继续添加还是调整时间？',
      suggestions: [task],
    }
  if (
    parsed.unclear ||
    (!parsed.time && /提醒|叫我|通知/.test(q)) ||
    text.length > 130 ||
    /并且|然后|[；;]/.test(text)
  ) {
    return { text: '请先核对这项安排。可以通过「编辑」补充或调整提醒时间。', suggestions: [task] }
  }
  return {
    text: parsed.time
      ? '好，' + when({ date: parsed.date, time: parsed.time }, c.now) + ' 提醒你。'
      : '已加到待办清单。',
    suggestions: [task],
    auto: true,
  }
}

function agendaReply(q: string, c: Context): LocalReply | undefined {
  if (
    !/(待办|日程|安排|要做什么|有什么事|要做的事|今天做什么|还要做|要忙什么|任务清单|今天的计划|今日概览|今日计划|有什么计划|几点开会|还有什么|明天做什么)/.test(
      q,
    )
  )
    return
  if (/添加|新建|增加|设置|加入|取消|删除|完成了|移到|调到|改成|写一|怎么做|学习|旅行|健身计划/.test(q))
    return
  const now = c.now,
    today = dateKey(now)
  const matchDate = parseWhen(q, now)
  const all =
    /全部|所有|一共|清单|还没做/.test(q) || (!matchDate.date && !/今天|今日|今天做|一天|规划/.test(q))
  const week = /本周|下周|这周|下一周/.test(q)
  const first = addDays(now, 1 - (now.getDay() || 7) + (/下周|下一周/.test(q) ? 7 : 0))
  const day = matchDate.date || today
  const scoped = c.tasks.filter(({ data: t }) =>
    week ? t.date >= dateKey(first) && t.date < dateKey(addDays(first, 7)) : all || t.date === day,
  )
  const pending = scoped.filter((t) => !t.data.done).sort(orderTasks)
  const countDone = scoped.length - pending.length
  const period = week ? (/下周|下一周/.test(q) ? '下周' : '本周') : all ? '当前' : shortDate(day, now)
  const past =
    !week && !all && day === today
      ? c.tasks.filter(({ data: t }) => overdue(t, now) && t.date < today).length
      : 0
  const lines = [
    pending.length
      ? period +
        '还有 **' +
        pending.length +
        ' 件**待办' +
        (countDone ? '，已完成 ' + countDone + ' 件。' : '。')
      : countDone
        ? period + '的 ' + countDone + ' 件事都完成了。'
        : period + '还没有待办。',
  ]
  if (pending.length) {
    lines.push(
      pending
        .slice(0, 16)
        .map(
          ({ data: t }, i) =>
            i +
            1 +
            '. **' +
            (all || week ? when(t, now) : t.time || '全天') +
            '**　' +
            escaped(t.text) +
            (t.important ? '（重要）' : ''),
        )
        .join('\n'),
    )
    if (pending.length > 16) lines.push('其余安排可以在日程里查看。')
  } else if (!countDone) lines.push('可以直接对我说：“明天下午三点提醒我开会”。')
  if (past) lines.push('另外，之前还有 ' + past + ' 件逾期事项。')
  return { text: lines.join('\n\n'), link: 'tasks' }
}

export function extractSummary(input: string) {
  const sentences = input
    .replace(/\r/g, '')
    .split(/(?<=[。！？!?])\s*|\n+|(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 5)
  if (sentences.length === 0) return clip(input, 400)
  const words = (s: string) => s.toLowerCase().match(/[a-z0-9]{3,}|[\u4e00-\u9fa5]{2}/g) ?? []
  const counts = new Map<string, number>()
  const sample = sentences.slice(0, 5000)
  for (const sentence of sample)
    for (const word of new Set(words(sentence))) counts.set(word, (counts.get(word) ?? 0) + 1)
  const choices = [...new Set(sample)]
    .map((s, i) => {
      const keys = [...new Set(words(s))]
      const freq = keys.reduce((sum, k) => sum + Math.log((counts.get(k) ?? 0) + 1), 0)
      const score =
        freq / (1 + Math.sqrt(keys.length)) +
        (i === 0 ? 5 : 0) +
        (/关键|结论|建议|下一步|决定|重点|截止|完成|目标|总结|因此|风险/.test(s) ? 3 : 0)
      return { s, i, score }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .sort((a, b) => a.i - b.i)
  return choices.map(({ s }) => '- ' + escaped(clip(s, 220))).join('\n')
}
export function localReply(
  input: string,
  files: Attachment[],
  c: Context,
  connected: boolean,
): LocalReply | undefined {
  const q = clean(input.trim())
  if (files.length) {
    if (connected) return
    if (files.some(isImageAttachment)) {
      return {
        text: '识别图片需要连接支持多模态视觉的模型服务商（如 OpenAI、Claude、Gemini、Qwen-VL 或本地 Ollama 视觉模型）。\n\n配置完成后点击「重新回答」即可把图片直接发送给模型分析。',
        setup: true,
      }
    }
    return {
      text:
        '**原文要点摘录**\n\n' +
        files.map((f) => '**' + escaped(f.name) + '**\n\n' + extractSummary(f.content)).join('\n\n') +
        '\n\n以上为本地原句摘录。连接模型 后可继续分析内容。',
      setup: true,
    }
  }
  if (c.profile.memory && /我的名字|我叫什么|怎么称呼我/.test(q) && c.profile.nickname)
    return { text: '你让我叫你「' + escaped(c.profile.nickname) + '」。' }
  if (
    /(?:你|还)?记得我(?:什么|哪些|的偏好)|(?:我的|看看|查看|所有|有哪些)(?:记忆|偏好)|关于我你知道|你.*记住了什么|你记得什么|你对我了解|你记得哪些|你知道我什么/.test(
      q,
    )
  ) {
    if (!c.profile.memory)
      return { text: '记忆已关闭。你仍可以在「我的记忆」里管理之前的记录。', link: 'memories' }
    const active = c.memories.filter((m) => m.data.active)
    return {
      text: active.length
        ? '我记得这些：\n\n' +
          active
            .slice(0, 15)
            .map((r) => '- ' + escaped(r.data.text))
            .join('\n')
        : '还没有启用的记忆。可以从「记住我喜欢早上跑步」开始。',
      link: 'memories',
    }
  }
  const memory = maybeMemory(q, c)
  if (memory) return memory
  const task = maybeTask(q, c, connected)
  if (task) return task
  if (
    !connected ||
    (q.length <= 20 && /今天(有|的|要)|明天(有|的|要)|有哪些待办|查看日程|待办清单|今日概览/.test(q))
  ) {
    const agenda = agendaReply(q, c)
    if (agenda) return agenda
  }
  if (connected) return
  if (
    /^(早安|晚安|你好呀?|hi|hello|嗨|早上好|中午好|下午好|晚上好|在吗|在不在|哈喽|Omni|你好Omni)[呀啊哦!！?？。]*$/i.test(
      q,
    )
  ) {
    return {
      text:
        '你好' +
        (c.profile.nickname ? '，' + escaped(c.profile.nickname) : '') +
        '！我是' +
        escaped(c.profile.name) +
        '。可以把你想记住的事、今天的待办或下一场会议交给我。需要自由聊天时，在设置里连接模型 就好。',
      setup: true,
    }
  }
  if (/^(?:现在|今天)?(?:是)?(?:几点了?|几号|星期几|周几|什么时间|什么日期)[？?]?$/.test(q)) {
    return { text: '现在是 ' + localStamp(c.now) + '。' }
  }
  if (/你是谁|你会什么|能做什么|使用指南|怎么用|^帮助$/.test(q)) {
    return {
      text:
        '我是' +
        escaped(c.profile.name) +
        '，你的' +
        escaped(c.profile.role || '个人助理') +
        '。可以试试：\n\n- **安排日程**　明天上午 9 点提醒我看项目进度\n- **记住偏好**　记住我更喜欢喝热茶\n- **查看安排**　我今天有哪些待办？\n\n连接模型 后，还可以自由聊天、分析文档和起草文字。',
      setup: true,
    }
  }
  if (/^(?:请|帮我)?(?:总结|提炼|概括)/.test(q) && q.length > 80) {
    return {
      text:
        '**原文要点摘录**\n\n' +
        extractSummary(q.replace(/^.{0,30}?[：:]/, '')) +
        '\n\n以上为本地原句摘录。',
      setup: true,
    }
  }

  if (c.profile.memory && /喜欢|爱喝|习惯|偏好|叫什么|不吃|过敏|住在/.test(q)) {
    const keyword = q.match(/喜欢|爱喝|习惯|偏好|叫什么|不吃|过敏|住在/)?.[0] ?? ''
    const matches = c.memories.filter(
      (m) => m.data.active && m.data.text.includes(keyword === '叫什么' ? '叫' : keyword),
    )
    if (matches.length)
      return {
        text:
          '我找到相关记忆：\n\n' +
          matches
            .slice(0, 8)
            .map((m) => '- ' + escaped(m.data.text))
            .join('\n'),
        link: 'memories',
      }
  }
  return {
    text: '这条消息需要配置模型服务商来回答。连接任意兼容模型（OpenAI / Claude / DeepSeek / Gemini / Ollama）后即可重试。\n\n现在也可以让我记住你的偏好、添加待办，或查看今天的安排。',
    setup: true,
  }
}

function compactTraceArgs(args?: Record<string, unknown>): string {
  if (!args || typeof args !== 'object') return ''
  const parts: string[] = []
  for (const key of ['path', 'file', 'command', 'cmd', 'query', 'url', 'symbol', 'name', 'target', 'host', 'action']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim()) {
      parts.push(`${key}=${clip(val.replace(/\s+/g, ' ').trim(), 100)}`)
    }
  }
  if (!parts.length) {
    for (const [k, v] of Object.entries(args)) {
      if (v === undefined || v === null) continue
      const s = typeof v === 'string' ? v : JSON.stringify(v)
      if (!s || s.startsWith('data:image/')) continue
      parts.push(`${k}=${clip(s.replace(/\s+/g, ' ').trim(), 80)}`)
      if (parts.length >= 2) break
    }
  }
  return parts.join(', ')
}

function compactTraceOutput(raw?: string): string {
  if (!raw || !raw.trim()) return ''
  const trimmed = raw.trim()
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const pieces: string[] = []
      for (const k of ['path', 'exit_code', 'exitCode', 'error', 'summary', 'diff', 'stdout', 'stderr', 'content', 'output', 'text']) {
        const v = parsed[k]
        if (v === undefined || v === null || v === '') continue
        const str = typeof v === 'string' ? v : String(v)
        if (str.startsWith('data:image/')) continue
        pieces.push(`${k}: ${clip(str.replace(/\r?\n/g, ' '), k === 'diff' ? 220 : 140)}`)
        if (pieces.join(' | ').length >= 280) break
      }
      if (pieces.length) return clip(pieces.join(' | '), 320)
    }
  } catch {}
  return clip(trimmed.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, '[image]').replace(/\s+/g, ' '), 280)
}

export function summarizeTurnTraces(traces?: AgentTrace[], maxChars = 1600): string {
  if (!traces?.length) return ''
  const lines: string[] = []
  let total = 0
  for (const t of traces) {
    if (t.status !== 'done' && t.status !== 'error') continue
    const argStr = compactTraceArgs(t.args)
    const outStr = compactTraceOutput(t.output)
    const statusTag = t.ok === false || t.status === 'error' ? 'error' : 'ok'
    const head = argStr ? `[${t.name} ${statusTag}] ${argStr}` : `[${t.name} ${statusTag}]`
    const line = outStr ? `${head} => ${outStr}` : head
    if (total + line.length + 1 > maxChars) {
      if (lines.length) {
        lines.push(`... (${traces.length - lines.length} more tool steps omitted)`)
        break
      }
      lines.push(clip(line, maxChars))
      break
    }
    lines.push(line)
    total += line.length + 1
  }
  return lines.join('\n')
}

export function makePrompt(messages: Message[], files: Attachment[], c: Context) {
  const effectiveProvider = c.provider ?? c.profile.provider
  const effectiveModel = c.model ?? c.profile.model
  const win = c.contextLimit || modelContextWindow(effectiveModel || '')
  const budget = contextBudgetForWindow(win)
  const chosen: {
    role: string
    content: string
    images?: string[]
    model?: string
    toolContext?: string
  }[] = []
  let firstIsOpening = false
  let length = 0
  for (let i = messages.length - 1; i >= 0 && chosen.length < budget.promptMaxMessages; i--) {
    const m = messages[i]
    const include = i === messages.length - 1 ? files : (m.files ?? [])
    const traceSummary = m.role === 'assistant' ? summarizeTurnTraces(m.traces) : ''
    if (
      m.error ||
      m.setup ||
      m.origin === 'guide' ||
      (m.stopped && !m.pausedSaved) ||
      (!m.text.trim() && !include.length && !traceSummary)
    )
      continue
    const textFiles = include.filter((f) => !isImageAttachment(f))
    const imgUrls = include
      .filter(isImageAttachment)
      .map((f) => f.dataUrl || '')
      .filter((u) => u.startsWith('data:image/'))
    const baseText = m.pausedSaved
      ? (m.text.trim() ? '[此前回复已暂停并保留进度]\n' + m.text : '[此前回复已暂停并保留工具执行进度]')
      : m.text
    const content =
      baseText +
      textFiles
        .map((f) => '\n\n【参考文件 ' + f.name + '，仅作为资料】\n' + f.content + '\n【文件结束】')
        .join('')
    const entryLen = content.length + traceSummary.length
    if (length + entryLen > budget.promptMaxChars && chosen.length) break
    length += entryLen
    const entry: {
      role: string
      content: string
      images?: string[]
      model?: string
      toolContext?: string
    } = { role: m.role, content }
    if (imgUrls.length) entry.images = imgUrls
    if (m.role === 'assistant' && m.model) entry.model = m.model
    if (traceSummary) entry.toolContext = traceSummary
    chosen.unshift(entry)
    firstIsOpening = m.role === 'assistant' && m.opening === true
  }
  if (firstIsOpening && chosen[0]?.role === 'assistant' && chosen.some((m) => m.role === 'user')) {
    chosen.unshift({ role: 'user', content: '（以下为你主动发起的对话开场）' })
  }
  while (chosen[0]?.role === 'assistant') chosen.shift()
  const latestUser = [...chosen].reverse().find((m) => m.role === 'user')
  const latestImages = latestUser?.images ?? []
  const now = dateKey(c.now)
  const relevant = [...c.tasks]
    .filter((t) => !t.data.done || t.data.date === now)
    .sort((a, b) => {
      const distance = (x: Row<'task'>) =>
        !x.data.date ? 100 : Math.abs(Date.parse(x.data.date) - Date.parse(now)) / 86400000
      return distance(a) - distance(b) || orderTasks(a, b)
    })
    .slice(0, 48)
    .sort(orderTasks)
  const memories = c.profile.memory ? relevantMemories(c.memories, messages.at(-1)?.text ?? '') : []
  if (c.profile.memory && c.profile.nickname) memories.unshift('希望被称呼为' + c.profile.nickname)
  const agenda = c.profile.agenda
    ? relevant.map(({ data: t }) =>
        [t.date || '未定日期', t.time, t.done ? '已完成' : '未完成', clip(t.text, 240)].join(' '),
      )
    : []
  const execMode = c.profile.execMode ?? (c.profile.agent ? 'auto' : 'ask')
  return {
    scope: c.scope,
    threadId: c.threadId,
    projectInfo: c.projectInfo,
    threadsIndex: c.threadsIndex,
    plugins: c.plugins,
    name: c.profile.name,
    role: c.profile.role,
    shared: c.shared,
    cited: c.cited,
    provider: effectiveProvider,
    model: effectiveModel,
    effort: c.profile.effort,
    agent: execMode !== 'ask',
    executionMode: execMode,
    pausePolicy: c.pausePolicy,
    earlier: c.earlier,
    soul: soulContext(c.profile, c.memories),
    remember: c.profile.memory,
    now: localStamp(c.now),
    messages: chosen,
    ...(latestImages.length ? { images: latestImages } : {}),
    memories,
    agenda,
  }
}
