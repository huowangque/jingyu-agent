import { ServiceSymbol } from './ServiceSymbol'
import { useState } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronRight,
  Clock3,
  Compass,
  FileInput,
  Globe,
  Monitor,
  Search,
  Send,
  Plug,
} from 'lucide-react'
import { useApp } from './controller'
import { Dialog, Field, SafeLink, Spinner, Switch } from './ui'
import {
  services,
  categories,
  feedNames,
  initialQuery,
  launchOption,
  makeServiceWork,
  service,
  serviceAddress,
  todayInChina,
  safeTerm,
  type Category,
  type DomesticQuery,
} from './services'
import { type StartOption, type Routine } from './engine'
import { dateKey, addDays, days } from './time'
import { goalLimits } from './intent'
import { GroupRobot } from './GroupRobot'
import { CalendarExchange } from './CalendarExchange'
import './domestic.css'

export function ServicePanel() {
  const c = useApp()
  const [category, setCategory] = useState<Category | '常用'>('常用')
  const [term, setTerm] = useState('')
  const common = [
    'news',
    'weather',
    'rail',
    'amap',
    'feishu',
    'dingtalk',
    'wecom',
    'calendar',
    'baidu',
    'bili',
    'red',
    'jd',
  ]
  const norm = (s: string) => s.replace(/\s/g, '').toLowerCase()
  const q = norm(term)
  const shown = q
    ? services.filter((s) =>
        norm([s.name, s.alias?.join(''), s.desc, s.group, s.id].join(' ')).includes(q),
      )
    : category === '常用'
      ? common.map((id) => service(id)!)
      : services.filter((s) => s.group === category)
  return (
    <div className="cn-panel">
      <div className="cn-tools">
        <div className="cn-cats" role="group" aria-label="服务分类">
          {(['常用', ...categories] as const).map((k) => (
            <button
              key={k}
              aria-pressed={!q && category === k}
              onClick={() => {
                setTerm('')
                setCategory(k)
              }}
            >
              {k}
            </button>
          ))}
        </div>
        <label className="cn-search">
          <Search size={16} />
          <input
            type="search"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="搜索服务"
            aria-label="搜索国内服务"
          />
        </label>
      </div>
      {shown.length > 0 ? (
        <div className="cn-grid">
          {shown.map((s) => (
            <button
              key={s.id}
              className="cn-service"
              onClick={() => c.openAgent(launchOption({ id: s.id }))}
            >
              <ServiceSymbol id={s.id} color={s.color} />
              <span>
                <strong>{s.name}</strong>
                <small>{s.desc}</small>
              </span>
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
      ) : (
        <div className="cn-empty">没有匹配的服务，试试平台名或分类。</div>
      )}
      <div className="cn-tips">
        <span>也可以直接在对话里交代</span>
        {[
          '看看知乎和 B 站热榜，归档到资料库',
          '查明天北京南到上海虹桥的高铁',
          '在小红书搜杭州周末徒步',
        ].map((t) => (
          <button
            key={t}
            onClick={() => {
              c.talk()
              c.setDraft(t)
            }}
          >
            {t}
            <ArrowUpRight size={14} />
          </button>
        ))}
      </div>
      <p className="subtext">
        公开查询无需登录。群机器人需单独连接。标有“入口”的服务会打开官网，账号登录、下单和付款由你操作。
      </p>
    </div>
  )
}

const labels = {
  feed: '资讯简报',
  rail: '铁路 12306',
  place: '地点查询',
  route: '路线规划',
  weather: '天气预报',
  video: '视频资料',
}
function queryGoal(q: DomesticQuery) {
  switch (q.kind) {
    case 'feed':
      return (
        '整理' +
        q.providers?.map((k) => feedNames[k]).join('、') +
        '的公开条目' +
        (q.term ? '，筛选「' + q.term + '」' : '')
      )
    case 'weather':
      return (
        '查' +
        (q.offset === 1 ? '明天' : q.offset === 2 ? '后天' : q.offset === 3 ? '大后天' : '今天') +
        q.city +
        '的天气'
      )
    case 'rail':
      return '查 ' + (q.date || todayInChina()) + ' ' + q.from + ' 到 ' + q.to + ' 的车次'
    case 'route':
      return (
        '准备从' +
        q.from +
        '到' +
        q.to +
        '的' +
        { bus: '公交', ride: '骑行', car: '驾车', walk: '步行' }[q.way || 'bus'] +
        '路线'
      )
    case 'place':
      return '查找' + (q.city ?? '') + ' ' + q.term
    case 'video':
      return '查看 B 站视频 ' + q.term + ' 的公开资料'
  }
}
function forKind(k: DomesticQuery['kind']) {
  return service(
    { feed: 'news', place: 'amap', route: 'route', weather: 'weather', rail: 'rail', video: 'bili' }[k],
  )!
}
export function DomesticDialog({ option }: { option: StartOption }) {
  const c = useApp()
  const { ag } = c
  const original = option.routine
  const work = original?.work ?? option.preset
  const launch = option.service
  const s =
    (launch && service(launch.id)) || (work?.domestic && forKind(work.domestic.kind)) || service('news')!
  const prompt = option.goal ?? ''
  const limits = goalLimits(prompt)
  const initial = work?.domestic ?? launch?.query ?? initialQuery(s)
  const [term, setTerm] = useState(launch?.term ?? '')
  const [d, setD] = useState<DomesticQuery>(initial ?? { kind: 'feed', providers: [] })
  const [mode, setMode] = useState<'query' | 'site' | 'robot' | 'calendar'>(
    s.bot
      ? 'robot'
      : s.id === 'calendar'
        ? 'calendar'
        : initial && launch?.term === undefined
          ? 'query'
          : 'site',
  )
  const [archive, setArchive] = useState(
    work?.archive ?? (!limits.noArchive && /归档|保存到资料库/.test(prompt)),
  )
  const [follow, setFollow] = useState(
    work?.follow ?? (!limits.readOnly && c.profile.agenda && /安排跟进|添加待办/.test(prompt)),
  )
  const [repeat, setRepeat] = useState(!!original || !!option.schedule)
  const [cadence, setCadence] = useState<Routine['cadence']>(
    original?.cadence ?? option.trigger?.cadence ?? 'daily',
  )
  const [at, setAt] = useState(original?.time ?? option.trigger?.time ?? '08:30')
  const [weekday, setWeekday] = useState(original?.weekday ?? option.trigger?.weekday ?? 1)
  const [once, setOnce] = useState(
    original?.date || option.trigger?.date || dateKey(addDays(new Date(), 1)),
  )
  const [error, setError] = useState('')
  const update = (patch: Partial<DomesticQuery>) => {
    setError('')
    setD({ ...d, ...patch })
  }
  const close = () => ag.setForm(null)
  const url = !s.search || !term || safeTerm(term) ? serviceAddress(s, term) : undefined
  const supportsRepeat = d.kind === 'weather' || d.kind === 'feed'
  const scheduled = supportsRepeat && repeat
  const changeQuery = (next: DomesticQuery) => {
    setD(next)
    setMode('query')
    setError('')
  }
  const run = async () => {
    setError('')
    const q = { ...d }
    if (q.kind === 'rail' && !q.date) q.date = todayInChina()
    if (q.kind === 'video' && q.term) q.term = q.term.match(/BV[a-zA-Z0-9]{10}/)?.[0] ?? q.term
    const need =
      q.kind === 'rail' || q.kind === 'route'
        ? [q.from, q.to]
        : q.kind === 'weather'
          ? [q.city]
          : q.kind === 'feed'
            ? []
            : [q.term]
    if (need.some((t) => !t?.trim())) {
      setError('请补充查询信息')
      return
    }
    if ([q.city, q.term, q.from, q.to].some((t) => t && !safeTerm(t))) {
      setError('只填写简短的公开关键词或地名，不要包含密钥、手机号或私人信息。')
      return
    }
    if (q.kind === 'feed' && !q.providers?.length) {
      setError('至少选择一个公开来源')
      return
    }
    const goal = prompt && JSON.stringify(d) === JSON.stringify(initial) ? prompt : queryGoal(q)
    const request = makeServiceWork(q, goal, c.profile)
    request.archive = archive && !limits.noArchive
    request.follow = follow && c.profile.agenda && !limits.readOnly && !limits.confirm
    request.access.agenda = request.follow
    request.auto = request.follow
    request.readOnly = !request.follow
    if (scheduled) {
      request.inChat = false
      const routine: Routine = {
        id: original?.id ?? '',
        work: request,
        cadence,
        time: at,
        weekday,
        date: once,
        enabled: true,
        next: 0,
        last: 0,
      }
      await ag.execute({ action: 'schedule', routine }, () => {
        c.jobs(true)
        if (prompt && c.draft.trim() === prompt) c.setDraft('')
        c.toast('已保存定时查询')
      })
    } else await c.runJob({ action: 'start', work: request })
  }
  const siteJob = () => {
    if (!url) return
    const goal = term
      ? '在' + s.name + '搜索「' + term + '」，提取可核对的公开网页内容。'
      : '读取' + s.name + '的公开页面。'
    c.openAgent({ mode: 'browse', startUrl: url, goal: prompt || goal, inChat: true })
  }
  const mcpId: Record<string, string> = {
    didi: 'didi',
    meituan: 'meituan',
    amap: 'amap',
    bdmap: 'baidu-map',
    qqmap: 'tencent-map',
    feishu: 'feishu',
    dingtalk: 'dingtalk',
    wecom: 'wecom',
    wps: 'wps',
    docs: 'tencent-docs',
    meeting: 'tencent-meeting',
    yuque: 'yuque',
    pan: 'baidu-netdisk',
    zhihu: 'zhihu',
    qcc: 'qcc',
    tianyan: 'tianyancha',
    taobao: 'taobao',
    gitee: 'gitee',
    baidu: 'baidu-search',
    baike: 'baidu-baike',
  }
  const siteControls = (
    <div className="cn-route">
      {mcpId[s.id] && (
        <button
          className="cn-item"
          onClick={() => {
            close()
            c.settings('connections', mcpId[s.id])
          }}
        >
          <Plug />
          {ag.board.connections?.some((v) => v.id === mcpId[s.id]) ? '管理' : '接入'}
          {s.id === 'meituan' ? '美团商家' : s.name} MCP
          <ChevronRight />
        </button>
      )}
      {s.search && (
        <Field name="站内关键词">
          <input
            autoComplete="off"
            value={term}
            maxLength={100}
            placeholder={'在' + s.name + '搜索'}
            onChange={(e) => setTerm(e.target.value)}
          />
        </Field>
      )}
      {url ? (
        <>
          <div className="cn-visit">
            <span>{new URL(url).hostname}</span>
            <SafeLink href={url}>
              在原站打开 <ArrowUpRight size={14} />
            </SafeLink>
          </div>
          <div className="row-buttons">
            <button className="soft-blue small" onClick={() => c.visitPage(url)}>
              <Globe />
              在灵核中打开
            </button>
            <button className="subtle small" onClick={siteJob}>
              交给{c.w.profile.name}阅读
            </button>
          </div>
        </>
      ) : (
        s.search && <p className="error">请只使用公开关键词，不要输入私人信息。</p>
      )}
      {s.group === '办公' && (
        <>
          <button
            className="cn-item"
            onClick={() =>
              c.openAgent({
                mode: 'digest',
                inChat: true,
                goal: '阅读我提供的文档，整理结论和待办，生成报告。',
              })
            }
          >
            <FileInput />
            整理文件或粘贴内容
            <ChevronRight />
          </button>
          {s.office && (
            <button className="cn-item" onClick={() => c.openSoftware({ app: 'office' })}>
              <Monitor />
              选择 Windows 窗口
              <ChevronRight />
            </button>
          )}
          <p className="subtext">可处理导出的文档或选定的桌面窗口，不会自动读取网盘和协作空间。</p>
        </>
      )}
      {url && (
        <p className="subtext">
          这里只读取公开内容，无法获取原站的账号状态。遇到登录、验证码或交易时，请在原站继续。
        </p>
      )}
    </div>
  )
  if (mode === 'calendar') return <CalendarExchange close={close} />
  if (mode === 'robot' && s.bot)
    return (
      <GroupRobot
        service={s}
        kind={s.bot}
        draft={launch?.draft ?? ''}
        close={close}
        more={() => setMode('site')}
      />
    )
  return (
    <Dialog
      title={mode === 'query' ? labels[d.kind] : s.name}
      icon={Compass}
      className="domestic-dialog"
      close={close}
      footer={
        mode === 'query' ? (
          <>
            <button className="subtle" onClick={close}>
              取消
            </button>
            <button className="primary" disabled={ag.pending} onClick={() => void run()}>
              {ag.pending ? <Spinner /> : scheduled ? <Clock3 /> : <Send />}
              {scheduled ? '保存定时查询' : '交给' + c.w.profile.name}
            </button>
          </>
        ) : (
          <button className="subtle" onClick={close}>
            完成
          </button>
        )
      }
    >
      {!original &&
        !work?.domestic &&
        ((!!s.search && !!initial) || s.id === 'bili' || s.query === 'place' || s.bot) && (
          <div className="cn-cats cn-modes">
            {s.bot && <button onClick={() => setMode('robot')}>群消息</button>}
            {s.feed && (
              <button
                aria-pressed={mode === 'query' && d.kind === 'feed'}
                onClick={() => changeQuery(initialQuery(s)!)}
              >
                公开榜单
              </button>
            )}
            {s.id === 'bili' && (
              <button
                aria-pressed={mode === 'query' && d.kind === 'video'}
                onClick={() => changeQuery({ kind: 'video' })}
              >
                视频资料
              </button>
            )}
            {s.query === 'place' && (
              <>
                <button
                  aria-pressed={mode === 'query' && d.kind === 'place'}
                  onClick={() => changeQuery({ kind: 'place' })}
                >
                  查地点
                </button>
                <button
                  aria-pressed={mode === 'query' && d.kind === 'route'}
                  onClick={() => changeQuery({ kind: 'route', way: 'bus' })}
                >
                  查路线
                </button>
              </>
            )}
            <button aria-pressed={mode === 'site'} onClick={() => setMode('site')}>
              {s.search ? '站内搜索' : s.bot ? '桌面与官网' : '官网'}
            </button>
          </div>
        )}
      {mode === 'site' ? (
        siteControls
      ) : (
        <div className="cn-route">
          {d.kind === 'feed' && (
            <>
              <div className="cn-feeds">
                {Object.entries(feedNames).map(([id, name]) => {
                  const chosen = d.providers?.includes(id)
                  return (
                    <button
                      key={id}
                      aria-pressed={!!chosen}
                      onClick={() =>
                        update({
                          providers: chosen
                            ? d.providers?.filter((k) => k !== id)
                            : [...(d.providers ?? []), id],
                        })
                      }
                    >
                      {chosen ? <Check /> : <span />}
                      {name}
                    </button>
                  )
                })}
              </div>
              <div className="cn-pair">
                <Field name="筛选榜单（可选）">
                  <input
                    placeholder="仅保留含关键词的条目"
                    value={d.term ?? ''}
                    onChange={(e) => update({ term: e.target.value })}
                  />
                </Field>
                <Field name="每个平台最多">
                  <select
                    value={d.limit ?? 5}
                    onChange={(e) => update({ limit: Number(e.target.value) })}
                  >
                    {Array.from({ length: 12 }, (_, i) => (
                      <option value={i + 1} key={i}>
                        {i + 1} 条
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <p className="subtext">
                会并行读取选中平台的公开榜单或新闻标题。关键词仅在返回结果里筛选，不会发送给平台。
              </p>
            </>
          )}
          {d.kind === 'video' && (
            <Field name="B 站视频 BV 号" note="获取公开简介、作者、时长和发布日期。">
              <input
                value={d.term ?? ''}
                onChange={(e) => update({ term: e.target.value })}
                placeholder="BV 号或含 BV 号的视频链接"
              />
            </Field>
          )}
          {(d.kind === 'weather' || d.kind === 'place' || d.kind === 'route') && (
            <Field name={d.kind === 'weather' ? '预报城市或区县' : '所在城市（可选）'}>
              <input
                autoFocus
                value={d.city ?? ''}
                placeholder="例如 杭州"
                maxLength={30}
                onChange={(e) => update({ city: e.target.value })}
              />
            </Field>
          )}
          {d.kind === 'weather' && (
            <Field name="从哪天开始" note="使用中国天气网的预报，日期按北京时间。">
              <select value={d.offset ?? 0} onChange={(e) => update({ offset: Number(e.target.value) })}>
                {['今天', '明天', '后天', '大后天'].map((t, i) => (
                  <option value={i} key={i}>
                    {t}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {d.kind === 'place' && (
            <Field name="地点或关键词">
              <input
                placeholder="例如 西湖文化广场"
                value={d.term ?? ''}
                onChange={(e) => update({ term: e.target.value })}
              />
            </Field>
          )}
          {(d.kind === 'rail' || d.kind === 'route') && (
            <>
              <div className="cn-pair">
                <Field name="出发地">
                  <input
                    value={d.from ?? ''}
                    placeholder={d.kind === 'rail' ? '北京南' : '天安门'}
                    onChange={(e) => update({ from: e.target.value })}
                  />
                </Field>
                <Field name="目的地">
                  <input
                    value={d.to ?? ''}
                    placeholder={d.kind === 'rail' ? '上海虹桥' : '北京南站'}
                    onChange={(e) => update({ to: e.target.value })}
                  />
                </Field>
              </div>
              {d.kind === 'rail' ? (
                <Field
                  name="出发日期"
                  note="核对车站后会生成铁路 12306 查询链接。余票和车价以官网为准。"
                >
                  <input
                    type="date"
                    min={todayInChina()}
                    value={d.date || todayInChina()}
                    onChange={(e) => update({ date: e.target.value })}
                  />
                </Field>
              ) : (
                <Field name="出行方式" note="在本机生成地图查询链接，点击后由地图服务查询路线。">
                  <select
                    value={d.way ?? 'bus'}
                    onChange={(e) => update({ way: e.target.value as DomesticQuery['way'] })}
                  >
                    <option value="bus">公交与地铁</option>
                    <option value="car">驾车</option>
                    <option value="walk">步行</option>
                    <option value="ride">骑行</option>
                  </select>
                </Field>
              )}
            </>
          )}
          <div className="cn-presets">
            <label>
              <input
                type="checkbox"
                checked={archive}
                disabled={limits.noArchive}
                onChange={(e) => setArchive(e.target.checked)}
              />
              归档到资料库
            </label>
            {c.profile.agenda && !limits.readOnly && !limits.confirm && (
              <label>
                <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
                安排后续跟进
              </label>
            )}
          </div>
          {supportsRepeat && (
            <div className="spread">
              <strong className="row-buttons">
                <CalendarDays size={17} />
                定时查询
              </strong>
              <Switch label="定时查询" value={repeat} disabled={!!original} set={setRepeat} />
            </div>
          )}
          {scheduled && (
            <>
              <div className="cn-pair">
                <Field name="执行周期">
                  <select
                    value={cadence}
                    onChange={(e) => setCadence(e.target.value as Routine['cadence'])}
                  >
                    <option value="daily">每天</option>
                    <option value="weekdays">周一到周五</option>
                    <option value="weekly">每周</option>
                    <option value="once">仅一次</option>
                  </select>
                </Field>
                <Field name="执行时间">
                  <input type="time" value={at} onChange={(e) => setAt(e.target.value)} />
                </Field>
              </div>
              {cadence === 'weekly' && (
                <Field name="每周几">
                  <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                    {days.split('').map((v, i) => (
                      <option key={i} value={i}>
                        周{v}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {cadence === 'once' && (
                <Field name="执行日期">
                  <input type="date" value={once} onChange={(e) => setOnce(e.target.value)} />
                </Field>
              )}
              <p className="subtext">
                在{ag.remote ? '已连接的 Linux 服务器' : '当前执行设备'}运行，时区为{' '}
                {work?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone}。设备须在运行中。
              </p>
            </>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </div>
      )}
    </Dialog>
  )
}
