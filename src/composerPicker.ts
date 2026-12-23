// Interactive @ and / composer picker helpers for plugins, skills, MCP servers, and commands.

export type PickerCategory = 'plugin' | 'skill' | 'mcp' | 'builtin' | 'command'

export type PickerCommandAction =
  | 'open_voice'
  | 'new_thread'
  | 'open_plugin_settings'
  | 'set_exec_plan'
  | 'set_exec_auto'
  | 'set_exec_yolo'
  | 'set_exec_ask'

export type PickerItem = {
  id: string
  category: PickerCategory
  categoryLabel: string
  label: string
  desc: string
  insertText?: string
  commandAction?: PickerCommandAction
  keywords: string[]
  badge?: string
  disabled?: boolean
}

export type TriggerMatch = {
  trigger: '@' | '/'
  start: number
  end: number
  query: string
}

export type PickerSources = {
  plugins?: { id: string; name: string; description?: string; enabled?: boolean }[]
  skills?: { id: string; name: string; description?: string; enabled?: boolean }[]
  connections?: { id: string; name: string; active?: boolean; chat?: boolean; count?: number }[]
  sshHosts?: { id: string; name: string; host?: string; enabled?: boolean }[]
}

const VALID_PREFIX_RE = /[\s,，。：:(（[【]/

export function findComposerTrigger(text: string, cursor: number): TriggerMatch | null {
  const safeCursor = Math.max(0, Math.min(text.length, cursor))
  const before = text.slice(0, safeCursor)
  for (let i = before.length - 1; i >= 0; i--) {
    const ch = before[i]
    if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r') return null
    if (ch === '@' || ch === '/') {
      if (i > 0 && !VALID_PREFIX_RE.test(before[i - 1])) return null
      const query = before.slice(i + 1)
      if (query.length > 48) return null
      return { trigger: ch, start: i, end: safeCursor, query }
    }
  }
  return null
}

export function buildPickerItems(sources: PickerSources): PickerItem[] {
  const items: PickerItem[] = []

  // Built-in plugins.
  const pluginList = sources.plugins?.length
    ? sources.plugins
    : [
        {
          id: 'desktop-voice',
          name: '电脑操作与实时语音',
          description: '屏幕观测、UIA 控件识别、键鼠操控与实时语音互动',
          enabled: true,
        },
        {
          id: 'codegraph',
          name: '代码图谱 (CodeGraph)',
          description: 'AST 代码知识图谱、调用链追踪与变更影响分析',
          enabled: true,
        },
        {
          id: 'humanizer',
          name: '说人话 (Humanizer)',
          description: '中英文去 AI 味审计与自然表达准则',
          enabled: true,
        },
      ]
  const pluginKeywords: Record<string, string[]> = {
    'desktop-voice': ['语音', '电脑', 'desktop', 'voice'],
    codegraph: ['codegraph', '代码图谱', '工程', '调用链', '影响范围', 'ast'],
    humanizer: ['humanizer', '说人话', '去ai味', '润色', '人话'],
  }
  for (const p of pluginList) {
    items.push({
      id: `plugin:${p.id}`,
      category: 'plugin',
      categoryLabel: '插件',
      label: p.name,
      desc: p.description || '内置插件',
      insertText: `@plugin:${p.id}`,
      keywords: ['plugin', '插件', p.id, p.name, ...(pluginKeywords[p.id] || [])],
      badge: p.enabled === false ? '未启用' : '内置',
      disabled: p.enabled === false,
    })
  }

  // Enabled custom skills.
  for (const sk of sources.skills || []) {
    if (sk.enabled === false) continue
    items.push({
      id: `skill:${sk.id}`,
      category: 'skill',
      categoryLabel: '技能',
      label: sk.name || sk.id,
      desc: sk.description || `SKILL.md · ${sk.id}`,
      insertText: `@skill:${sk.id}`,
      keywords: ['skill', '技能', sk.id, sk.name, sk.description || ''],
      badge: sk.id,
    })
  }

  // Active MCP connections.
  for (const conn of sources.connections || []) {
    if (!conn.active) continue
    items.push({
      id: `mcp:${conn.id}`,
      category: 'mcp',
      categoryLabel: 'MCP',
      label: conn.name || conn.id,
      desc: `已连接 MCP 服务${conn.count ? ` · ${conn.count} 工具` : ''}`,
      insertText: `@mcp:${conn.id}`,
      keywords: ['mcp', '服务', '工具', conn.id, conn.name],
      badge: conn.chat === false ? '仅任务' : undefined,
    })
  }

  // Enabled SSH hosts.
  for (const h of sources.sshHosts || []) {
    if (h.enabled === false) continue
    items.push({
      id: `ssh:${h.id}`,
      category: 'builtin',
      categoryLabel: 'SSH',
      label: h.name || h.id,
      desc: h.host ? `远程主机 ${h.host}` : 'SSH 远程服务器',
      insertText: `@ssh:${h.name || h.id}`,
      keywords: ['ssh', '服务器', '远端', h.id, h.name, h.host || ''],
    })
  }

  // Built-in core tools.
  items.push(
    {
      id: 'builtin:rag',
      category: 'builtin',
      categoryLabel: '内置',
      label: '本地知识库 (RAG)',
      desc: '检索本地已索引文档切片',
      insertText: '@rag',
      keywords: ['rag', '知识库', '文档', '检索', 'builtin'],
    },
    {
      id: 'builtin:browser',
      category: 'builtin',
      categoryLabel: '内置',
      label: '内置浏览器',
      desc: '打开网页并提取正文内容',
      insertText: '@browser',
      keywords: ['browser', '浏览器', '网页', '上网', 'builtin'],
    },
  )

  // Instant slash commands.
  items.push(
    {
      id: 'cmd:voice',
      category: 'command',
      categoryLabel: '指令',
      label: '/voice 唤起实时语音与电脑操控栏',
      desc: '立即打开底部悬浮语音操控栏并开始聆听',
      commandAction: 'open_voice',
      keywords: ['voice', '语音', '电脑', '操控', 'command', '指令'],
    },
    {
      id: 'cmd:new',
      category: 'command',
      categoryLabel: '指令',
      label: '/new 开启新隔离对话',
      desc: '在当前助理名下新建一条独立上下文对话',
      commandAction: 'new_thread',
      keywords: ['new', '新建', '新对话', '隔离', 'command', '指令'],
    },
    {
      id: 'cmd:plugins',
      category: 'command',
      categoryLabel: '指令',
      label: '/plugins 插件与语音设置',
      desc: '管理内置插件挂载、语音模式与桌面确认策略',
      commandAction: 'open_plugin_settings',
      keywords: ['plugins', 'plugin', '插件', '设置', 'voice', '语音'],
    },
    {
      id: 'cmd:plan',
      category: 'command',
      categoryLabel: '指令',
      label: '/plan 切换为「先规划」只读模式',
      desc: '仅允许只读检索与代码图谱，禁止写入或执行命令',
      commandAction: 'set_exec_plan',
      keywords: ['plan', '规划', '只读', 'mode', '模式'],
    },
    {
      id: 'cmd:auto',
      category: 'command',
      categoryLabel: '指令',
      label: '/auto 切换为「自主执行」模式',
      desc: '默认 ReAct 模式，中/高风险工具调用需确认',
      commandAction: 'set_exec_auto',
      keywords: ['auto', '自主', '默认', 'mode', '模式'],
    },
    {
      id: 'cmd:yolo',
      category: 'command',
      categoryLabel: '指令',
      label: '/yolo 切换为「全自动免审批」模式',
      desc: '自动放行中/高风险工具调用，请谨慎开启',
      commandAction: 'set_exec_yolo',
      keywords: ['yolo', '全自动', '免审批', 'mode', '模式'],
    },
    {
      id: 'cmd:ask',
      category: 'command',
      categoryLabel: '指令',
      label: '/ask 切换为「仅问答」模式',
      desc: '关闭全部工具调用，直接基于上下文回答',
      commandAction: 'set_exec_ask',
      keywords: ['ask', '问答', '纯对话', 'mode', '模式'],
    },
    {
      id: 'cmd:codegraph',
      category: 'command',
      categoryLabel: '指令',
      label: '/codegraph 调用代码图谱分析',
      desc: '插入 @plugin:codegraph 优先使用 AST 调用链与影响分析',
      insertText: '@plugin:codegraph',
      keywords: ['codegraph', '代码图谱', '工程', 'ast', '调用链'],
    },
    {
      id: 'cmd:humanize',
      category: 'command',
      categoryLabel: '指令',
      label: '/humanize 去 AI 味 / 说人话润色',
      desc: '插入 @plugin:humanizer 调用审计并输出自然表达',
      insertText: '@plugin:humanizer',
      keywords: ['humanize', 'humanizer', '说人话', '润色', '去ai味'],
    },
  )

  return items
}

const AT_ORDER: Record<PickerCategory, number> = {
  plugin: 0,
  skill: 1,
  mcp: 2,
  builtin: 3,
  command: 4,
}

const SLASH_ORDER: Record<PickerCategory, number> = {
  command: 0,
  skill: 1,
  plugin: 2,
  mcp: 3,
  builtin: 4,
}

export function filterPickerItems(
  items: PickerItem[],
  trigger: '@' | '/',
  query: string,
): PickerItem[] {
  const q = query.trim().toLowerCase()
  const order = trigger === '/' ? SLASH_ORDER : AT_ORDER
  const filtered = items.filter((item) => {
    if (trigger === '@' && item.category === 'command') return false
    if (!q) return true
    const hay = [item.id, item.label, item.desc, item.categoryLabel, ...item.keywords]
      .join(' ')
      .toLowerCase()
    return hay.includes(q)
  })
  return filtered.sort((a, b) => order[a.category] - order[b.category])
}

export function applyPickerInsertion(
  text: string,
  trigger: TriggerMatch,
  insertText: string,
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, trigger.start)
  const after = text.slice(trigger.end)
  if (!insertText) {
    const trimmedAfter = after.startsWith(' ') && before.endsWith(' ') ? after.slice(1) : after
    return { nextText: before + trimmedAfter, nextCursor: before.length }
  }
  const normalized =
    trigger.trigger === '/' && insertText.startsWith('@') ? '/' + insertText.slice(1) : insertText
  const needsSpace = !after || !/^\s/.test(after)
  const insertion = normalized + (needsSpace ? ' ' : '')
  return {
    nextText: before + insertion + after,
    nextCursor: before.length + insertion.length,
  }
}
