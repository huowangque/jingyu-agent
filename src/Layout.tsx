import { Face, Stack } from './Faces'
import { ChevronDown, Building2, Link2, UsersRound } from 'lucide-react'
import { UserRound, Ellipsis, BookOpen } from 'lucide-react'
import { DockIcon, type DockKind } from './DockIcon'
import { useEffect, useState } from 'react'
import { meetingActivity, taskActivity, type Activity } from './activity'
import {
  Bell,
  CalendarDays,
  ChevronRight,
  Cloud,
  CloudOff,
  Menu,
  Monitor,
  PanelLeft,
  Settings2,
  Sparkles,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import { defaultCommon } from './types'
import { dateKey, fullDate, overdue, orderTasks } from './time'
import { Avatar, Icon, Spinner } from './ui'
import { desktop } from './api'

export function Sidebar() {
  const c = useApp()
  const { w, ag, now, profile, route, slim, mobile } = c
  const closed = slim && !mobile
  const pending = ag.board.jobs.filter((r) => r.unread || r.status === 'waiting').length
  const due = w.tasks.filter((t) => !t.data.done && t.data.date === dateKey(now)).length
  const desktopMode = w.status?.mode === 'desktop'
  type Item = {
    name: string
    kind: DockKind
    action: () => void
    active?: boolean
    count?: number
    key?: string
  }
  const primary: Item[] = [
    { name: '与' + profile.name + '对话', kind: 'messages', active: route === 'chat', action: c.talk },
    { name: '我的团队', kind: 'company', action: () => c.company(), active: route === 'group' },
    { name: '工作空间', kind: 'space', action: () => c.show('space'), active: route === 'space' },
    {
      name: '任务中心',
      kind: 'tasks',
      action: () => c.jobs(),
      active: ['agent', 'job'].includes(route),
      count: pending,
    },
    {
      name: '日程与待办',
      kind: 'calendar',
      action: () => c.tasks(),
      active: route === 'tasks',
      count: due,
    },
    { name: '应用接管', kind: 'apps', action: () => c.show('apps'), active: route === 'apps' },
    {
      name: '我的收藏',
      kind: 'stars',
      action: () => c.show('favorites'),
      active: route === 'favorites',
    },
  ]
  const secondary: Item[] = [
    {
      name: '搜索',
      kind: 'search',
      action: () => {
        c.setMobile(false)
        c.setModal({ type: 'search' })
      },
      key: 'Ctrl K',
    },
    { name: '使用指南', kind: 'help', action: c.guide },
  ]
  const settings: Item = { name: '设置', kind: 'settings', action: () => c.settings() }
  const label = desktopMode
    ? w.status?.sync.address
      ? w.status.sync.error
        ? '离线 · 本机可用'
        : '已连接 Linux'
      : '本机空间'
    : w.status?.mode === 'preview'
      ? 'Linux 云端试用'
      : 'Linux 服务端'
  const item = ({ name, kind, active, action, count, key }: Item) => (
    <button
      key={name}
      className={'dock-item' + (active ? ' active' : '')}
      onClick={action}
      aria-label={name}
      title={closed ? (key ? name + '  ' + key : name) : undefined}
      aria-current={active ? 'page' : undefined}
    >
      <DockIcon kind={kind} />
      <span>{name}</span>
      {!!count && <b className="dock-count">{count > 99 ? '99+' : count}</b>}
      {key && <kbd>{key}</kbd>}
    </button>
  )
  return (
    <>
      {mobile && <div className="shade nav-shade" onClick={() => c.setMobile(false)} />}
      <aside
        className={'sidebar dock' + (closed ? ' minimized' : '') + (mobile ? ' revealed' : '')}
        aria-label="侧边栏"
      >
        <div className="brand-row">
          <button
            className={'brand' + (route === 'browser' ? ' viewing' : '')}
            onClick={c.browse}
            aria-label={route === 'browser' ? '返回对话' : '打开鲸屿内置浏览器'}
            title={route === 'browser' ? '返回对话' : '打开浏览器'}
          >
            <img src="/logo.svg" alt="" /> <span>鲸屿</span>
          </button>
          {mobile && (
            <Icon className="collapse" label="关闭侧边栏" onClick={() => c.setMobile(false)}>
              <X />
            </Icon>
          )}
        </div>
        <nav className="dock-list" aria-label="工作空间">
          {primary.map(item)}
        </nav>
        <div className="dock-spacer" />
        <nav className="dock-list dock-tools" aria-label="工具">
          {secondary.map(item)}
        </nav>
        <div className="dock-bottom">
          {!closed && (
            <button className="identity" onClick={() => c.settings('personal')} title="个人设置">
              <Avatar small />
              <span>
                <strong>{profile.nickname || '我的空间'}</strong>
                <small>
                  {desktopMode && !w.status?.sync.address ? (
                    <Monitor size={13} />
                  ) : w.status?.sync.error ? (
                    <CloudOff size={13} />
                  ) : (
                    <Cloud size={13} />
                  )}
                  {label}
                </small>
              </span>
            </button>
          )}
          {item(settings)}
        </div>
      </aside>
    </>
  )
}

function ContactMenu() {
  const c = useApp()
  return (
    <div className="contact-menu" data-menu="">
      <Icon
        label="对话选项"
        aria-expanded={c.menu === 'contact'}
        onClick={() => c.setMenu(c.menu === 'contact' ? '' : 'contact')}
      >
        <Ellipsis />
      </Icon>
      {c.menu === 'contact' && (
        <div className="popup">
          <button onClick={() => c.company()}>
            <Building2 />
            我的团队
          </button>
          <button onClick={() => c.company('group')}>
            <UsersRound />
            创建讨论群
          </button>
          <button onClick={() => c.cite()}>
            <Link2 />
            引用上下文
          </button>
          <button onClick={() => c.settings('personal')}>
            <UserRound />
            我的称呼
          </button>
          <button onClick={() => c.settings('soul')}>
            <Sparkles />
            {c.profile.name}的交流方式
          </button>
          <button onClick={() => c.settings('model')}>
            <Settings2 />
            {c.w.readyForModel ? '模型设置' : '连接 DeepSeek'}
          </button>
          <div className="popup-rule" />
          <button onClick={() => c.guide()}>
            <BookOpen />
            使用指南
          </button>
        </div>
      )}
    </div>
  )
}
function currentActivity(c: ReturnType<typeof useApp>): Activity | null {
  const { w, ag, route } = c
  if (route === 'group') {
    return w.offline ? null : meetingActivity(w.rounds.find((r) => r.data.status === 'running')?.data)
  }
  if (route !== 'chat') return null
  if (c.reading) return { label: '正在读取附件' }
  if (c.replyStep) return { label: c.replyStep }
  if (ag.starting) return { label: '正在接收任务' }
  return w.offline || ag.fault ? null : taskActivity(ag.board.jobs, w.scope)
}

// Skip very short local operations. Once visible, follow each real change right
// away, and never carry a caption across a desk, group or host switch.
function useContactActivity(c: ReturnType<typeof useApp>) {
  const activity = currentActivity(c)
  const source = activity ? JSON.stringify([c.route, c.w.scope, c.w.room, c.ag.remote]) : null
  const [visible, setVisible] = useState<string | null>(null)
  useEffect(() => {
    if (!source) {
      setVisible(null)
      return
    }
    const timer = window.setTimeout(() => setVisible(source), 150)
    return () => window.clearTimeout(timer)
  }, [source])
  return visible === source ? activity : null
}

function Contact({ activity }: { activity: Activity | null }) {
  const c = useApp()
  const { w } = c
  const group = c.route === 'group' ? w.group : undefined
  const name = group ? group.data.name : w.profile.name
  const state = activity ? (activity.waiting ? 'waiting' : 'working') : 'offline'
  const label = activity?.speaker ? activity.speaker + ' ' + activity.label : activity?.label
  const description = label ?? '暂时离线'
  const job = activity?.job
  const viewProgress = (id: string) => {
    if (c.ag.board.jobs.some((j) => j.id === id && j.handoff)) c.openBrowser(id)
    else c.openJob(id)
  }
  return (
    <div className="conversation-contact">
      {group ? (
        <button
          className="contact-face"
          onClick={() => c.company('group', w.room)}
          aria-label="查看讨论群成员"
          title="查看群成员"
        >
          <Stack
            size={36}
            avatars={group.data.members.map(
              (id) => w.people.find((p) => p.id === id)?.profile.avatar ?? 'whale',
            )}
          />
        </button>
      ) : (
        <button
          className="contact-face"
          onClick={c.browse}
          aria-label={'点击' + name + '打开浏览器'}
          title="打开浏览器"
        >
          <Face avatar={w.profile.avatar} size={38} />
        </button>
      )}
      <button
        className="contact-switch"
        aria-label={group ? '切换讨论群或助理' : '切换个人助理'}
        aria-describedby={activity ? 'contact-activity' : undefined}
        title={name + ' · 切换助理或讨论群'}
        onClick={() => c.company()}
      >
        <span>{name}</span>
        {(activity || w.offline) && <i className={state} title={description} />}
        <ChevronDown size={14} />
      </button>
      <div
        className="contact-activity"
        id="contact-activity"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {activity &&
          (job ? (
            <button
              className="activity-link"
              aria-label={'查看任务，' + activity.label}
              title={activity.label + ' · 查看任务'}
              onClick={() => viewProgress(job)}
            >
              <span>{activity.label}</span>
            </button>
          ) : activity.speaker ? (
            <span className="speaker-activity" title={label}>
              <bdi>{activity.speaker}</bdi> {activity.label}
            </span>
          ) : (
            <span title={activity.label}>{activity.label}</span>
          ))}
      </div>
    </div>
  )
}

export function Header() {
  const c = useApp()
  const { w, ag, route, now } = c
  const upcoming = w.tasks
    .filter((t) => (t.data.date === dateKey(now) && !t.data.done) || overdue(t.data, now))
    .sort(orderTasks)
  const pending = ag.board.jobs.filter((j) => j.unread || j.status === 'waiting')
  const activity = useContactActivity(c)
  const chatMode = route === 'chat' || route === 'group'
  return (
    <header className={'topline' + (activity ? ' with-activity' : '')}>
      <div className="top-left">
        <Icon
          label={c.slim ? '展开侧边栏' : '收起侧边栏'}
          className="dock-toggle"
          onClick={() => c.setSlim(!c.slim)}
        >
          <PanelLeft />
        </Icon>
        <Icon label="打开侧边栏" className="mobile-only" onClick={() => c.setMobile(true)}>
          <Menu />
        </Icon>
        <button
          className="company-title"
          onClick={() => c.company()}
          aria-label="打开我的团队"
          title={w.common.name}
        >
          <span>{c.slim && w.common.name === defaultCommon.name ? '鲸屿' : w.common.name}</span>
          <ChevronDown size={13} />
        </button>
        {!chatMode && (
          <>
            <ChevronRight className="crumb-chevron" size={13} />
            <button
              className="breadcrumb"
              onClick={c.browse}
              title={route === 'browser' ? '返回对话' : '打开浏览器'}
            >
              <Face avatar={w.profile.avatar} size={25} />
              <span>{w.profile.name}</span>
            </button>
          </>
        )}
      </div>
      {chatMode && <Contact activity={activity} />}
      <div className="top-right">
        {w.offline ? (
          <button className="offline" onClick={() => void w.refresh()}>
            <CloudOff />
            重新连接
          </button>
        ) : chatMode || route === 'tasks' ? null : (
          <button className="date-shortcut" title="查看今天的安排" onClick={() => c.tasks()}>
            <CalendarDays size={17} />
            {fullDate(now)}
          </button>
        )}

        <Icon label="通知" className="top-bell" onClick={() => c.setModal({ type: 'reminders' })}>
          <Bell />
          {(pending.length > 0 || upcoming.length > 0) && <span />}
        </Icon>
        {route === 'chat' && <ContactMenu />}
        {route === 'group' && (
          <Icon label="群成员与设置" onClick={() => c.company('group', w.room)}>
            <UsersRound />
          </Icon>
        )}
        {w.status?.mode === 'desktop' && (
          <Icon
            label="收起到系统托盘"
            onClick={() => void desktop('hide').catch(() => c.toast('无法隐藏窗口'))}
          >
            <Monitor />
          </Icon>
        )}
      </div>
    </header>
  )
}

export function Loading() {
  const c = useApp()
  const { w } = c
  const [token, setToken] = useState('')
  return (
    <div className="gate">
      <div className="gate-panel">
        <img src="/logo.svg" alt="鲸屿" />
        <h1>{w.screen === 'login' ? '连接鲸屿' : w.screen === 'error' ? '没有连上鲸屿' : '鲸屿'}</h1>
        {w.screen === 'loading' ? (
          <Spinner />
        ) : w.screen === 'login' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void w.connect(token)
            }}
          >
            <p>输入服务器的配对令牌，进入你的工作空间。</p>
            <input
              required
              type="password"
              aria-label="配对令牌"
              placeholder="配对令牌"
              autoComplete="current-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            {w.problem && <div className="error">{w.problem}</div>}
            <button className="primary" disabled={w.busy || !token.trim()}>
              {w.busy ? <Spinner /> : '进入鲸屿'}
            </button>
          </form>
        ) : (
          <>
            <p>{w.problem}</p>
            <button className="primary" onClick={() => void w.start()}>
              重新连接
            </button>
          </>
        )}
      </div>
    </div>
  )
}
