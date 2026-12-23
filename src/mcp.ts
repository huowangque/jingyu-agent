import type { Profile } from './types'
import type { Work } from './engine'
import { goalLimits, refusesAction } from './intent'
export interface ConnectionInfo {
  id: string
  name: string
  host: string
  transport: string
  label: string
  revision: string
  active: boolean
  count: number
  checked: number
  autoRead: boolean
  chat: boolean
  index: number
  server: string
  protocol: string
  aliases?: string[]
}
export interface Endpoint {
  label: string
  note?: string
  transport: 'http' | 'sse'
  url: string
  fields?: string[]
}
export interface Definition {
  id: string
  name: string
  nameEn?: string
  category: string
  color: string
  summary: string
  url: string
  types: string[]
  access: string[]
  risk: 'payment' | 'write' | 'read'
  status: string
  keywords?: string[]
  aliases?: string[]
  requirements?: string
  cost?: string
  steps?: { text: string; url: string }[]
  transport: 'http' | 'sse' | 'manual' | 'stdio' | 'guide'
  endpoints?: Endpoint[]
}
export interface Registry {
  local: string[]
  connections: ConnectionInfo[]
  adapterError: boolean
  catalog: { updatedAt: string; categories: { id: string; name: string }[]; services: Definition[] }
}
export interface InputProp {
  type?: string | string[]
  title?: string
  description?: string
  enum?: unknown[]
  properties?: Record<string, InputProp>
  required?: string[]
  default?: unknown
}
export interface MCPTool {
  name: string
  digest: string
  description: string
  read: boolean
  inputSchema: InputProp
}
export type ToolCall = { name: string; digest: string; args: Record<string, unknown> }
export type Review = {
  service: string
  host: string
  label: string
  description: string
  read: boolean
  expires: number
  call: ToolCall
}

export const credentialText =
  /(?:\bsk-[a-z0-9_-]{10,}|[?&](?:key|token|access_token|accessKey|ak|sign|secret)=|\/open-apis\/bot\/v2\/hook\/|\/cgi-bin\/webhook\/send|oapi\.dingtalk\.com\/robot\/|api[_ -]?key\s*[=:：]\s*\S{6}|bearer\s+[a-z0-9._-]{10})/i
// Keyword tags from a directory are useful for discovery, not consent.
// A chat task must name one service and have a positive action.
const explicitlyLocal = /接管.{0,9}(?:桌面|窗口)|桌面|本机|窗口|群机器人|Webhook/i
const ignoreRequest =
  /别用|不用(?:这个|那个)?(?:服务|接口|工具|[一-龥]{2,6}(?:查|搜|叫))|不要(?:使用|用|接入|打开|调用|连接|查询|联网|发)|不想|禁止|怎么用|是什么|怎么接入|使用说明|使用教程|使用方式|为什么|开发一个|实现一个|例如|举例|如何|记住|记一下|提醒我|每天|每周|每个工作日|取消接入|暂停接入|断开连接|请勿|先别|暂时别|假设|我喜欢|偏好|我常用|介绍一下|可不可以|能不能|教程|费用说明/
const action =
  /通过|调用|使用|帮我|给我|替我|用|看看|估价|打车|预估|查询|搜索|搜一下|搜一搜|查一|查查|估算|叫车|叫一|帮忙|下单|给.{0,20}发|安排|创建|下一个|找找|申请|预订|点个|下个单|预定|^@|^＠|^请|(?:滴滴|美团|高德|飞书|钉钉|企微|知乎)(?:帮|搜|查|看|找|读|发|订|点)/
function normalize(s: string) {
  return s.toLowerCase().replace(/\s+/g, '')
}
const vendorMatch = (text: string, name: string) => {
  if (!name || ['打车', '网约车', '叫车', '预估车费', '车费预估'].includes(name)) return false
  if (/^[A-Za-z0-9. -]+$/.test(name)) {
    const key = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp('(?:^|[^a-z0-9])' + key + '(?![a-z0-9])', 'i').test(text)
  }
  return normalize(text).includes(normalize(name))
}
export function connectionRequest(input: string): string | undefined {
  const q = input.trim().replace(/[。.！!]+$/, '')
  if (
    !q ||
    q.length > 70 ||
    refusesAction(q) ||
    ignoreRequest.test(q) ||
    /说明|怎么|需要什么|[？?]|什么是|不(?:要|想|需要)|不能|取消|断开|解绑/.test(q)
  )
    return
  const m =
    /^(?:Omni[，, ]*)?(?:请你?|我想(?:要)?|我要|能否|麻烦你?)?(?:帮我|替我|给我)?(?:打开(?:设置(?:里|中的)?)?|进入)?(?:接入|连接|配置|管理接入|管理MCP)\s*(.*?)$/i.exec(
      q,
    )
  if (
    !m ||
    (/(?:邮箱|邮件|模型|DeepSeek|设备|Windows|服务器|云端|密钥|网络|数据库|手机|微信$|^QQ$|机器人)/i.test(
      m[1],
    ) &&
      !/企业微信/.test(m[1]))
  )
    return
  const target = m[1]
    .replace(/^(?:一个|一下|到|新的|服务|MCP|设置|管理)\s*/i, '')
    .replace(/(?:\s*(?:的|MCP|服务|设置|选项|接口|吧))+$/i, '')
    .trim()
  if (/和|与|、|，|,/.test(target)) return ''
  return target
}
export function selectedConnection(text: string, list: ConnectionInfo[]) {
  if (
    !text ||
    text.length > 2800 ||
    goalLimits(text).noInternet ||
    credentialText.test(text) ||
    explicitlyLocal.test(text) ||
    refusesAction(text) ||
    ignoreRequest.test(text) ||
    !action.test(text)
  )
    return
  const matched = list.filter(
    (item) => item.active && [item.name, ...(item.aliases ?? [])].some((v) => vendorMatch(text, v)),
  )
  return matched.length === 1 ? matched[0] : undefined
}
export function serviceSetupHint(text: string) {
  if (
    !text ||
    text.length > 500 ||
    goalLimits(text).noInternet ||
    credentialText.test(text) ||
    explicitlyLocal.test(text) ||
    refusesAction(text) ||
    ignoreRequest.test(text) ||
    /接入|配置|怎么|比较|对比|提醒|浏览器|调研|研究|搜索引擎|^打开/.test(text)
  )
    return
  if (
    /滴滴|(?:^|\W)didi\b/i.test(text) &&
    /叫车|叫.{0,4}车|打车|打.{0,3}车|估价|估算|预估|车费|查.{0,5}行程|预约用车/.test(text)
  )
    return 'didi'
  if (/美团/.test(text) && /商家|门店|查.{0,6}订单|团购核销|查.{0,5}库存|下单|点.{0,8}外卖/.test(text))
    return 'meituan'
}
export function mcpWork(conn: ConnectionInfo, goal: string, profile: Profile, manual?: ToolCall): Work {
  const limits = goalLimits(goal)
  return {
    mode: 'mcp',
    goal,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    inChat: !manual,
    mcp: { id: conn.id, revision: conn.revision, manual },
    model: profile.model,
    effort: profile.effort,
    builtin: !!manual,
    auto:
      !manual &&
      profile.initiative === 'high' &&
      !limits.confirm &&
      !/先确认|先给我看|先问|先审核|不要自动|等我|再执行|\?|？/.test(goal),
    readOnly:
      limits.readOnly ||
      /只读|只(?:查|查询|看|估价|预估)|仅(?:查|查询|预估|估价|供参考)|(?:不|别|不要)(?:要|自动)?(?:支付|付款|修改|操作|下单|叫车|发消息|发送|打车|购买)/.test(
        goal,
      ),
    archive: false,
    follow: false,
    access: {
      mail: false,
      agenda: false,
      web: false,
      folder: false,
      memory: false,
      library: false,
      browser: false,
    },
  }
}
export function safeArguments(input: string): unknown {
  return JSON.parse(input, (key, value: unknown) => {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor')
      throw Error('请检查参数名称')
    if (
      typeof value === 'number' &&
      (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
    )
      throw Error('数字超出可精确核对的范围，请将长编号作为字符串填写。')
    return value
  })
}
export function paramValues(schema: InputProp, input: Record<string, string>) {
  const args: Record<string, unknown> = Object.create(null)
  const keys = schema.properties ?? {}
  for (const [key, property] of Object.entries(keys)) {
    const value = Object.hasOwn(input, key) ? input[key] : ''
    if (!value.trim()) {
      if (schema.required?.includes(key)) throw Error('请填写 ' + (property.title || key))
      continue
    }
    if (property.enum && property.enum.length) {
      args[key] = safeArguments(value)
      continue
    }
    switch (property.type) {
      case 'boolean':
        args[key] = value === 'true'
        break
      case 'integer':
      case 'number': {
        const n = Number(value)
        if (
          !Number.isFinite(n) ||
          Math.abs(n) > Number.MAX_SAFE_INTEGER ||
          (property.type === 'integer' && !Number.isSafeInteger(n))
        )
          throw Error(key + ' 需要有效数字')
        args[key] = n
        break
      }
      case 'object':
      case 'array':
        try {
          args[key] = safeArguments(value)
        } catch {
          throw Error(key + ' 需要有效的 JSON')
        }
        break
      default:
        args[key] = value.trim()
    }
  }
  return args
}
