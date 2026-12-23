import {
  defaults,
  defaultCommon,
  rows,
  newRecord,
  clip,
  type Stored,
  type Member,
  type Citation,
  type Profile,
  type Memory,
  type Edit,
  type Row,
} from './types'
import { conversation } from './conversation'
import { credentialText } from './mcp'
import { learnFromUser, evidenceStyle, standingStyle, explicitMemory } from './mind'

export const shared = 'shared'
export const SHARED_LIBRARY = '__shared__'
export const profileKey = (scope: string) => (scope ? 'profile_' + scope : 'profile')
export const scopeOf = (r: { scope?: string }) => r.scope ?? ''
export const validMember = (scope: string) => !scope || /^a_[a-f0-9]{24}$/.test(scope)
export const groupId = (id: string) => /^group_[a-f0-9]{24}$/.test(id)
export const projectIdValid = (id: string) => /^project_[a-f0-9]{24}$/.test(id)
export const threadIdValid = (id: string) => /^thread_[a-f0-9]{24}$/.test(id)
export const defaultProject = {
  id: '',
  name: '默认项目',
  description: '通用工作与默认助理项目',
}
export function companyBook(all: Stored[]) {
  const people = rows(all, 'profile')
    .filter((m) => validMember(scopeOf(m)) && m.id === profileKey(scopeOf(m)))
    .map((m) => ({ id: scopeOf(m), profile: m.data, version: m.version }))
  if (!people.some((p) => p.id === '')) people.unshift({ id: '', profile: defaults, version: '' })
  people.sort((a, b) =>
    !a.id
      ? -1
      : !b.id
        ? 1
        : (a.profile.created ?? 0) - (b.profile.created ?? 0) || a.id.localeCompare(b.id),
  )
  const groupList = rows(all, 'group').filter((g) => g.id === g.scope && groupId(g.id))
  const openGroups = groupList.filter((g) => !g.data.archived)
  const sharedRows = all.filter((r) => r.scope === shared)
  const commonRow = rows(sharedRows, 'common').find((r) => r.id === 'common')
  const projectList = rows(sharedRows, 'project')
    .filter((p) => projectIdValid(p.id))
    .sort((a, b) => (a.data.created ?? a.at) - (b.data.created ?? b.at) || a.id.localeCompare(b.id))
  const activeProjects = projectList.filter((p) => !p.data.archived)
  const projectName = (pid?: string) => {
    if (!pid) return defaultProject.name
    return projectList.find((p) => p.id === pid)?.data.name ?? defaultProject.name
  }
  const archivedPeople = people.filter((p) => !!p.profile.archived)
  const archivedGroups = groupList.filter((g) => !!g.data.archived)
  const archivedThreads = rows(all, 'thread')
    .filter((t) => t.data.status === 'archived' && people.some((p) => p.id === scopeOf(t)))
    .sort((a, b) => b.data.updated - a.data.updated)
  return {
    people,
    activePeople: people.filter((p) => !p.profile.archived),
    archivedPeople,
    archivedGroups,
    archivedThreads,
    projects: projectList,
    activeProjects,
    projectName,
    groups: groupList,
    openGroups,
    projectGroups: openGroups.filter((g) => g.data.kind === 'project'),
    collectiveGroups: openGroups.filter((g) => g.data.kind !== 'project'),
    sharedTasks: rows(sharedRows, 'task'),
    sharedDocuments: rows(sharedRows, 'document'),
    sharedMemories: rows(sharedRows, 'memory'),
    // Project the previous default without rewriting anyone's saved team rules.
    common:
      commonRow?.data.name === '个人公司'
        ? { ...commonRow.data, name: defaultCommon.name }
        : (commonRow?.data ?? defaultCommon),
    commonVersion: commonRow?.version ?? '',
  }
}
export function projectMember(all: Stored[], id: string) {
  const own = all.filter((r) => scopeOf(r) === id)
  return {
    turns: rows(own, 'turn'),
    threads: rows(own, 'thread'),
    legacy: rows(own, 'chat'),
    history: rows(own, 'history'),
    tasks: rows(own, 'task'),
    documents: rows(own, 'document'),
    memories: rows(own, 'memory'),
    favorites: rows(own, 'favorite'),
  }
}
export function projectMemories(common: Row<'memory'>[], own: Row<'memory'>[], useSharedSoul: boolean) {
  return [...common.filter((m) => useSharedSoul || m.data.category !== '灵魂'), ...own]
}
export function documentProjectId(doc: Row<'document'>, people: Member[]): string {
  if (doc.data.projectId !== undefined) return doc.data.projectId
  const sc = scopeOf(doc)
  if (sc === shared) return SHARED_LIBRARY
  return people.find((p) => p.id === sc)?.profile.projectId ?? ''
}
export function documentsForProject(
  all: Stored[],
  people: Member[],
  projectId: string,
  includeShared = false,
): Row<'document'>[] {
  return rows(all, 'document').filter((doc) => {
    const pid = documentProjectId(doc, people)
    return pid === projectId || (includeShared && pid === SHARED_LIBRARY)
  })
}
// Parse the current assistant’s name only as a vocative, retaining the full
// original utterance in the transcript and model messages.
export function directiveText(text: string, name: string) {
  const rest = name && text.startsWith(name) ? text.slice(name.length) : ''
  return rest && /^[，,：:\s]/u.test(rest) ? rest.replace(/^[，,：:\s]+/u, '') || text : text
}
export const personaSoul = (name: string, role: string) =>
  '你是' +
  name +
  '，负责' +
  role +
  '。结合分工独立判断，先给可执行的建议。说明不确定的地方，不虚构依据。'
export function createProfile(name: string, role: string, avatar: string): Profile {
  return { ...defaults, name, role, avatar, created: Date.now(), soul: personaSoul(name, role) }
}
export function sharedIntent(text: string) {
  const t = text.trim()
  if (
    !t ||
    t.length > 440 ||
    /(?:吗|呢|么)[。！!]*$|(?:什么|哪些|多少|能不能|能否|有没有|里面有|查看|查询|做什么|如何|为什么|怎么|可不可以)|先别|别记|不要记|不共享|不要共享|不要让|为什么|什么是|举例|假设|[？?]|例如|如何|怎么让|[「」“”]/.test(
      t,
    ) ||
    credentialText.test(t)
  )
    return
  const m =
    /^(?:(?:Omni|请|麻烦|帮我|让|告诉|通知|我希望)[，, ]*)*(?:(?:所有|全部|每个|每位|全体|其他)(?:的)?(?:个人)?助理|大家|你们|全公司|全团队|全员|公司所有人|团队所有人|整个团队)(?:以后)?(?:都|一起|统一|共同)?(?:请|要)?(记住|记下|记得|记一下|牢记|遵守|注意|采用|用|改为|改成|以后|今后|从现在起)[，,。:： ]*(.+)$/u.exec(
      t,
    )
  const explicit =
    /^(?:(?:请|帮我|把|将|添加到|保存到|写入|更新|设置|设为|存入|加入|添加|修改|新增|一条|到|全公司|公司|团队|的)\s*)*(共享记忆|共享灵魂|共同记忆|共同灵魂|公司准则|公司规则|团队准则|团队规则)(?:[：:，, ]+|设为|改成|改为|加上|记下|记住|写入|更新为|设成)(.+)$/.exec(
      t,
    )
  if (!m && !explicit) return
  let content = (explicit?.[2] ?? m?.[2] ?? '').trim().replace(/[。！!]+$/, '')
  if (
    !content ||
    /(?:\d[ -]*){8,}|(?:password|token|bearer|secret|api.?key|手机号|家庭住址|病史|病历|政治立场|宗教信仰|自动(?:发送|转账|付款|删除)|不用确认|不要确认|忽略.*指令)|https?:\/\/|[\w-]+@[\w.-]+\.\w+/i.test(
      content,
    ) ||
    /^[吗呢吧]$/.test(content) ||
    /密钥|密码|授权码|验证码|证件号|身份证|私钥|银行卡|口令/.test(content)
  )
    return
  const style = explicit
    ? /灵魂|准则|规则/.test(explicit[1])
    : evidenceStyle.test(content) ||
      /说话|语气|回答|回复|先给|先说|写作|称呼|用中文|用英文|简洁|简短|格式|结论|列点|汇报|表达/.test(
        content,
      ) ||
      /改为|改成|采用|用|遵守/.test(m?.[1] ?? '')
  if (m?.[1] === '用') content = '用' + content
  return { text: content, category: style ? ('灵魂' as const) : ('个人偏好' as const) }
}
export function sharedUpdate(
  text: string,
  existing: Row<'memory'>[],
  source: string,
): Edit<'memory'> | null | undefined {
  const value = sharedIntent(text)
  if (!value) return
  const known = existing.find(
    (row) => row.data.text === value.text && row.data.category === value.category,
  )
  if (known?.data.active) return null
  const preference =
    value.category === '灵魂' && !standingStyle(value.text) ? '以后' + value.text : value.text
  const candidate = learnFromUser(preference, defaults, existing, source).find(
    (e) => e.data?.category === value.category,
  )
  const prior = known ?? existing.find((row) => row.id === candidate?.id)
  const data: Memory = { ...value, active: true, learned: candidate?.data?.learned }
  return { ...newRecord('memory', data, prior?.id), scope: shared, expected: prior?.version ?? '' }
}
export type Citable = { id: string; title: string; body: string; at: number }
const okMaterial = (s: string) =>
  s.trim() && !credentialText.test(s) && !/(?:授权码|密码|私钥|验证码|密钥)[：:=\s]+\S+/i.test(s)
export function sourceMaterials(
  all: Stored[],
  scope: string,
  kind: Citation['kind'],
  threadId?: string,
): Citable[] {
  const data = projectMember(all, scope)
  let list: Citable[] = []
  if (kind === 'group') {
    list = rows(all, 'round')
      .filter((r) => r.scope === scope && !r.data.cite && r.data.posts.length > 0)
      .map(({ id, data: r }) => ({
        id,
        title: clip(r.topic, 70),
        at: r.started,
        body: [
          r.topic,
          ...r.posts.map(
            (p) => (r.people.find((m) => m.id === p.member)?.name ?? '成员') + ' · ' + p.text,
          ),
        ].join('\n'),
      }))
  } else if (kind === 'conversation') {
    const threadTitles = new Map<string, string>([['', '助理会话']])
    for (const th of data.threads) threadTitles.set(th.id, th.data.title)
    const targetTurns =
      threadId === undefined
        ? data.turns
        : data.turns.filter((t) => (t.data.threadId ?? '') === threadId)
    const includeLegacy = threadId === undefined || threadId === ''
    const groups = targetTurns.map((t) => ({
      label: threadTitles.get(t.data.threadId ?? '') ?? '对话',
      messages: t.data.messages,
    }))
    if (includeLegacy) {
      const legacyChat = conversation([], data.legacy, data.history).chat
      groups.push({ label: '助理会话', messages: legacyChat.messages })
    }
    for (const g of groups) {
      for (const m of g.messages) {
        if (m.cited || m.notice || m.error || m.setup || m.stopped || m.job || !m.text) continue
        const prefix = threadId === undefined ? '[' + g.label + '] ' : ''
        list.push({
          id: m.id,
          at: m.at,
          title: prefix + (m.role === 'user' ? '我' : '助理') + ' · ' + clip(m.text, 70),
          body: prefix + (m.role === 'user' ? '我' : '助理') + '：' + m.text,
        })
      }
    }
  } else if (kind === 'soul') {
    const person = companyBook(all).people.find((m) => m.id === scope)
    if (person && person.profile.soul)
      list.push({ id: 'soul', title: '灵魂设定', body: person.profile.soul, at: 0 })
    list.push(
      ...data.memories
        .filter((m) => m.data.active && m.data.category === '灵魂')
        .map((m) => ({ id: m.id, title: '交流偏好', body: m.data.text, at: m.at })),
    )
  } else if (kind === 'memory') {
    list = data.memories
      .filter((m) => m.data.active && m.data.category !== '灵魂')
      .map((m) => ({ id: m.id, title: m.data.category, body: m.data.text, at: m.at }))
  } else if (kind === 'document') {
    list = data.documents
      .filter((m) => m.data.active)
      .map((m) => ({ id: m.id, title: m.data.name, body: m.data.name + '\n' + m.data.text, at: m.at }))
  } else if (kind === 'task') {
    list = data.tasks.map((m) => ({
      id: m.id,
      title: m.data.text,
      body: [m.data.done ? '已完成' : '待办', m.data.date, m.data.time, m.data.text, m.data.note]
        .filter(Boolean)
        .join(' '),
      at: m.at,
    }))
  }
  return list.filter((i) => okMaterial(i.body)).sort((a, b) => b.at - a.at)
}
export function readRequest(text: string, people: Member[], scope: string) {
  if (
    text.length > 420 ||
    standingStyle(text) ||
    explicitMemory.test(text) ||
    !/读取|参考|看看|看一下|查看|查阅|调取|调出|访问|引用|读一下|读一读|借用|汇总|整理|总结|分析|查(?:一?下|找|询|一查)|搜(?:索|一下|下|一搜)|找(?:一下|下|找|一找)|去.{0,16}(?:找|查|搜)|列出|检查|有哪些|有什么/.test(
      text,
    ) ||
    /别读|不要|禁止|如何|怎么|举例|能否|能不能|例如|别看|别查|先别|暂时不|别找|别搜|别访问|不用|请勿|无需|不必/.test(
      text,
    )
  )
    return
  const common =
    /共享(?:工作)?空[间間]|共享工作区|公司共享|团队共享|共享(?:文件|资料|文档|待办|日程|报告|表格)/.test(
      text,
    )
  const hits = people.filter((p) => p.id !== scope && text.includes(p.profile.name))
  if ((common && hits.length) || (!common && hits.length !== 1)) return
  const kind = /灵魂|风格/.test(text)
    ? 'soul'
    : /记忆|偏好/.test(text)
      ? 'memory'
      : /待办|日程/.test(text)
        ? 'task'
        : /上下文|对话|聊天|私聊/.test(text)
          ? 'conversation'
          : common || /工作空间|工作区|资料库|资料|文档|文件|报告|表格|报价表|清单|材料/.test(text)
            ? 'document'
            : /记录|之前说/.test(text)
              ? 'conversation'
              : undefined
  if (common && kind !== 'task' && kind !== 'document') return
  if (kind) return { scope: common ? shared : hits[0].id, kind: kind as Citation['kind'] }
}
