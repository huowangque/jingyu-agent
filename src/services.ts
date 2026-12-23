import type { Profile } from './types'
import type { Work, StartOption } from './engine'
import { goalLimits, refusesAction, inferTrigger } from './intent'
import { addDays, dateKey, parseWhen } from './time'

export type DomesticQuery = {
  kind: 'feed' | 'weather' | 'video' | 'route' | 'rail' | 'place'
  providers?: string[]
  term?: string
  from?: string
  to?: string
  city?: string
  date?: string
  offset?: number
  limit?: number
  way?: 'car' | 'walk' | 'bus' | 'ride'
}
export type Launch = {
  id: string
  term?: string
  draft?: string
  query?: DomesticQuery
}
export type GroupBot = 'feishu' | 'dingtalk' | 'wecom'
export type Category = '搜索' | '办公' | '出行' | '生活' | '内容'
export const categories: Category[] = ['搜索', '办公', '出行', '生活', '内容']
export type Service = {
  id: string
  name: string
  alias?: string[]
  group: Category
  icon: string
  color: string
  desc: string
  url?: string
  search?: string
  feed?: string
  bot?: GroupBot
  query?: DomesticQuery['kind']
  office?: boolean
  public?: boolean
}
export const feedNames: Record<string, string> = {
  baidu: '百度热搜',
  zhihu: '知乎热榜',
  bili: 'B 站热门',
  toutiao: '今日头条',
  chinanews: '中新网',
  ithome: 'IT 之家',
}

const rows: Service[] = []
function group(group: Category) {
  return (
    id: string,
    name: string,
    icon: string,
    color: string,
    desc: string,
    url?: string,
    extras: Partial<Service> = {},
  ) => rows.push({ id, name, icon, color, group, desc, url, ...extras })
}
const search = group('搜索')
search('baidu', '百度', '百', '#2857fb', '网页搜索 · 热搜', 'https://www.baidu.com/', {
  search: 'https://www.baidu.com/s?wd=%s',
  feed: 'baidu',
  alias: ['百度搜索', '百度一下'],
  public: true,
})
search('sogou', '搜狗', '搜', '#f77424', '网页搜索', 'https://www.sogou.com/', {
  search: 'https://www.sogou.com/web?query=%s',
  public: true,
})
search('weixin', '微信文章', '文', '#09ae62', '搜狗微信 · 文章检索', 'https://weixin.sogou.com/', {
  search: 'https://weixin.sogou.com/weixin?type=2&query=%s',
  alias: ['微信公众号', '搜狗微信', '公众号'],
})
search('so', '360 搜索', '360', '#1daf57', '网页搜索', 'https://www.so.com/', {
  search: 'https://www.so.com/s?q=%s',
  alias: ['360搜索'],
  public: true,
})
search('bing', '必应中国', 'b', '#05a9b5', '网页搜索', 'https://cn.bing.com/', {
  search: 'https://cn.bing.com/search?q=%s',
  alias: ['必应', 'Bing'],
  public: true,
})
search('baike', '百度百科', '科', '#296afb', '词条查询', 'https://baike.baidu.com/', {
  search: 'https://baike.baidu.com/item/%s',
  alias: ['百科'],
  public: true,
})
search('baiduxs', '百度学术', '学', '#1b6acc', '论文检索', 'https://xueshu.baidu.com/', {
  search: 'https://xueshu.baidu.com/s?wd=%s',
  public: true,
})
search('cnki', '中国知网', '知', '#123990', '论文检索 · 授权阅读', 'https://www.cnki.net/', {
  search: 'https://kns.cnki.net/kns8s/defaultresult/index?kw=%s',
  alias: ['知网', 'CNKI'],
})
search('qcc', '企查查', '企', '#118fc5', '企业查询', 'https://www.qcc.com/', {
  search: 'https://www.qcc.com/web/search?key=%s',
})
search('tianyan', '天眼查', '天', '#12a7ed', '企业查询', 'https://www.tianyancha.com/', {
  search: 'https://www.tianyancha.com/search?key=%s',
})
const office = group('办公')
office('feishu', '飞书', '飞', '#1b89f2', '群机器人 · 桌面窗口', 'https://www.feishu.cn/', {
  bot: 'feishu',
  office: true,
  alias: ['飞书群'],
})
office('wecom', '企业微信', '企', '#2380ea', '群机器人 · 桌面窗口', 'https://work.weixin.qq.com/', {
  bot: 'wecom',
  office: true,
  alias: ['企微', '企业微信群'],
})
office('dingtalk', '钉钉', '钉', '#2587ff', '群机器人 · 桌面窗口', 'https://www.dingtalk.com/', {
  bot: 'dingtalk',
  office: true,
  alias: ['钉钉群'],
})
office('wps', 'WPS', 'W', '#eb3e53', '文档处理 · 桌面窗口', 'https://www.wps.cn/', {
  office: true,
  alias: ['WPS Office'],
})
office('docs', '腾讯文档', '文', '#347fff', '导出文件处理', 'https://docs.qq.com/', {
  alias: ['腾讯在线文档'],
})
office('kdocs', '金山文档', '金', '#ed5a4f', '导出文件处理', 'https://www.kdocs.cn/')
office('yuque', '语雀', '语', '#00b679', '导出笔记处理', 'https://www.yuque.com/')
office('meeting', '腾讯会议', '会', '#037aff', '会议纪要 · 桌面窗口', 'https://meeting.tencent.com/', {
  office: true,
})
office('pan', '百度网盘', '盘', '#3472fe', '下载后整理文件', 'https://pan.baidu.com/')
office('aliyun', '阿里云盘', '云', '#7663f0', '下载后整理文件', 'https://www.alipan.com/', {
  alias: ['阿里盘'],
})
office('calendar', '日历互通', '日', '#e84542', '导入与导出 ICS 文件', undefined, {
  alias: ['导出日历', '导入日历', '导出日程', '导入日程'],
})
office('file', '文件与表格', '表', '#15ad78', 'Word · Excel · PPT · PDF')
const travel = group('出行')
travel('rail', '铁路 12306', '铁', '#166fbe', '核对车站 · 车次入口', 'https://www.12306.cn/', {
  query: 'rail',
  alias: ['12306', '铁路12306', '火车票', '高铁票'],
})
travel('route', '路线规划', '路', '#327dfa', '公交 · 驾车 · 步行 · 骑行', undefined, {
  query: 'route',
  alias: ['导航路线', '规划路线'],
})
travel('amap', '高德地图', '高', '#4289ff', '地点搜索 · 路线', 'https://www.amap.com/', {
  query: 'place',
  alias: ['高德'],
})
travel('bdmap', '百度地图', '图', '#2884de', '地点搜索 · 路线', 'https://map.baidu.com/', {
  query: 'place',
})
travel('qqmap', '腾讯地图', '腾', '#16a679', '地点搜索 · 路线', 'https://map.qq.com/', {
  query: 'place',
})
travel('trip', '携程', '携', '#2575ef', '目的地攻略搜索', 'https://www.ctrip.com/', {
  search: 'https://you.ctrip.com/searchsite/Sight?query=%s',
  alias: ['携程旅行'],
})
travel('mafengwo', '马蜂窝', '蜂', '#edaf08', '目的地攻略搜索', 'https://www.mafengwo.cn/', {
  search: 'https://www.mafengwo.cn/search/q.php?q=%s',
})
travel('qunar', '去哪儿', '去', '#03b5bd', '官方机票酒店入口', 'https://www.qunar.com/')
travel('fliggy', '飞猪', '旅', '#efa310', '官方出行入口', 'https://www.fliggy.com/')
travel('didi', '滴滴出行', '滴', '#fb791d', '官方叫车入口', 'https://m.didiglobal.com/', {
  alias: ['滴滴'],
})
const life = group('生活')
life('weather', '中国天气网', '晴', '#149ef2', '城市预报 · 出门提醒', 'https://www.weather.com.cn/', {
  query: 'weather',
  alias: ['天气预报', '天气'],
})
life('jd', '京东', '京', '#eb3035', '商品搜索', 'https://www.jd.com/', {
  search: 'https://search.jd.com/Search?keyword=%s&enc=utf-8',
  alias: ['京东商城'],
})
life('taobao', '淘宝', '淘', '#ff6109', '商品搜索', 'https://www.taobao.com/', {
  search: 'https://s.taobao.com/search?q=%s',
})
life('tmall', '天猫', '猫', '#d81f55', '商品搜索', 'https://www.tmall.com/', {
  search: 'https://list.tmall.com/search_product.htm?q=%s',
})
life('goofish', '闲鱼', '鱼', '#e8b300', '二手商品搜索', 'https://www.goofish.com/', {
  search: 'https://www.goofish.com/search?q=%s',
})
life('meituan', '美团', '团', '#eeab0b', '商户与美食搜索', 'https://www.meituan.com/', {
  search: 'https://www.meituan.com/s/%s/',
})
life('dianping', '大众点评', '评', '#fb7216', '商户搜索', 'https://www.dianping.com/', {
  search: 'https://www.dianping.com/search/keyword/0/0_%s',
  alias: ['点评'],
})
life('ele', '饿了么', '饿', '#148cef', '外卖官方入口', 'https://www.ele.me/')
life('kuaidi', '快递100', '递', '#1579fd', '官方查件入口', 'https://www.kuaidi100.com/')
life('delivery', '顺丰速运', '顺', '#333949', '官方寄件查件入口', 'https://www.sf-express.com/', {
  alias: ['顺丰'],
})
life('douban', '豆瓣', '豆', '#1bad52', '电影 · 读书 · 音乐', 'https://www.douban.com/', {
  search: 'https://www.douban.com/search?q=%s',
  public: true,
})
const content = group('内容')
content('news', '多平台简报', '报', '#6170ec', '六个公开源 · 合并与跟进', undefined, {
  query: 'feed',
  alias: ['国内简报', '资讯简报', '热榜汇总'],
})
content('zhihu', '知乎', '知', '#147cf3', '公开热榜 · 站内搜索', 'https://www.zhihu.com/', {
  feed: 'zhihu',
  search: 'https://www.zhihu.com/search?type=content&q=%s',
})
content('bili', '哔哩哔哩', 'B', '#f26196', '热门 · 搜索 · BV 号', 'https://www.bilibili.com/', {
  feed: 'bili',
  search: 'https://search.bilibili.com/all?keyword=%s',
  alias: ['B站', 'B 站', 'bilibili'],
})
content('toutiao', '今日头条', '头', '#f04042', '公开热榜 · 站内搜索', 'https://www.toutiao.com/', {
  feed: 'toutiao',
  search: 'https://so.toutiao.com/search?keyword=%s',
  alias: ['头条'],
})
content('chinanews', '中国新闻网', '中', '#cb3a46', '公开即时新闻', 'https://www.chinanews.com.cn/', {
  feed: 'chinanews',
  alias: ['中新网'],
})
content('ithome', 'IT 之家', 'IT', '#da2435', '公开科技资讯', 'https://www.ithome.com/', {
  feed: 'ithome',
  alias: ['IT之家'],
})
content('red', '小红书', '红', '#fa2e50', '笔记搜索 · 可能需登录', 'https://www.xiaohongshu.com/', {
  search: 'https://www.xiaohongshu.com/search_result?keyword=%s&source=web_search_result',
})
content('douyin', '抖音', '音', '#242535', '视频搜索 · 可能需登录', 'https://www.douyin.com/', {
  search: 'https://www.douyin.com/search/%s',
})
content('weibo', '微博', '微', '#e83b33', '话题搜索 · 可能需登录', 'https://weibo.com/', {
  search: 'https://s.weibo.com/weibo?q=%s',
  alias: ['新浪微博'],
})
content('kuaishou', '快手', '快', '#fe6a34', '视频搜索 · 可能需登录', 'https://www.kuaishou.com/', {
  search: 'https://www.kuaishou.com/search/video?searchKey=%s',
})
content('netease', '网易云音乐', '云', '#ea263b', '歌曲搜索', 'https://music.163.com/', {
  search: 'https://music.163.com/#/search/m/?s=%s',
  alias: ['网易云'],
})
content('qqmusic', 'QQ 音乐', 'Q', '#08b883', '歌曲搜索', 'https://y.qq.com/', {
  search: 'https://y.qq.com/n/ryqq/search?w=%s',
  alias: ['QQ音乐'],
})
content('iqiyi', '爱奇艺', '爱', '#14b553', '影视搜索', 'https://www.iqiyi.com/', {
  search: 'https://so.iqiyi.com/so/q_%s',
})
content('qqvideo', '腾讯视频', '视', '#01a1eb', '影视搜索', 'https://v.qq.com/', {
  search: 'https://v.qq.com/x/search/?q=%s',
})
content('juejin', '稀土掘金', '掘', '#1d7dfa', '技术文章搜索', 'https://juejin.cn/', {
  search: 'https://juejin.cn/search?query=%s',
  alias: ['掘金'],
  public: true,
})
content('csdn', 'CSDN', 'C', '#e85742', '技术文章搜索', 'https://www.csdn.net/', {
  search: 'https://so.csdn.net/so/search?q=%s',
  public: true,
})
content('gitee', 'Gitee', 'G', '#c73538', '开源项目搜索', 'https://gitee.com/', {
  search: 'https://search.gitee.com/?q=%s',
  alias: ['码云'],
  public: true,
})

export const services: ReadonlyArray<Service> = rows
export const service = (id: string) => rows.find((v) => v.id === id)
export const serviceAddress = (s: Service, term = '') =>
  s.search && term.trim()
    ? s.search.replace(
        '%s',
        encodeURIComponent(term.trim()).replaceAll('(', '%28').replaceAll(')', '%29'),
      )
    : s.url
export const privateTerms =
  /(?:\d[ -]*){8,}|(?:密码|密钥|口令|验证码|授权码|身份证|私钥|家庭住址|公司机密|保密|不公开|不要泄漏|内部文档)|@|https?:|sk-[a-z0-9_-]{10,}|(?:api[_-]?key|password|token)\s*[:=]/i
export const safeTerm = (s: string) =>
  s.trim().length > 0 && s.length <= 100 && !privateTerms.test(s) && !/[<>\n\r]/.test(s)
export function initialQuery(s: Service): DomesticQuery | undefined {
  if (s.query === 'feed') return { kind: 'feed', providers: ['baidu', 'zhihu', 'bili'], limit: 5 }
  if (s.query === 'weather') return { kind: 'weather', city: '', limit: 5 }
  if (s.query === 'route') return { kind: 'route', way: 'bus' }
  if (s.query) return { kind: s.query }
  if (s.feed) return { kind: 'feed', providers: [s.feed], limit: 5 }
}

const aliases = rows
  .flatMap((s) => [s.name, ...(s.alias ?? [])].map((text) => ({ s, text })))
  .sort((a, b) => b.text.length - a.text.length)
const stopRequest =
  /^(?:请|帮我|Omni[，, ]*)?(?:记住|记下|记一下|我喜欢|以后我|我的偏好)|提醒我|别查|不要(?:用|查|看|搜|打开|访问|调用|获取|连接|上传)|先别|不需要|如何使用|怎么用|介绍一下|是什么|怎么接入|怎么设置|写一篇|写一段|例如|假设|开发一个|做一个.{0,10}(应用|程序|插件|软件)|API 接口/
const singular = (t: string) =>
  t.trim().replace(/^[，,、：:「“"《\s]+|[？?。！!，,、；;」”"》\s]+$/g, '')
const destinations = /([一-龥a-zA-Z0-9·]{1,23}?)(?:到|去|至|→|->)([一-龥a-zA-Z0-9·]{1,23})/
const commonTime =
  /(?:今天|今日|明天|明早|明日|后天|大后天|现在|今天早上|晚上|下午|上午|早上|每天|每个工作日|每天早上|每周[一二三四五六日]?|下周[一二三四五六日]?|周[一二三四五六日]|[一二三四五六七八九十\d]{1,3}点半?|\d{1,2}[:：]\d\d|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号])/g
const requestPrefix =
  /^(?:Omni|请你|请|麻烦|帮忙|能否|你|给我|帮我|替我|我想要|我想|我要|来个|看一下|看下|查一下|查下|查一查|看看|查查|搜索|查询|搜一下|查|找|搜|看|安排|从|用|在|规划一下|规划|做个|导航|路线|高德地图|高德|百度地图|腾讯地图|铁路|火车票|高铁票|车票|高铁|火车|坐|12306|[，,：:。！？? ])+/
const requestTail =
  /(?:怎么走|怎么坐车|怎么去|坐什么车|如何走|需要多久|要多久|的|坐公交|地铁|坐地铁|公交车|公共交通|公交|导航|换乘方案|开车|驾车|自驾|走路|步行|骑行|高铁|火车|车次|票价|车票|票|动车|出发|余票|还有票吗|的票|有哪些|还有|路线|线路|行程|查询|规划|一下|吧|呢|吗|[？?。！! ])+$/
const feedAsk =
  /(?:今天的新闻|今日新闻|最新新闻|热榜|热搜|热门|榜单|排行榜|热度榜|热闻|头条新闻|科技资讯|科技新闻|资讯简报|时事新闻|热点|即时新闻|今日要闻|国内简报|国内新闻|新闻简报)/
const searchVerb =
  /(?:搜索一下|百度一下|搜一下|搜一搜|搜搜|搜下|搜索|检索|搜|查一下|查一查|找一下|找找|查询|查查|查找|查|找|看看)/
export function requestService(input: string): Launch | undefined {
  const q = input
    .trim()
    .replace(
      /(?:[，,、。 ]*(?:先问我确认|先确认|等我确认|先问我|不要自动执行|先给我看|不要归档|不需要归档|不要创建待办|先不要执行)[，,。！! ]*)+/g,
      '',
    )
  if (!q || q.length > 1800 || stopRequest.test(q) || refusesAction(q) || goalLimits(q).noInternet)
    return
  const lower = q.toLowerCase()
  const found = aliases.find(({ text }) => lower.includes(text.toLowerCase()))
  const s = found?.s
  const bv = q.match(/\bBV[a-zA-Z0-9]{10}\b/)?.[0]
  if (
    bv &&
    (/bilibili|B站|B 站|哔哩哔哩|视频|简介|查看|读取|资料/i.test(q) || q === bv) &&
    !/字幕|转写|总结视频|全部内容|全文/.test(q)
  )
    return { id: 'bili', query: { kind: 'video', term: bv } }
  if (q.includes('://')) return
  if (s?.office && /窗口|本机|接管|写进|填入/.test(q)) return
  if (
    s?.bot &&
    /发给|推送|通知|群里|机器人|发送|群发|群消息|发个|发一/.test(q) &&
    !/接管|窗口|查看|读取|整理.*消息/.test(q)
  ) {
    const text = q.match(/[：:]\s*([\s\S]+)$/)?.[1]?.trim()
    return { id: s.id, draft: text ?? '' }
  }
  if (/(?:导入|导出).{0,6}(?:日历|日程|ics)|(?:日历|日程).{0,4}(?:导入|导出)/i.test(q))
    return { id: 'calendar' }
  if (
    /(?:高铁|车票|火车|动车|12306|地铁|公交|路线|导航|怎么走|怎么去|开车|步行|骑行|自驾|驾车|高德|百度地图|腾讯地图)/.test(
      q,
    ) &&
    !/(支付|下单|取消|退票|改签|预订|抢票|购买|机票|飞机|几点提醒|订票)/.test(q)
  ) {
    const rail = /高铁|火车|动车|12306/.test(q)
    const raw = q
      .replace(commonTime, '')
      .replace(/\s/g, '')
      .replace(requestPrefix, '')
      .replace(requestTail, '')
    const pair = destinations.exec(raw)
    if (pair) {
      const way = /驾车|自驾|开车/.test(q)
        ? 'car'
        : /步行|走路/.test(q)
          ? 'walk'
          : /骑行/.test(q)
            ? 'ride'
            : 'bus'
      const from = pair[1],
        to = pair[2]
      if (safeTerm(from) && safeTerm(to)) {
        if (rail)
          return { id: 'rail', query: { kind: 'rail', from, to, date: parseWhen(q).date || undefined } }
        return { id: 'route', query: { kind: 'route', from, to, way } }
      }
    }
    if (rail && (/查|搜|打开|看|余票/.test(q) || q === '12306'))
      return { id: 'rail', query: { kind: 'rail', date: parseWhen(q).date || undefined } }
    if (s?.query === 'place')
      return { id: s.id, query: { kind: 'place', term: singular(raw.replace(/^地点|^打开|^附近/, '')) } }
  }
  if (
    /天气|气温|要带伞吗|要下雨吗|会下雨吗|下不下雨/.test(q) &&
    !/好天气|天气真好|天气不错|天气不好|天气好冷|天气好热|天气好差|接口|代码|原理|为什么|用途|组件|天气变化|对比|邮件/.test(
      q,
    )
  ) {
    const offset = /大后天/.test(q) ? 3 : /后天/.test(q) ? 2 : /明天|明日/.test(q) ? 1 : 0
    const raw = q
      .replace(commonTime, '')
      .replace(
        /中国天气网|天气预报|天气|气温|要带伞吗|要下雨吗|下不下雨|会下雨吗|情况|怎样|如何|怎么样|多少度|多少|接下来|未来[一二三四五六七\d]天|最近|近几天|这几天|这里|那里|帮忙|推送|播报|报告|告诉我|每天|每日|提醒|并归档|定时|当地|的|[，,：:\s？。！!?]/g,
        '',
      )
      .replace(requestPrefix, '')
      .replace(requestTail, '')
    return {
      id: 'weather',
      query: { kind: 'weather', city: raw.length <= 14 ? raw : '', offset, limit: 7 },
    }
  }
  const providers = rows
    .filter((r) => r.feed && [r.name, ...(r.alias ?? [])].some((v) => lower.includes(v.toLowerCase())))
    .map((r) => r.feed!)
  if (
    (feedAsk.test(q) ||
      (providers.length &&
        /今日新闻|最新资讯|最新消息|今日资讯|最新新闻|今天的新闻|新闻速览|有什么新闻|看看.{0,8}新闻/.test(
          q,
        ))) &&
    !/分析报告|深度调研|研究|历史|过去|为什么|营销|策划|机制|原理|算法/.test(q)
  ) {
    if (s && !s.feed && s.id !== 'news' && !providers.length)
      return { id: s.id, term: feedAsk.exec(q)?.[0] }
    const sources = providers.length
      ? providers
      : /科技/.test(q)
        ? ['ithome', 'chinanews']
        : /(简报|汇总|热榜|热点|多平台|新闻)/.test(q)
          ? Object.keys(feedNames)
          : ['baidu']
    const term = q.match(/[「“《]([^」”》]+)[」”》]/)?.[1]
    return {
      id: 'news',
      query: {
        kind: 'feed',
        providers: sources,
        term,
        limit: Math.min(12, Number(q.match(/(?:前|要|看)\s*(\d{1,2})\s*条/)?.[1] || 5)),
      },
    }
  }
  if (!s || !found) return
  const i = lower.indexOf(found.text.toLowerCase())
  const after = q.slice(i + found.text.length)
  if (s.search) {
    const m = /搜索$|百度一下/.test(found.text) ? null : searchVerb.exec(after)
    const before = searchVerb.test(q.slice(0, i)) || /百度一下|搜索$/.test(found.text)
    if (m || before) {
      const tail = after.slice(m ? m.index + m[0].length : 0).replace(/^一下/, '')
      const term = singular(
        tail
          .split(/[，,。；;]/)[0]
          .replace(/(?:并|然后|再)(?:整理|生成|输出|保存|归档|发送|跟进).*$/, ''),
      )
      if (!term || safeTerm(term)) return { id: s.id, term }
    }
  }
  if (/打开|进入|连接|绑定|使用|接入|启动|访问|跳到|去一下/.test(q) || q === found.text)
    return { id: s.id }
}
export function makeServiceWork(d: DomesticQuery, goal: string, p: Profile): Work {
  const limits = goalLimits(goal)
  const follow =
    p.agenda && !limits.confirm && !limits.readOnly && /安排跟进|安排后续|列为待办|加入待办/.test(goal)
  return {
    mode: 'domestic',
    goal,
    domestic: d,
    model: p.model,
    effort: p.effort,
    builtin: true,
    readOnly: !follow,
    auto: follow,
    follow,
    archive: !limits.noArchive && /归档|保存到资料库|存到资料库/.test(goal),
    inChat: true,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    access: {
      browser: false,
      mail: false,
      agenda: follow,
      memory: false,
      web: ['feed', 'weather', 'video'].includes(d.kind),
      library: false,
      folder: false,
    },
  }
}
export function launchOption(launch: Launch, input = ''): StartOption {
  const trigger = input ? inferTrigger(input, 'domestic') : undefined
  return { mode: 'domestic', service: launch, goal: input, trigger, schedule: !!trigger, inChat: true }
}
export function executeService(launch: Launch, goal: string, profile: Profile): Work | undefined {
  const s = service(launch.id)
  if (
    !s ||
    refusesAction(goal) ||
    !profile.agent ||
    profile.initiative !== 'high' ||
    goalLimits(goal).confirm ||
    goalLimits(goal).noInternet ||
    inferTrigger(goal, 'domestic') ||
    privateTerms.test(goal) ||
    /先看|先别|先问|先给我看|草稿|给.{0,15}发|发给|转发|分享|下单|订单|订购|支付|订票|不要自动|登录|改期|删除|取消|消息|不要执行|每个|每周|定期|每天|每日|每晚|每早/.test(
      goal,
    )
  )
    return
  const d = launch.query
  if (d) {
    if (
      (d.kind === 'weather' && !d.city) ||
      (d.kind === 'rail' && (!d.from || !d.to)) ||
      (d.kind === 'place' && !d.term)
    )
      return
    return makeServiceWork(d, goal, profile)
  }
  if (s.search && launch.term && safeTerm(launch.term) && s.public) {
    const work = makeServiceWork({ kind: 'feed' }, goal, profile)
    return {
      ...work,
      mode: 'browse',
      domestic: undefined,
      startUrl: serviceAddress(s, launch.term),
      access: { ...work.access, browser: true, web: false },
    }
  }
}
export const todayInChina = (now = new Date()) => {
  const day = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
  return day || dateKey(addDays(now, 0))
}
