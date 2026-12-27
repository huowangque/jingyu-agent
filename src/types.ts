import { z } from 'zod'

export const models = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', desc: 'OpenAI 前沿推理与 Agent 旗舰' },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', desc: 'OpenAI 主力高效全能模型' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', desc: 'Claude 长程 Agent 编码旗舰' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', desc: 'Claude 速度与智能平衡主力' },
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', desc: 'Gemini 软件工程与科学工作流' },
  { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', desc: 'Gemini 长上下文高速主力' },
  { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', desc: 'DeepSeek V4 深度推理旗舰' },
  { id: 'deepseek-flash', name: 'DeepSeek Flash', desc: 'DeepSeek V4 快速响应模型' },
] as const
export type Model = string
export const agentTraceSchema = z.object({
  id: z.string(),
  name: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
  risk: z.enum(['auto', 'medium', 'high']).optional(),
  source: z.string().optional(),
  status: z.enum(['running', 'waiting', 'done', 'error', 'denied']),
  ok: z.boolean().optional(),
  output: z.string().optional(),
  durationMs: z.number().optional(),
  step: z.number().int().min(1).optional(),
})
export type AgentTrace = z.infer<typeof agentTraceSchema>
export const thinkingStepSchema = z.object({
  step: z.number().int().min(1),
  text: z.string(),
})
export type ThinkingStep = z.infer<typeof thinkingStepSchema>
export type ApprovalRequest = {
  id: string
  sessionId: string
  tool: string
  risk: 'medium' | 'high'
  title: string
  summary: string
  args: Record<string, unknown>
  diff?: string
  allowSession: boolean
}
export type PauseDecision = 'continue' | 'abort_save' | 'restart' | 'abandon'
export type PauseRequest = {
  id: string
  sessionId: string
  kind: 'user' | 'decision_point' | 'milestone' | 'step'
  step: number
  title: string
  summary: string
  reason: string
  completedTools: number
  partialChars: number
  plannedTools?: string[]
}
export const memoryTypes = ['个人偏好', '关于我', '灵感', '灵魂', '其他'] as const
export const attachmentSchema = z.object({
  name: z.string().max(300),
  content: z.string().max(120000),
  clipped: z.boolean().optional(),
  kind: z.enum(['text', 'image']).optional(),
  mimeType: z.string().max(100).optional(),
  dataUrl: z.string().max(600000).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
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
  opening: z.boolean().optional(),
  provider: z.string().max(64).optional(),
  model: z.string().optional(),
  thinking: z.string().optional(),
  thinkingSteps: z.array(thinkingStepSchema).optional(),
  traces: z.array(agentTraceSchema).optional(),
  files: z.array(attachmentSchema).optional(),
  suggestions: z.array(suggestionSchema).optional(),
  setup: z.boolean().optional(),
  error: z.string().optional(),
  stopped: z.boolean().optional(),
  pausedSaved: z.boolean().optional(),
  pauseReason: z.string().optional(),
  link: z.enum(['tasks', 'memories', 'settings', 'connect']).optional(),
})
export const effortLevels = ['none', 'low', 'high', 'max'] as const
export type Effort = (typeof effortLevels)[number]
export const execModes = ['auto', 'plan', 'yolo', 'ask'] as const
export type ExecMode = (typeof execModes)[number]
export const defaultSoul =
  '你是Omni，可靠、直接、友善。先给结论，再说明必要的依据。能独立完成的工作就主动推进，有歧义时只问关键问题。不编造结果，尊重我的选择。'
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
export const projectSchema = z.object({
  name: z.string().trim().min(1).max(40),
  description: z.string().max(500).default(''),
  archived: z.boolean().optional(),
  created: z.number().optional(),
})
export const threadSchema = z.object({
  title: z.string().trim().min(1).max(80),
  summary: z.string().max(400).default(''),
  status: z.enum(['active', 'archived']).default('active'),
  origin: z.enum(['user', 'assistant']).default('user'),
  createdBy: z.string().max(64).optional(),
  reason: z.string().max(300).optional(),
  groupId: z.string().max(64).optional(),
  roundId: z.string().max(64).optional(),
  taskId: z.string().max(64).optional(),
  provider: z.string().max(64).optional(),
  model: z.string().max(120).optional(),
  created: z.number(),
  updated: z.number(),
})
export const groupWorkflows = ['discuss', 'plan_tasks', 'auto_execute'] as const
export type GroupWorkflow = (typeof groupWorkflows)[number]
export const groupSchema = z.object({
  name: z.string().trim().min(1).max(30),
  members: z.array(z.string()).min(2).max(8),
  guide: z.string().max(800),
  depth: z.number().int().min(0).max(99),
  archived: z.boolean().optional(),
  kind: z.enum(['project', 'collective']).optional(),
  projectId: z.string().max(64).optional(),
  workflow: z.enum(groupWorkflows).optional(),
})
export const roundTaskSchema = z.object({
  id: z.string(),
  member: z.string(),
  title: z.string(),
  goal: z.string(),
  status: z.enum(['planned', 'queued', 'running', 'waiting', 'done', 'failed', 'stopped']),
  progress: z.string().optional(),
  result: z.string().optional(),
  error: z.string().optional(),
  tracesCount: z.number().optional(),
  threadId: z.string().optional(),
  turnId: z.string().optional(),
  questionId: z.string().optional(),
  started: z.number().optional(),
  finished: z.number().optional(),
  pendingApproval: z
    .object({
      id: z.string(),
      tool: z.string(),
      risk: z.string(),
      title: z.string(),
      summary: z.string().optional(),
      allowSession: z.boolean().optional(),
    })
    .optional(),
})
export type RoundTask = z.infer<typeof roundTaskSchema>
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
      phase: z.enum(['opinion', 'response', 'summary', 'report']),
      taskId: z.string().optional(),
      text: z.string(),
      at: z.number(),
    }),
  ),
  speaker: z.string(),
  phase: z.string(),
  limit: z.number(),
  cite: z.string().optional(),
  error: z.string().optional(),
  workflow: z.enum(groupWorkflows).optional(),
  taskStage: z.enum(['idle', 'planning', 'planned', 'executing', 'reporting', 'done']).optional(),
  tasks: z.array(roundTaskSchema).optional(),
})
export const profileSchema = z.object({
  name: z.string().trim().min(1).max(30).default('Omni'),
  role: z.string().max(160).default(mainRole),
  avatar: z.string().max(48).default('whale'),
  projectId: z.string().max(64).optional(),
  archived: z.boolean().optional(),
  created: z.number().optional(),
  initiative: z.enum(['quiet', 'normal', 'high']).default('high'),
  nickname: z.string().max(32),
  model: z.string().max(120).default(''),
  provider: z.string().max(64).optional(),
  effort: z.enum(effortLevels).default('high'),
  agent: z.boolean().default(true),
  execMode: z.enum(execModes).default('auto'),
  autoMemory: z.boolean().default(true),
  autoSoul: z.boolean().default(true),
  soul: z.string().max(3000).default(defaultSoul),
  memory: z.boolean(),
  agenda: z.boolean(),
  voice: z.boolean(),
  plugins: z.record(z.string(), z.boolean()).optional(),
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
  .object({
    threadId: z.string().max(64).optional(),
    messages: z.array(messageSchema).min(1).max(2),
  })
  .refine((t) =>
    t.messages[0].role === 'assistant'
      ? t.messages.length === 1 && (t.messages[0].notice !== undefined || t.messages[0].opening === true)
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
  projectId: z.string().max(64).optional(),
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
  project: projectSchema,
  thread: threadSchema,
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
export type Project = Shapes['project']
export type ThreadRecord = Shapes['thread']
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
  'company' | 'agent' | 'skills' | 'connections' | 'usage' | 'library' | 'model' | 'soul' | 'personal' | 'ssh' | 'voice' | 'data'
export type Modal =
  | {
      type: 'company'
      sub?: 'assistant' | 'group' | 'project' | 'list' | 'shared' | 'common' | 'archive'
      edit?: string
      projectId?: string
      groupKind?: 'project' | 'collective'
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
      scope?: string
      back?: SettingsTab
      value: Memory
      id?: string
      proposed?: (value: Memory) => void
    }
  | { type: 'search' | 'writing' | 'file' | 'reminders' | 'library' }
  | { type: 'guide' }
  | { type: 'confirm'; title: string; body: string; ok: string; run: () => void; onCancel?: () => void; danger?: boolean }
  | { type: 'text'; back?: SettingsTab; title: string; body: string }
  | { type: 'image'; title: string; src: string; width?: number; height?: number }
  | null

export type ProviderContextMeta = {
  kind: string
  contextWindow?: number
  modelContextWindows?: Record<string, number>
}

export interface Status {
  deviceId?: string
  pairedId?: string
  downloads?: boolean
  mode: 'preview' | 'desktop' | 'server'
  version: string
  managed: boolean
  key: 'none' | 'device' | 'remote' | 'server'
  hotkey: boolean
  activeProvider?: string
  activeModel?: string
  activeContextLimit?: number
  activeContextSource?: 'override' | 'api' | 'catalog'
  providerContexts?: Record<string, ProviderContextMeta>
  previewToken?: string
  activeTaskThreads?: {
    threadId: string
    scope: string
    groupId: string
    roundId: string
    taskId: string
    taskTitle: string
    groupName: string
    status: string
  }[]
  sync: { address?: string; last?: number; error?: string; busy: boolean }
}
export type Toast = (message: string, undo?: () => void, label?: string) => void

export const defaults: Profile = {
  name: 'Omni',
  avatar: 'whale',
  role: mainRole,
  initiative: 'high',
  nickname: '',
  model: '',
  agent: true,
  execMode: 'auto',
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
  '点侧栏的「我的团队」或顶部的助理名字添加成员、设定分工和创建讨论群。每位助理只有一条私聊，消息可随时搜索。助理工作时，名字下方会显示当前步骤。点任务状态可以查看进展或补充信息。\n\n**给团队共享资料**\n\n- 打开「工作空间」，选「团队共享」添加文档或待办。也可以从个人空间点击「共享文档副本」。\n- 在私聊里说“看看Omni的工作空间”，选择材料并预览。只会引用本次指定的片段。\n- 说“大家都记住，我喜欢无糖饮料”，或打开「共享记忆与灵魂」管理共同的偏好。群发言可以另存为记忆、待办或共享纪要。\n\n**试试把会议记录变成行动清单**\n\n点击输入框加号里的「整理资料」，选「示例材料」，再开始执行。我会整理原文要点、归档报告，并给标明的待办找空闲时段。\n\n**也可以直接对我说**\n\n- 我喜欢喝热茶，以后请先给结论。\n- 明天下午三点提醒我准备周会。\n- 每个工作日早上八点生成今日简报。\n- 点击Omni图标打开网页，点「交给Omni」让我继续操作。执行中可以随时点「接管」。\n\n在「设置」中可以管理记忆与资料、查看用量和调整交流方式。连接模型 后，可以执行更复杂的分析、调研和起草任务。'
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
export const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? (id || '模型')
export const clip = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1) + '…')
