import './usage.css'
import { useEffect, useState } from 'react'
import { ChevronDown, RefreshCw, Activity } from 'lucide-react'
import { agentCommand } from './api'
import { useApp } from './controller'
import { Icon, Spinner } from './ui'
import { addDays, dateKey, fromKey } from './time'

const empty = {
  chat: 0,
  agent: 0,
  search: 0,
  fetch: 0,
  builtin: 0,
  measured: 0,
  input: 0,
  output: 0,
  reasoning: 0,
  cached: 0,
  flash: 0,
  pro: 0,
}
type Counters = typeof empty
type Snapshot = { today: string; days: Record<string, Counters>; lifetime: Counters }
type Period = 'day' | 'week' | 'month' | '30days' | 'total'
const periods: Record<Period, string> = {
  day: '今天',
  week: '近 7 天',
  month: '本月',
  '30days': '近 30 天',
  total: '累计',
}
const tokens = (n: Counters) => n.input + n.output
const number = (n: number) => n.toLocaleString('zh-CN')
const sum = (a: Counters, b: Counters) => {
  const out = { ...a }
  for (const k of Object.keys(a) as (keyof Counters)[]) out[k] += b[k] || 0
  return out
}
const shortDate = (day: string) => day.slice(5).replace('-', '/')

function UsageChart({
  data,
  now,
  period,
}: {
  data: { day: string; value: Counters }[]
  now: string
  period: Period
}) {
  const [selected, setSelected] = useState('')
  const point = data.find((x) => x.day === selected)
  const maximum = Math.max(1, ...data.map((x) => tokens(x.value)))
  const say = (day: string, value: Counters) =>
    shortDate(day) + ' · 输入 ' + number(value.input) + ' · 输出 ' + number(value.output)
  return (
    <div className="meter-chart">
      <div className="meter-legend">
        {point ? (
          say(point.day, point.value)
        ) : (
          <>
            <span>
              <i />
              输入
            </span>
            <span>
              <i />
              输出
            </span>
            <span>{period === 'total' ? '近 30 天' : '每日用量'}</span>
          </>
        )}
      </div>
      <div
        className="meter-plot"
        role="group"
        aria-label="每日 Token 用量"
        onMouseLeave={() => setSelected('')}
      >
        {data.map(({ day, value }) => (
          <button
            type="button"
            key={day}
            title={say(day, value)}
            aria-label={say(day, value)}
            aria-pressed={selected === day}
            onMouseEnter={() => setSelected(day)}
            onFocus={() => setSelected(day)}
            onClick={() => setSelected(day)}
            onBlur={() => setSelected('')}
          >
            {value.output > 0 && (
              <span className="meter-out" style={{ height: (value.output / maximum) * 100 + '%' }} />
            )}
            {value.input > 0 && (
              <span className="meter-in" style={{ height: (value.input / maximum) * 100 + '%' }} />
            )}
            {!tokens(value) && <span className="meter-zero" />}
          </button>
        ))}
      </div>
      <div className="spread">
        <span>{shortDate(data[0].day)}</span>
        <span>{shortDate(now)}</span>
      </div>
    </div>
  )
}

function Detail({ report, period }: { report: Snapshot; period: Period }) {
  const now = fromKey(report.today)
  const count = { day: 1, week: 7, month: now.getDate(), '30days': 30, total: 30 }[period]
  const data = Array.from({ length: count }, (_, i) => {
    const day = dateKey(addDays(now, i + 1 - count))
    return { day, value: report.days[day] ?? empty }
  })
  const total = period === 'total' ? report.lifetime : data.reduce((a, d) => sum(a, d.value), empty)
  const requests = total.chat + total.agent
  const unmeasured = requests - total.measured
  return (
    <>
      <section className="pref-section">
        <div className="meter-head">
          <div>
            <p>Token 总用量</p>
            <strong>{number(tokens(total))}</strong>
          </div>
          <div>
            <p>模型请求</p>
            <strong>
              {number(requests)} <small>次</small>
            </strong>
          </div>
        </div>
        {data.length > 1 && <UsageChart key={period} data={data} now={report.today} period={period} />}
        <div className="meter-split">
          <div>
            <span>输入 Token</span>
            <strong>{number(total.input)}</strong>
            <small>
              其中缓存命中 {number(total.cached)}
              {total.input > 0 ? ' · ' + ((total.cached / total.input) * 100).toFixed(1) + '%' : ''}
            </small>
          </div>
          <div>
            <span>输出 Token</span>
            <strong>{number(total.output)}</strong>
            <small>其中推理 {number(total.reasoning)}</small>
          </div>
        </div>
        {unmeasured > 0 && (
          <p className="subtext meter-missing">
            有 {number(unmeasured)} 次请求未返回用量，仅计入请求次数。
          </p>
        )}
        {!requests && (
          <p className="subtext">这段时间没有发起模型请求。内置任务不会消耗 DeepSeek Token。</p>
        )}
      </section>
      <section className="pref-section meter-lines">
        <h3>按模型</h3>
        <div className="spread">
          <span>DeepSeek Flash</span>
          <strong>{number(total.flash)} Token</strong>
        </div>
        <div className="spread">
          <span>DeepSeek V4 Pro</span>
          <strong>{number(total.pro)} Token</strong>
        </div>
      </section>
      <section className="pref-section meter-lines">
        <h3>按用途</h3>
        {(
          [
            ['对话请求', total.chat],
            ['智能任务请求', total.agent],
            ['联网检索', total.search],
            ['网页读取接口', total.fetch],
            ['完成的内置任务', total.builtin],
          ] as const
        ).map(([label, n]) => (
          <div className="spread" key={label}>
            <span>{label}</span>
            <strong>{number(n)} 次</strong>
          </div>
        ))}
      </section>
    </>
  )
}
export function Usage() {
  const { w } = useApp()
  const paired = !!w.status?.sync.address
  const [remote, setRemote] = useState(paired && w.status?.key === 'remote')
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [period, setPeriod] = useState<Period>('week')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, reload] = useState(0)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    void agentCommand<Snapshot>({ action: 'usage', zone }, remote)
      .then((result) => {
        if (alive) setSnapshot(result)
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : '暂时无法读取用量')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [remote, revision, zone])
  return (
    <div className="pref-body usage-body">
      <div className="spread meter-title">
        <h3>
          <Activity size={18} />
          用量
        </h3>
        <div className="row-buttons tight">
          {paired && (
            <select
              aria-label="统计设备"
              value={remote ? 'remote' : 'local'}
              onChange={(e) => {
                setSnapshot(undefined)
                setRemote(e.target.value === 'remote')
              }}
            >
              <option value="local">本机</option>
              <option value="remote">Linux</option>
            </select>
          )}
          <label className="meter-range">
            <select
              aria-label="统计周期"
              value={period}
              onChange={(e) => setPeriod(e.target.value as Period)}
            >
              {Object.entries(periods).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <ChevronDown size={13} />
          </label>
          <Icon label="刷新用量" disabled={loading} onClick={() => reload((n) => n + 1)}>
            {loading ? <Spinner /> : <RefreshCw size={16} />}
          </Icon>
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {snapshot && <Detail report={snapshot} period={period} />}
      <p className="subtext">
        按 {zone} 的自然日统计，从启用此版本起记录。用量来自 DeepSeek 返回的 Token
        数，费用以官方账单为准。{paired ? '由 Linux 代发的请求只记在 Linux。' : ''}
        仅保留合计和近期统计，不记录密钥或对话正文。
      </p>
    </div>
  )
}
