import type { Task, Row } from './types.ts'
export const pad = (n: number) => String(n).padStart(2, '0')
export const dateKey = (d = new Date()) =>
  d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
export function fromKey(key: string) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d, 12, 0, 0)
}
export function addDays(d: Date, n: number) {
  const x = new Date(d)
  x.setDate(d.getDate() + n)
  return x
}
export function clock(d = new Date()) {
  return pad(d.getHours()) + ':' + pad(d.getMinutes())
}
export const days = '日一二三四五六'
export function shortDate(date: string, base = new Date()) {
  if (!date) return '无日期'
  if (date === dateKey(base)) return '今天'
  if (date === dateKey(addDays(base, 1))) return '明天'
  if (date === dateKey(addDays(base, -1))) return '昨天'
  if (date === dateKey(addDays(base, 2))) return '后天'
  const d = fromKey(date)
  return (
    (d.getFullYear() !== base.getFullYear() ? d.getFullYear() + '年' : '') +
    (d.getMonth() + 1) +
    '月' +
    d.getDate() +
    '日'
  )
}
export function when(t: Pick<Task, 'time' | 'date'>, now = new Date()) {
  return [shortDate(t.date, now), t.time].filter(Boolean).join(' ')
}
export function overdue(t: Task, now = new Date()) {
  return (
    !t.done &&
    !!t.date &&
    (t.date < dateKey(now) || (t.date === dateKey(now) && !!t.time && t.time < clock(now)))
  )
}
export function orderTasks(a: Row<'task'>, b: Row<'task'>) {
  const x = a.data,
    y = b.data
  return (
    Number(x.done) - Number(y.done) ||
    (x.date || '9999').localeCompare(y.date || '9999') ||
    (x.time || '99').localeCompare(y.time || '99') ||
    Number(y.important) - Number(x.important) ||
    b.at - a.at
  )
}
export function greeting(date: Date) {
  const h = date.getHours()
  return h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好'
}
export function fullDate(d: Date) {
  return d.getMonth() + 1 + '月' + d.getDate() + '日 星期' + days[d.getDay()]
}
export function readableTime(d: Date, now = new Date()) {
  return shortDate(dateKey(d), now) + ' ' + clock(d)
}
export function localStamp(d: Date) {
  return (
    dateKey(d) +
    ' 星期' +
    days[d.getDay()] +
    ' ' +
    clock(d) +
    ' ' +
    Intl.DateTimeFormat().resolvedOptions().timeZone
  )
}

const digits = '零一二三四五六七八九'
function numeric(s: string): number {
  if (!s) return 0
  if (/^\d+$/.test(s)) return Number(s)
  const str = s.replace(/两/g, '二').replace(/〇/g, '零')
  if (str.includes('十')) {
    const [a, b] = str.split('十')
    return (a ? digits.indexOf(a) : 1) * 10 + (b ? digits.indexOf(b) : 0)
  }
  return Number([...str].map((ch) => digits.indexOf(ch)).join(''))
}
export interface ParsedWhen {
  date: string
  time: string
  rest: string
  unclear?: boolean
}
export function parseWhen(input: string, now = new Date()): ParsedWhen {
  let rest = input
    .trim()
    .replace(/[０-９]/g, (s) => String(s.charCodeAt(0) - 0xff10))
    .replaceAll('：', ':')
  rest = rest.replace(
    /过([零〇一二两三四五六七八九十\d半个]+(?:小时|分钟|天|周))(?=提醒|叫我|通知我)/,
    '$1后',
  )
  let day: Date | undefined
  let time = ''
  let unclear = false
  const relative = rest.match(
    /(?:再|过)?(?:([零〇一二两三四五六七八九十\d]{1,4})\s*(?:个)?\s*(半)?\s*(分钟|小时|天|周)(?:\s*([零〇一二两三四五六七八九十\d]{1,3})\s*分钟?)?|半(?:个)?小时|一刻钟)(?:以|之)?[后後]/,
  )
  if (relative) {
    const n = relative[1] ? numeric(relative[1]) : relative[0].includes('刻') ? 15 : 30
    if (!Number.isFinite(n) || n < 1 || n > 1800) unclear = true
    if (relative[3] === '天' || relative[3] === '周')
      day = addDays(now, n * (relative[3] === '周' ? 7 : 1))
    else {
      const minutes =
        relative[3] === '小时' ? n * 60 + (relative[2] ? 30 : 0) + numeric(relative[4] || '') : n
      day = new Date(now.getTime() + minutes * 60000)
      time = clock(day)
    }
    rest = rest.replace(relative[0], ' ')
  }
  const exact = rest.match(
    /(?<![.\d])(?:([12]\d{3})[.年/-])?(\d{1,2})[.月/-](\d{1,2})(?:日|号)?(?![\d.%％])/,
  )
  const dayWord = rest.match(/大后天|后天|明天|明日|今天|今日|今早|今晚|明早|明晚|昨晚|昨天|今晨|明晨/)
  const week = rest.match(/(下下|下|本|这)?(?:个)?(?:星期|周|礼拜)([日天一二三四五六末1-7])/)
  const dateOnly = rest.match(/(?:下个?月|这个?月|本月)?(\d{1,2})[号日]/)
  if (relative && (exact || dayWord || week || dateOnly)) unclear = true
  if (exact) {
    const month = Number(exact[2]) - 1,
      dom = Number(exact[3])
    day = new Date(exact[1] ? Number(exact[1]) : now.getFullYear(), month, dom, 12)
    if (!exact[1] && dateKey(day) < dateKey(now)) day = new Date(now.getFullYear() + 1, month, dom, 12)
    if (day.getMonth() !== month || day.getDate() !== dom) unclear = true
    rest = rest.replace(exact[0], ' ')
  } else if (dayWord) {
    const label = dayWord[0]
    const n = label.startsWith('昨')
      ? -1
      : label.startsWith('明')
        ? 1
        : label === '后天'
          ? 2
          : label === '大后天'
            ? 3
            : 0
    day = addDays(now, n)
    rest = rest.replace(label, /[早晨]$/.test(label) ? '早上' : label.endsWith('晚') ? '晚上' : ' ')
  } else if (week) {
    const to = '日天'.includes(week[2]) ? 7 : week[2] === '末' ? 6 : numeric(week[2])
    let delta = to - (now.getDay() || 7)
    if (week[1] === '下') delta += 7
    else if (week[1] === '下下') delta += 14
    else if (!week[1] && delta < 0) delta += 7
    day = addDays(now, delta)
    rest = rest.replace(week[0], ' ')
  } else if (dateOnly) {
    const dom = Number(dateOnly[1])
    let month = now.getMonth() + (dateOnly[0].startsWith('下') ? 1 : 0)
    day = new Date(now.getFullYear(), month, dom, 12)
    if (!dateOnly[0].includes('月') && dateKey(day) < dateKey(now)) {
      month++
      day = new Date(now.getFullYear(), month, dom, 12)
    }
    if (day.getDate() !== dom) unclear = true
    rest = rest.replace(dateOnly[0], ' ')
  }
  if (
    /明天|今天|后天|昨日|昨天|(?:星期|周|礼拜)[一二三四五六日天1-7末]|(?:\d{1,2})月\d{1,2}日/.test(rest)
  )
    unclear = true
  const tm = rest.match(
    /(凌晨|清晨|早上|早晨|上午|中午|午后|下午|傍晚|晚上|夜里|晚间|早|晚)?\s*([零〇一二两三四五六七八九十\d]{1,3})\s*(?::([0-9]{1,2})|(?:点钟?|时)(?:\s*(半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3})分?)?)/,
  )
  if (tm) {
    let h = numeric(tm[2])
    if (time || (!tm[1] && !tm[3] && h >= 1 && h <= 6)) unclear = true
    const minutes = tm[3] ?? tm[4] ?? ''
    const m =
      minutes === '半' ? 30 : minutes === '一刻' ? 15 : minutes === '三刻' ? 45 : numeric(minutes)
    if (tm[1] && /午后|下午|傍晚|晚|夜/.test(tm[1]) && h < 12) h += 12
    if (tm[1] === '中午' && h < 6) h += 12
    if (h === 12 && /凌晨|上午|早上|早晨/.test(tm[1] || '')) h = 0
    if (h < 0 || h > 23 || m < 0 || m > 59 || !Number.isFinite(h + m)) unclear = true
    else time = pad(h) + ':' + pad(m)
    if (!day) day = addDays(now, time <= clock(now) ? 1 : 0)
    rest = rest.replace(tm[0], ' ')
  } else if (day) {
    const vague = rest.match(/(凌晨|清晨|早上|早晨|上午|中午|午后|下午|傍晚|晚上|夜里|晚间)/)
    if (vague) unclear = true
  }
  if (
    day &&
    (dateKey(day) < dateKey(now) || (dateKey(day) === dateKey(now) && time && time <= clock(now)))
  )
    unclear = true
  if (/每(?:天|周|月|年|个)|工作日|隔天|每隔/.test(rest)) unclear = true
  const invalidDate =
    (exact && day && (day.getMonth() + 1 !== Number(exact[2]) || day.getDate() !== Number(exact[3]))) ||
    (!exact && dateOnly && day && day.getDate() !== Number(dateOnly[1]))
  return {
    date: day && !invalidDate ? dateKey(day) : '',
    time: invalidDate ? '' : time,
    rest: rest.trim().replace(/\s+/g, ' '),
    unclear,
  }
}
