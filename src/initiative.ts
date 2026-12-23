import { goalLimits, refusesAction } from './intent'
import type { Work, StartOption } from './engine'
import type { Profile } from './types'

const explicitAction =
  /帮(?:我|忙)|替我|请|给我|做一|来一|生成|写一|我要|我想|我需要|安排|梳理|复盘|整理|查看|简报|查一|搜索|检索|调研|打开|提炼|提取|总结|归档|汇总|分析|^https?:\/\//
const risky =
  /付款|支付|退款|购买|下单|预订|订票|登录|登入|密码|验证码|授权码|身份[证码]|账号|登录态|密钥|凭据|转账|签约|发送|发给|替我发|私信|上传到|提交表单|删除|清空|移动|覆盖|改期|改到|取消|不要执行|别执行|等我|确认后|先确认|先核对|先问|是否|为什么|怎么做|如何|能不能|可以吗|教学|教程|举例|假设|比如|模拟|测试一下|[？?]|(?:^|\s)(?:sk-|Bearer )/i
const confidential =
  /[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}|(?:\d[\s-]*){9,}|(?:密钥|密码|账号|授权码|证件|身份证|手机号|联系方式|护照|住址|姓名|联系人|内部|保密|机密|不要泄露|验证码|银行)|(?:^|\b)(?:localhost|token|secret|password|apikey)\b/i

// Direct execution is for a clear, current command from the user. A document
// cannot expand its own permissions. Other requests go to the scope editor.
export function directWork(
  option: StartOption,
  profile: Profile,
  hasModel: boolean,
  zone: string,
): Work | undefined {
  const { mode, startUrl } = option
  const goal = (option.goal ?? '').trim()
  const files = option.files ?? []
  if (
    refusesAction(goal) ||
    profile.initiative !== 'high' ||
    !profile.agent ||
    option.schedule ||
    option.routine ||
    !goal ||
    goal.length > 2800 ||
    !explicitAction.test(goal) ||
    risky.test(goal)
  )
    return
  const limits = goalLimits(goal)
  if (limits.confirm || /不要自动|先给我看|只给建议|不要直接|先预览|不要开始|暂时别|暂时不/.test(goal))
    return
  const archive = !limits.noArchive && /归档|存到资料库|放进资料库|保存到资料库|保存报告/.test(goal)
  const agenda =
    profile.agenda &&
    !limits.readOnly &&
    /安排跟进|加入待办|加到待办|添加待办|新建待办|列入日程|安排后续|创建待办|添加到日程/.test(goal)
  const basic: Work = {
    inChat: true,
    mode,
    goal,
    zone,
    archive,
    follow: agenda,
    auto: true,
    builtin: true,
    effort: profile.effort,
    model: profile.model,
    readOnly: !agenda,
    access: {
      memory: false,
      agenda,
      web: false,
      folder: false,
      library: false,
      mail: false,
      browser: false,
    },
  }
  if (mode === 'brief' || mode === 'review') {
    if (
      !profile.agenda ||
      files.length ||
      /邮件|邮箱|微信|QQ|天气|新闻|新闻稿|最新资讯|市场|行情|股票|网站|网络|其他资料|联网/i.test(goal)
    )
      return
    return { ...basic, follow: false, readOnly: true, access: { ...basic.access, agenda: true } }
  }
  if (mode === 'digest') {
    if (
      !files.length ||
      files.length > 5 ||
      files.some((f) => f.clipped) ||
      /资料库里的|所有文件|结合我的|邮件|微信|QQ|读取本机/.test(goal)
    )
      return
    const local = limits.noInternet || !hasModel || /不(?:用|要)调用模型|只摘录|不要用模型/.test(goal)
    if (!local && files.some((f) => confidential.test(f.content))) return
    return { ...basic, files, builtin: local }
  }
  if (mode === 'browse') {
    if (
      limits.noInternet ||
      files.length ||
      !startUrl ||
      !goal.includes(startUrl) ||
      confidential.test(startUrl)
    )
      return
    try {
      const u = new URL(startUrl)
      if (
        !/^https?:$/.test(u.protocol) ||
        u.username ||
        u.password ||
        u.port ||
        !u.hostname.includes('.') ||
        /^\d+\.|[.](?:local|internal|test|localhost)$/.test(u.hostname)
      )
        return
    } catch {
      return
    }
    return {
      ...basic,
      startUrl,
      builtin: !hasModel || /只摘录/.test(goal),
      access: { ...basic.access, browser: true },
    }
  }
  if (
    mode === 'research' &&
    hasModel &&
    !limits.noInternet &&
    !confidential.test(goal) &&
    !files.length &&
    /联网|调研|查(?:找|一下|一查)?资料|搜索|检索|搜一搜|上网|查一下最新/.test(goal)
  ) {
    return { ...basic, builtin: false, access: { ...basic.access, web: true } }
  }
}
