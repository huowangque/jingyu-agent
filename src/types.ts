import { z } from 'zod'

export const models = [
  { id: 'deepseek-flash', name: 'DeepSeek Flash', desc: '快速响应，适合日常对话' },
  { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', desc: '复杂分析、代码与长文写作' },
] as const
export type Model = (typeof models)[number]['id']
export const memoryTypes = ['个人偏好', '关于我', '灵感', '灵魂', '其他'] as const
export const attachmentSchema = z.object({
  name: z.string().max(300),
  content: z.string().max(120000),
  clipped: z.boolean().optional(),
})
export const suggestionSchema = z.object({
  kind: z.enum(['task', 'memory']),
  text: z.string().min(1).max(1000),
  date: z.string().max(10).optional(),
  time: z.string().max(5).optional(),
  category: z.enum(memoryTypes).optional(),
  savedId: z.string().optional(),
  dismissed: z.boolean().optional(),
})
export const messageSchema = z.object({
  cited: z.string().max(180).optional(),
  notice: z
    .object({
      topic: z.enum(['morning', 'soon', 'follow', 'collision', 'result']),
      task: z.string().optional(),
      revision: z.string().optional(),
      date: z.string().optional(),
      time: z.string().optional(),
    })
    .optional(),
  intro: z.object({ at: z.number(), lines: z.array(z.string().max(250)).max(3) }).optional(),
  job: z
    .object({
      links: z
        .array(z.object({ title: z.string().max(180), url: z.string().url().max(3400) }))
        .max(3)
        .optional(),
      id: z.string().max(90),
      host: z.string().max(48),
      mode: z.string().max(40),
      status: z.enum(['queued', 'running', 'done', 'waiting', 'failed', 'stopped']),
      handoff: z.boolean().optional(),
      document: z.string().max(90).optional(),
    })
    .optional(),
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  at: z.number(),
  origin: z.enum(['local', 'model', 'guide']).optional(),
  model: z.string().optional(),
  files: z.array(attachmentSchema).optional(),
  suggestions: z.array(suggestionSchema).optional(),
  setup: z.boolean().optional(),
  error: z.string().optional(),
  stopped: z.boolean().optional(),
  link: z.enum(['tasks', 'memories', 'settings', 'connect']).optional(),
})
export const effortLevels = ['none', 'low', 'high', 'max'] as const
export type Effort = (typeof effortLevels)[number]
export const defaultSoul =
  '你是小鲸，可靠、直接、友善。先给结论，再说明必要的依据。能独立完成的工作就主动推进，有歧义时只问关键问题。不编造结果，尊重我的选择。'
export const defaultCommon = {
  name: '我的团队',
  soul: '先核实事实，表达清楚。主动推进能独立完成的工作，对外承诺和涉及费用的决定先让我确认。',
  enabled: true,
}
export const mainRole = '综合助理'
export const commonSchema = z.object({
  name: z.string().trim().min(1).max(30),
  soul: z.string().max(3000),
  enabled: z.boolean(),
})
export const groupSchema = z.object({
  name: z.string().trim().min(1).max(30),
  members: z.array(z.string()).min(2).max(8),
  guide: z.string().max(800),
  depth: z.number().int().min(1).max(3),
  archived: z.boolean().optional(),
})
export const roundSchema = z.object({
  topic: z.string(),
  started: z.number(),
  host: z.string(),
  status: z.enum(['running', 'stopped', 'done', 'failed']),
  mode: z.enum(['local', 'model']),
  people: z.array(z.object({ id: z.string(), name: z.string(), avatar: z.string(), role: z.string() })),
  posts: z.array(
    z.object({
      member: z.string(),
      phase: z.enum(['opinion', 'response', 'summary']),
      text: z.string(),
      at: z.number(),
    }),
  ),
  speaker: z.string(),
  phase: z.string(),
  limit: z.number(),
  cite: z.string().optional(),
  error: z.string().optional(),
})
export const profileSchema = z.object({
  name: z.string().trim().min(1).max(30).default('小鲸'),
  role: z.string().max(160).default(mainRole),
  avatar: z.string().max(48).default('whale'),
  archived: z.boolean().optional(),
  created: z.number().optional(),
  initiative: z.enum(['quiet', 'normal', 'high']).default('high'),
  nickname: z.string().max(32),
  model: z.enum(['deepseek-flash', 'deepseek-v4-pro']),
  effort: z.enum(effortLevels).default('high'),
  agent: z.boolean().default(true),
  autoMemory: z.boolean().default(true),
  autoSoul: z.boolean().default(true),
  soul: z.string().max(3000).default(defaultSoul),
  memory: z.boolean(),
  agenda: z.boolean(),
  voice: z.boolean(),
})
export const taskSchema = z.object({
  text: z.string().min(1).max(1000),
  date: z.string().max(10),
  time: z.string().max(5),
  done: z.boolean(),
  important: z.boolean(),
  note: z.string().max(4000).optional(),
  completedAt: z.number().optional(),
})
export const memorySchema = z.object({
  text: z.string().min(1).max(4000),
  category: z.enum(memoryTypes),
  active: z.boolean(),
  learned: z
    .object({ slot: z.string().max(120), source: z.string(), previous: z.string().max(4000).optional() })
    .optional(),
})
export const turnSchema = z
  .object({ messages: z.array(messageSchema).min(1).max(2) })
  .refine((t) =>
    t.messages[0].role === 'assistant'
      ? t.messages.length === 1 && t.messages[0].notice !== undefined
      : !t.messages.some((m) => m.notice) && (!t.messages[1] || t.messages[1].role === 'assistant'),
  )
const historySchema = z.object({ chatId: z.string(), messages: z.array(messageSchema) })
export const chatSchema = z.object({
  pages: z.array(z.string()).optional(),
  compact: z.object({ summary: z.string(), count: z.number(), at: z.number() }).optional(),
  title: z.string().min(1).max(120),
  messages: z.array(messageSchema),
  pinned: z.boolean().optional(),
})
export const documentSchema = z.object({
  name: z.string().min(1),
  generated: z.boolean().optional(),
  origin: z.string().optional(),
  text: z.string().min(1).max(240000),
  active: z.boolean(),
  clipped: z.boolean().optional(),
})
const favoriteSchema = z.object({
  text: z.string().min(1),
  source: z.string(),
  title: z.string(),
  messageId: z.string(),
})
export const schemas = {
  common: commonSchema,
  group: groupSchema,
  round: roundSchema,
  turn: turnSchema,
  history: historySchema,
  profile: profileSchema,
  chat: chatSchema,
  task: taskSchema,
  memory: memorySchema,
  document: documentSchema,
  favorite: favoriteSchema,
}
export type Shapes = { [K in keyof typeof schemas]: z.infer<(typeof schemas)[K]> }
export type Member = { id: string; profile: Profile; version: string }
export type Group = Shapes['group']
export type Round = Shapes['round']
export type Citation = {
  target?: string
  label: string
  excerpt: string
  scope: string
  kind: 'conversation' | 'memory' | 'soul' | 'document' | 'task' | 'group'
}
export type Chat = Shapes['chat']
export type Task = Shapes['task']
export type Memory = Shapes['memory']
export type Profile = Shapes['profile']
export type Attachment = z.infer<typeof attachmentSchema>
export type Suggestion = z.infer<typeof suggestionSchema>
export type Message = z.infer<typeof messageSchema>
export type Kind = keyof Shapes
export type Edit<K extends Kind = Kind> = {
  scope?: string
  id: string
  kind: K
  data: Shapes[K] | null
  expected?: string
}
export type Row<K extends Kind = Kind> = {
  scope?: string
  id: string
  kind: K
  data: Shapes[K]
  at: number
  version: string
}
export type Stored = Omit<Row, 'data'> & { data: Shapes[Kind] | null }
export type Route =
  'group' | 'space' | 'apps' | 'browser' | 'agent' | 'job' | 'chat' | 'tasks' | 'favorites'
export type SettingsTab =
  'company' | 'connections' | 'usage' | 'library' | 'model' | 'soul' | 'personal' | 'sync' | 'data'
export type Modal =
  | {
      type: 'company'
      sub?: 'assistant' | 'group' | 'list' | 'shared' | 'common' | 'archive'
      edit?: string
      pick?: string
      invite?: string
    }
  | { type: 'cite'; scope?: string; kind?: Citation['kind']; target?: string }
  | { type: 'adopt'; id?: string; text: string; scope: string; category?: Memory['category'] }
  | { type: 'settings'; tab: SettingsTab; service?: string }
  | {
      type: 'task'
      scope?: string
      assign?: boolean
      value: Task
      id?: string
      proposed?: (value: Task) => void
    }
  | {
      type: 'memory'
      back?: SettingsTab
      value: Memory
      id?: string
      proposed?: (value: Memory) => void
    }
  | { type: 'search' | 'writing' | 'file' | 'reminders' | 'library' }
  | { type: 'guide' }
  | { type: 'confirm'; title: string; body: string; ok: string; run: () => void; danger?: boolean }
  | { type: 'text'; back?: SettingsTab; title: string; body: string }
  | null

export interface Status {
  deviceId?: string
  pairedId?: string
  downloads?: boolean
  mode: 'preview' | 'desktop' | 'server'
  version: string
  managed: boolean
  key: 'none' | 'device' | 'remote' | 'server'
  hotkey: boolean
  sync: { address?: string; last?: number; error?: string; busy: boolean }
}
export type Toast = (message: string, undo?: () => void, label?: string) => void

export const defaults: Profile = {
  name: '小鲸',
  avatar: 'whale',
  role: mainRole,
  initiative: 'high',
  nickname: '',
  model: 'deepseek-flash',
  agent: true,
  effort: 'high',
  autoMemory: true,
  autoSoul: true,
  soul: defaultSoul,
  memory: true,
  agenda: true,
  voice: false,
}
export const blankTask: Task = { text: '', date: '', time: '', done: false, important: false }
export const blankMemory: Memory = { text: '', category: '个人偏好', active: true }
export const guideText =
  '点侧栏的「我的团队」或顶部的助理名字添加成员、设定分工和创建讨论群。每位助理只有一条私聊，消息可随时搜索。助理工作时，名字下方会显示当前步骤。点任务状态可以查看进展或补充信息。\n\n**给团队共享资料**\n\n- 打开「工作空间」，选「团队共享」添加文档或待办。也可以从个人空间点击「共享文档副本」。\n- 在私聊里说“看看小鲸的工作空间”，选择材料并预览。只会引用本次指定的片段。\n- 说“大家都记住，我喜欢无糖饮料”，或打开「共享记忆与灵魂」管理共同的偏好。群发言可以另存为记忆、待办或共享纪要。\n\n**试试把会议记录变成行动清单**\n\n点击输入框加号里的「整理资料」，选「示例材料」，再开始执行。我会整理原文要点、归档报告，并给标明的待办找空闲时段。\n\n**也可以直接对我说**\n\n- 我喜欢喝热茶，以后请先给结论。\n- 明天下午三点提醒我准备周会。\n- 每个工作日早上八点生成今日简报。\n- 点击小鲸图标打开网页，点「交给小鲸」让我继续操作。执行中可以随时点「接管」。\n\n在「设置」中可以管理记忆与资料、查看用量和调整交流方式。连接 DeepSeek 后，可以执行更复杂的分析、调研和起草任务。'
export function uid(prefix: string) {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12))
  return prefix + '_' + Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('')
}
export function newRecord<K extends Kind>(kind: K, data: Shapes[K], id = uid(kind)): Edit<K> {
  return { kind, id, data }
}
export function remove(row: Row): Edit {
  return { scope: row.scope, id: row.id, kind: row.kind, data: null, expected: row.version }
}
export function rows<K extends Kind>(all: Stored[], kind: K): Row<K>[] {
  return all
    .filter((row) => row.kind === kind && row.data !== null)
    .sort((a, b) => b.at - a.at) as Row<K>[]
}
export const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? 'DeepSeek'
export const clip = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1) + '…')
