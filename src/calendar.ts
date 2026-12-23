import { blankTask, type Task } from './types'
import { clock, dateKey } from './time'

function eventWhen(property: string, raw: string) {
  const val = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(raw.trim())
  if (!val) return
  const date = val[1] + '-' + val[2] + '-' + val[3]
  const at = val[4] ? val[4] + ':' + val[5] : ''
  const utc = new Date(date + 'T' + (at || '00:00') + ':00Z')
  if (
    !Number.isFinite(utc.valueOf()) ||
    utc.toISOString().slice(0, 10) !== date ||
    +val[4] > 23 ||
    +val[5] > 59
  )
    return
  if (!at) return { date, time: '' }
  const zone = /;TZID="?([^";:]+)"?/i.exec(property)?.[1]
  if (!val[7] && !zone) return { date, time: at }
  let when = utc
  if (zone && !val[7]) {
    try {
      const tz = ['China Standard Time', 'Beijing Standard Time', 'Asia/Chongqing'].includes(zone)
        ? 'Asia/Shanghai'
        : zone
      const fmt = new Intl.DateTimeFormat('sv-SE', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
      for (let i = 0; i < 3; i++) {
        const local = fmt.format(when)
        if (local === date + ' ' + at) break
        when = new Date(when.getTime() + utc.getTime() - Date.parse(local.replace(' ', 'T') + ':00Z'))
      }
      if (!Number.isFinite(when.valueOf()) || fmt.format(when) !== date + ' ' + at) return
    } catch {
      return
    }
  }
  return { date: dateKey(when), time: clock(when) }
}
const unescapeText = (s: string) =>
  s.replace(/\\([nN,;\\])/g, (_, v: string) => (v.toLowerCase() === 'n' ? '\n' : v)).trim()
const key = (t: Task) => JSON.stringify([t.date, t.time, t.text])
export function calendarPreview(text: string, existing: Task[]) {
  if (text.length > 2_000_000 || !/BEGIN:VCALENDAR/i.test(text))
    throw Error('请使用 2 MB 内的 ICS 日历文件。')
  const seen = new Set(existing.map(key))
  const draft: Task[] = []
  let omitted = 0,
    duplicates = 0
  const raw = text.replace(/\r?\n[ \t]/g, '')
  const events = raw.split(/(?:^|\n)BEGIN:VEVENT\s*\r?\n/i).slice(1)
  if (events.length > 3000) throw Error('文件里的事件较多，请按日期分批导入。')
  for (const block of events) {
    const end = block.search(/(?:^|\n)END:VEVENT\b/i)
    if (end < 0) {
      omitted++
      continue
    }
    const rows = block
      .slice(0, end)
      .replace(/BEGIN:VALARM[\s\S]*?END:VALARM/gi, '')
      .split(/\r?\n/)
    const fields = new Map<string, { name: string; value: string }>()
    for (const row of rows) {
      const i = row.indexOf(':')
      if (i < 1) continue
      const name = row.slice(0, i)
      fields.set(name.split(';')[0].toUpperCase(), { name, value: row.slice(i + 1) })
    }
    const field = (k: string) => unescapeText(fields.get(k)?.value ?? '')
    const start = fields.get('DTSTART')
    const when = start && eventWhen(start.name, start.value)
    const title = field('SUMMARY')
    if (
      !title ||
      title.length > 1000 ||
      !when ||
      fields.has('RRULE') ||
      fields.has('RDATE') ||
      fields.has('RECURRENCE-ID') ||
      field('STATUS').toUpperCase() === 'CANCELLED' ||
      draft.length >= 100
    ) {
      omitted++
      continue
    }
    const note = [field('LOCATION'), field('DESCRIPTION')].filter(Boolean).join('\n').slice(0, 4000)
    const task = { ...blankTask, ...when, text: title, note }
    if (seen.has(key(task))) {
      duplicates++
      continue
    }
    seen.add(key(task))
    draft.push(task)
  }
  return { draft, omitted, duplicates }
}
