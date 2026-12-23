import type { JobSummary } from './engine'
import type { Message, Profile, Row } from './types'
import { clip } from './types'
import { dateKey, clock, greeting, orderTasks } from './time'

export type CheckIn = {
  key: string
  at: number
  lines: string[]
  askName?: boolean
  action?: { label: string; kind: 'task' | 'job'; id: string }
}

// Only surface a genuine change. An ongoing conversation gets no repeated
// welcome, and raw documents or email bodies never become greetings.
export function checkIn(
  now: Date,
  profile: Profile,
  tasks: Row<'task'>[],
  jobs: JobSummary[],
  last?: Message,
): CheckIn | null {
  const today = dateKey(now)
  const first = !last
  const newDay = first || dateKey(new Date(last.at)) < today
  const name = profile.nickname.trim()
  const salutation = (name ? name + '，' : '') + greeting(now)
  const hello = (s: string) => (newDay ? [salutation + '。', s] : [s])
  const proactive =
    profile.agent && profile.initiative !== 'quiet' && now.getHours() >= 8 && now.getHours() < 22
  if ((!proactive && !first) || (last?.notice && !newDay)) return null
  const waiting =
    proactive &&
    jobs.find((j) => !j.inChat && j.status === 'waiting' && (first || newDay || j.updated > last.at))
  if (waiting) {
    return {
      key: waiting.id + waiting.updated,
      at: now.getTime(),
      lines: hello(
        waiting.handoff
          ? '「' + clip(waiting.goal, 42) + '」的网页还在你手里。准备好后，交给我就能继续。'
          : '「' + clip(waiting.goal, 42) + '」做到需要你确认的地方了。',
      ),
      action: { kind: 'job', id: waiting.id, label: waiting.handoff ? '回到网页' : '看一下' },
    }
  }
  const delivered =
    proactive &&
    jobs.find(
      (j) =>
        !j.inChat &&
        j.schedule &&
        j.unread &&
        j.status === 'done' &&
        j.mode !== 'reminder' &&
        (first || j.updated > last.at),
    )
  if (delivered) {
    const text =
      delivered.mode === 'brief'
        ? '今天的简报整理好了。'
        : delivered.mode === 'review'
          ? '这周的复盘整理好了。'
          : '你交代的「' + clip(delivered.goal, 44) + '」已经完成了。'
    return {
      key: delivered.id + delivered.updated,
      at: now.getTime(),
      lines: hello(text),
      action: { kind: 'job', id: delivered.id, label: '查看结果' },
    }
  }
  if (!newDay) return null
  if (proactive && profile.agenda && (profile.initiative === 'high' || first)) {
    const active = tasks.filter((t) => !t.data.done).sort(orderTasks)
    const remaining = active.filter((t) => t.data.date === today)
    const next = remaining.find((t) => t.data.time && t.data.time >= clock(now))
    const overdue = active.filter(
      (t) =>
        t.data.date &&
        (t.data.date < today || (t.data.date === today && t.data.time && t.data.time < clock(now))),
    )
    const focus = next || overdue[0] || remaining[0] || active.find((t) => t.data.important)
    if (focus) {
      const title = '「' + clip(focus.data.text, 60) + '」'
      const text = next
        ? '今天 ' +
          focus.data.time +
          ' 有' +
          title +
          '。' +
          (remaining.length > 1 ? '还有 ' + (remaining.length - 1) + ' 件事没做完。' : '')
        : overdue.length
          ? title + '已经到期了。需要改个时间吗？'
          : focus.data.date === today
            ? '今天还有' + title + '要处理。'
            : '你标了重要的' + title + '还没有完成。'
      return {
        key: today + focus.id + focus.version,
        at: now.getTime(),
        lines: hello(text),
        action: { kind: 'task', id: focus.id, label: !next && overdue.length ? '调整时间' : '查看安排' },
      }
    }
  }
  if (!first) return null
  if (!name && profile.memory && profile.autoMemory)
    return {
      key: 'welcome',
      at: now.getTime(),
      lines: [greeting(now) + '，我是' + profile.name + '。', '以后怎么称呼你比较好？'],
      askName: true,
    }
  return { key: 'welcome', at: now.getTime(), lines: [salutation + '。', '有什么事想让我替你记着？'] }
}

// A short reply can supply a name only immediately after the name question.
// Later exchanges need explicit wording. Never treat a command as a nickname.
export function preferredName(text: string, answering: boolean) {
  const reply = text
    .trim()
    .replace(/[。！!]+$/g, '')
    .trim()
  const explicit =
    /^(?:Omni[，, ]*)?(?:以后|平时|今后)?(?:你可以|你就|请你|请|就|你)?(?:叫我|喊我|称呼我为?|我叫|我的名字是|我的昵称是)\s*(.+?)(?:就好[了]?|就行了?|吧)?$/.exec(
      reply,
    )
  if (
    !explicit &&
    (!answering ||
      passName(reply) ||
      /^(?:别|先别|以后|今后|往后|先跳过|下次|不方便|还没|不知道|保密|不说|没想好|无所谓|都行|随你|不需要|不告诉|稍后|等会|等下|个人公司|我的团队|灵核|工作空间)/.test(
        reply,
      ))
  )
    return
  const name = (explicit?.[1] ?? reply).trim()
  if (!/^[\p{Script=Han}a-zA-Z][\p{Script=Han}a-zA-Z ·.-]{0,19}$/u.test(name)) return
  if (
    /^(?:不用|不想|不必|不要|不了|不叫|暂时|随便|随意|跳过|算了|先不|好的|好呀|好吧|谢谢|哈哈|可以|没有|嗯|你好|嗨|早上好|下午好|晚上好|在吗|在不在|Omni|你|我|怎么|什么|是|来|请|帮|查|看|听|读|写|提醒|记住|记下|发|搜|打开|新建|生成|上传|运行|总结|整理|安排|设置|解释|给|说|做|介绍|起床|开会|吃饭|上班|下班|睡觉|买|去|问|你好|测试|hi$|hello$|hey$|no$|ok$|yes$|help$|skip$|test$|thanks$|deepseek$)/i.test(
      name,
    )
  )
    return
  if (
    /滴滴|打车|网约车|接入|连接|管理|飞猪|抖音|微博|小红书|豆瓣|钉钉|快手|高德|企微|WPS|QQ|MCP|百度|地图|高铁|铁路|火车|地铁|公交|知乎|哔哩|淘宝|小红书|携程|美团|飞书|钉钉|文档|日历|天气|气温|热搜|热榜|简报|周报|日报|复盘|新闻|调研|资料|网页|浏览器|分析|网站|翻译|聊天|查询|天气|时间|消息|日程|待办|邮箱|微信|任务|提醒|验证码|密码|授权码|密钥|接口|明天|今天|下周|早上|下午|晚上|点钟|几点|告诉|喜欢|记忆|吗$|呢$|可以不|[Tt]oken|[Pp]assword|[Ss]ecret|sk-/i.test(
      name,
    )
  )
    return
  if (!explicit && !/^(?:[\p{Script=Han}]{2,4}|[a-zA-Z]{2,12}(?: [a-zA-Z]{2,12})?)$/u.test(name)) return
  return name
}

export const passName = (s: string) =>
  /^(?:先)?(?:跳过|不用了?|不用称呼|不必了?|不想说|暂时不用|先不说|(?:别|不要|不用|不必|不需要)(?:叫|喊|称呼)我?|不方便|保密|没想好|不说|下次再说|都行|随你|随便|随意|算了|skip)[吧。！!]*$/i.test(
    s.trim(),
  )
