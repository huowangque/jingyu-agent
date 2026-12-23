import type { Mode, Routine, StartOption } from './engine'
import type { Attachment } from './types'
import { standingStyle, explicitMemory } from './mind'
import { parseWhen, days } from './time'

// Explicit negatives and examples must not become automatic actions. A
// narrower restriction (e.g. price check without placing an order) is handled by the read-only grant.
export function refusesAction(text: string) {
  return /(?:别|不要|禁止|不要再|请勿|无需|不用|不必|停止|不允许|不要自动|不要帮我|先别|不需要)(?:再|给我|帮我|替我|去|继续|自动|直接)?(?:用|使用|打开|查|搜|看|读|分析|整理|接入|连接|调取|调用|运行|执行|访问|启动|获取|上网|联网|生成|创建|浏览|调研|发送|推送|通知)|(?:假设|假如|例如|比如|举例|演示一下|示例|怎么才能|如何才能)/.test(
    text.replace(/\s+/g, ''),
  )
}
// These restrictions also run on the host. Never infer permission from a file.
export function goalLimits(goal: string) {
  const text = goal.replace(/\s+/g, '')
  const positive = text.replace(
    /(无需|不必|不用|不需要|不要)(再)?(等|经|让我|请|向|由)?我?(确认|批准|同意|审核)/g,
    '',
  )
  const confirm =
    /(等|先|需|需要|请|经过|向|让|给|由|待|找)(我|本人|用户|人工)(先|来|手动|逐项)?(确认|核对|审核|批准|同意)|(确认|同意|审核|批准)(以后|之后|后|完)(才|再|加入|添加|执行|创建)|逐项确认|先确认|先问我|不要自动|手动确认|未经(我)?(允许|同意|确认)/.test(
      positive,
    )
  const readOnly =
    /(别|不要|不用|无需|不必|禁止|不需要|不)(自动)?(加|创建|添加|生成|新增|写入|改动|修改|建立|安排|设置|记录)?(任何|新的?|到|进|入|我的)?(待办|任务|跟进|日程|提醒|记忆)|只(做|生成|输出|整理|写|出|给我)(一份|份|个)?(报告|文档|清单|简报|总结)|仅供参考|只读模式/.test(
      text,
    )
  const noArchive = /(别|不要|不用|无需|不必|禁止|不需要|不)(自动)?(归档|存(入|进|到)资料库)/.test(text)
  const noInternet = /(别|不要|不用|无需|不必|禁止|不需要|不)(连接网络|联网|上网)|仅(限)?本地/.test(text)
  return { confirm, readOnly, noArchive, noInternet }
}

const periodic = /(每个?工作日|工作日每天|周一至周五|每[天日]|每[晚早晨]|每个?周|每个?星期|每个?礼拜)/
const watch =
  /(新增|有新|上传|每次|每当|新导入|收到|新加入|新放入).{0,15}(文件|资料|文档|笔记|会议记录|附件)|(文件|资料|文档|笔记|附件).{0,8}(新加入|进来|上传后|导入时|有更新|有新)/

export function inferAgent(q: string, hasFiles = false): Mode | undefined {
  const text = q.trim().replace(/\s+/g, '')
  if (!text || explicitMemory.test(text) || (!hasFiles && standingStyle(text))) return
  if (
    /(?:收件箱|未读邮件|邮件简报|查收邮件|整理来信|邮箱.*(?:来信|待办|回复)|(?:查看|查查|看看|检查|整理|读取|汇总|分析|筛选).*邮[件箱])/.test(
      text,
    )
  )
    return 'mail'
  if (
    /(?:https?:\/\/\S+|Omni浏览器|用浏览器)/i.test(q) &&
    /打开|进去|点[击开]|浏览|翻页|查看|阅读|读一下|网站|网页|看看|提取|检索|总结|报告|^\s*https?:/i.test(
      q,
    )
  )
    return 'browse'
  const recurring = periodic.test(text)
  if (recurring && /提醒我|叫我|定期提醒|设置?个?提醒|通知我/.test(text)) return 'reminder'
  if (
    !hasFiles &&
    !recurring &&
    /提醒我|通知我|叫我|添加待办|设(?:一个|个)?提醒/.test(text) &&
    !/然后|跟进|并且|完成后|并提醒|再提醒|后提醒/.test(text)
  )
    return
  if (/整理(?:一下)?(?:本机|本地|工作)?文件夹|文件夹.*(分类|按类型归档)/.test(text)) return 'organize'
  const wantsWeb =
    /(?:深度|联网)?调研|检索(?:网页|资料|最新|相关)|联网(?:搜|找|查|看|分析|研究|并)|上网(?:搜|找|查)|网络搜索|查(?:找|一下|一查|一)?(?:资料|最新)|查阅.{0,20}(?:新闻|官网|网页|公开资料)|收集.*(?:资料|报价|信息|动态)|研究一下|竞品分析|行业动态|搜索并|搜集资料|(?:搜|查|找|对比|研究).{0,36}(?:出一份|整理成|报告|调研|资料|归档|跟进|分析|最新|价格|动态|进展|新闻|来源|趋势)/.test(
      text,
    )
  if (wantsWeb && !goalLimits(text).noInternet) return 'research'
  if (
    /每周复盘|周回顾|(?:本周|这周|每周|一周|七天|7天|上周).*(?:复盘|回顾|周报|总结)|复盘.*(?:本周|这周|一周|七天|7天)/.test(
      text,
    )
  )
    return 'review'
  if (
    /(?:今日|今天|每天|每日|早间|晨间|早上|上午|日程|待办).*(?:简报|早报|速览|晨报)|(?:生成|做|给我|查看|整理|来一份).*(?:当天简报|个人简报|日程简报)|梳理.*(?:日程|待办)|检查.*(?:冲突|过期|逾期)|^(?:简报|早报|今日概览)$/.test(
      text,
    )
  )
    return 'brief'
  const hasSource =
    hasFiles ||
    /附[件档]|资料库|我的资料|文[档件]|会议纪要|会议记录|笔记|材料|资料|记录稿|演示文稿/.test(text)
  if (
    hasSource &&
    /整理|提取|报告|跟进|提炼|转成|汇总|要点|纪要|归档|读|行动项|待办|分析|摘要|总结/.test(text)
  )
    return 'digest'
  if (
    /帮我(?:完成|执行)|制定.*计划.*(并|再|然后)|(?:生成|做|写|整理|准备|输出|导出).*(?:报告|文档|文件|表格|清单|方案并)|导出.{0,8}(?:word|csv)|然后.*(安排|做|给|加|写)|(?:归档|整理|安排).*(?:并|再|跟进)|设置定时任务/i.test(
      text,
    )
  )
    return 'custom'
  return
}

type Trigger = Pick<Routine, 'cadence' | 'time' | 'weekday' | 'date'>
export function inferTrigger(q: string, mode: Mode, now = new Date()): Partial<Trigger> | undefined {
  const text = q.replace(/\s+/g, '')
  if (mode === 'digest' && watch.test(text) && /每|自动|一旦|就|时|有新|后/.test(text))
    return { cadence: 'watch' }
  const match = periodic.exec(text)
  if (match) {
    const week = /每个?(周|星期|礼拜)([一二三四五六天日末])?/.exec(text)
    const at = parseWhen(text.replace(/每晚/g, '晚上').replace(/每早/g, '早上'), now)
    const cadence = week ? 'weekly' : /工作日|周一至周五/.test(text) ? 'weekdays' : 'daily'
    const weekday = week?.[2] ? days.indexOf(week[2].replace('天', '日').replace('末', '六')) : 1
    return { cadence, weekday, time: at.time || undefined }
  }
  if (
    /^(请|麻烦|帮我|Omni|在|于|设定|定时|预约|到|[，,])*?(今天|明天|明早|明晚|今晚|后天|下周|下个星期|周.|下个月|\d{1,4}[月年:.\/\-]).{0,11}(?:点|时|:\d\d|：\d\d)/.test(
      text,
    )
  ) {
    const t = parseWhen(text, now)
    if (t.date && t.time && !t.unclear) return { cadence: 'once', date: t.date, time: t.time }
  }
  if (/定[时期](执行|任务|生成|整理|查询|检索|汇总|跟踪)/.test(text)) return { cadence: 'daily' }
}
export function goalRequest(
  q: string,
  files: Attachment[],
  force = false,
  now = new Date(),
): StartOption | undefined {
  const mode =
    inferAgent(q, files.length > 0) ?? (force ? (files.length ? 'digest' : 'custom') : undefined)
  if (!mode) return
  let goal = q
  const trigger = files.length ? undefined : inferTrigger(q, mode, now)
  if (mode === 'reminder') {
    const rest = parseWhen(q, now).rest
    goal = rest
      .replace(/^.*?(提醒我(?:要)?|通知我|叫我|定期提醒|设置?个?提醒)[，,：:\s]*/, '')
      .replace(/[。！!]+$/, '')
      .trim()
  }
  let startUrl = mode === 'browse' ? q.match(/https?:\/\/[^\s，。、；！“”「」<>()]+/i)?.[0] : undefined
  if (mode === 'browse' && !startUrl) {
    const search = q.match(
      /(?:Omni)?浏览器(?:帮我|里|中|来)?(?:搜索|检索|搜一下|搜一搜|搜)[：:\s“「"]*([^”」"，,；;。\n]{1,100})/,
    )
    if (search && !/授权码|密码|密钥|验证码|身份证|@|\d{7,}/.test(search[1]))
      startUrl = 'https://www.bing.com/search?q=' + encodeURIComponent(search[1].trim())
    else if (!search)
      startUrl = q.match(
        /(?:打开|查看|访问|浏览)\s*((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s，。；！“”「」<>()]*)?)/i,
      )?.[1]
  }
  return {
    mode,
    goal,
    files,
    schedule: !!trigger,
    trigger,
    startUrl,
    unreadMail: mode === 'mail' ? q.includes('未读') || !!trigger : undefined,
  }
}

export type SoftwareRequest = {
  app?: 'wechat' | 'qq' | 'office' | 'editor'
  value?: string
  target?: string
  goal?: string
}
export function softwareRequest(input: string): SoftwareRequest | undefined {
  const q = input.trim()
  if (
    !q ||
    q.length > 1600 ||
    /邮箱|邮件|微信支付|微信小程序|微信开发|公众号|QQ音乐|QQ空间|微信号|QQ号|QQ浏览器|聊天软件对比|怎么用|如何|教程|是什么|不要.*(微信|QQ)|^(请)?(帮我)?记住/i.test(
      q,
    )
  )
    return
  const app = /企微|企业微信|腾讯会议|wecom/i.test(q)
    ? 'office'
    : /微信|wechat/i.test(q)
      ? 'wechat'
      : /QQ(?![a-z])/i.test(q)
        ? 'qq'
        : /记事本/.test(q)
          ? 'editor'
          : /WPS|飞书|钉钉|Word|Excel|PowerPoint/i.test(q)
            ? 'office'
            : undefined
  if (!app) return
  const explicitTakeover = /(?:接管|窗口|手动填入|填入|写进|正在打开)/.test(q)
  const chatOperation =
    /(?:聊天记录|发(?:送)?(?:一条|个)?(?:微信|QQ|消息|信息|内容)?|给.{0,20}(?:发|说)|回复|回一下|查看消息|看看消息|读[一下取].{0,8}(?:聊天|消息)|整理.{0,12}(?:聊天|消息)|分析.{0,12}(?:聊天|消息)|提取.{0,12}(?:聊天|消息))/.test(
      q,
    )
  if (!explicitTakeover && !chatOperation) return
  if ((app === 'office' || app === 'editor') && !/窗口|接管|本机|当前|填入|写进|正在打开/.test(q)) return
  if (/调研|搜索|对比|查资料|评测|新闻|怎么/.test(q) && !/聊天|消息|窗口/.test(q)) return
  const draft =
    /(?:发(?:送)?(?:一条|个)?(?:微信|QQ|消息|信息|内容)?|回复|告诉|说|填入|写进)[^：:，,。\n]{0,30}[：:，,]\s*([\s\S]+)$/i.exec(
      q,
    )
  const target = /(?:给|发给|回复|告诉)\s*([^，,：:\n]{1,32}?)(?:发|说|[，,：:])/.exec(q)?.[1]?.trim()
  const reading = /记录|整理|查看|看看|分析|提取|读取|总结|汇总|待办/.test(q)
  return {
    app,
    value: reading ? undefined : draft?.[1]?.trim(),
    target: reading ? undefined : target,
    goal: reading ? q : undefined,
  }
}
