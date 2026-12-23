import { Face, Stack } from './Faces'
import { useEffect, useState } from 'react'
import { meetingActivity, taskActivity, type Activity } from './activity'
import {
  AppWindow,
  Archive,
  Bell,
  BookOpen,
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CloudOff,
  Ellipsis,
  FolderKanban,
  FolderTree,
  Link2,
  ListChecks,
  Menu,
  MessageSquareText,
  Mic,
  Monitor,
  Moon,
  Palette,
  Search,
  Settings2,
  Sparkles,
  Star,
  Sun,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import { dateKey, fullDate, overdue, orderTasks } from './time'
import { Icon, Spinner } from './ui'
import { StageQuickControls } from './ChatControls'
import { desktop } from './api'
import { M3_SEEDS, applyTheme, loadTheme, type M3Mode, type M3Seed } from './theme'

type NavItem = {
  id: string
  label: string
  icon: typeof MessageSquareText
  active: boolean
  count?: number
  action: () => void
}

export function BentoTopbar({
  onToggleTree,
}: {
  onToggleTree: () => void
}) {
  const c = useApp()
  const { w, ag, now, route, mobile } = c
  const [theme, setTheme] = useState(loadTheme)
  const changeSeed = (seed: M3Seed) => {
    setTheme((prev) => {
      applyTheme(seed, prev.mode)
      return { seed, mode: prev.mode }
    })
  }
  const changeMode = (mode: M3Mode) => {
    setTheme((prev) => {
      applyTheme(prev.seed, mode)
      return { seed: prev.seed, mode }
    })
  }
  const pending = ag.board.jobs.filter((r) => r.unread || r.status === 'waiting').length
  const due = w.tasks.filter((t) => !t.data.done && t.data.date === dateKey(now)).length
  const upcoming = w.tasks
    .filter((t) => (t.data.date === dateKey(now) && !t.data.done) || overdue(t.data, now))
    .sort(orderTasks)
  const bellDot = pending > 0 || upcoming.length > 0

  const primaryNav: NavItem[] = [
    { id: 'chat', label: '对话', icon: MessageSquareText, active: route === 'chat', action: c.talk },
    {
      id: 'space',
      label: '工作空间',
      icon: FolderKanban,
      active: route === 'space',
      action: () => c.show('space'),
    },
    {
      id: 'jobs',
      label: '任务中心',
      icon: ListChecks,
      active: route === 'agent' || route === 'job',
      count: pending,
      action: () => c.jobs(),
    },
    {
      id: 'tasks',
      label: '日程',
      icon: CalendarDays,
      active: route === 'tasks',
      count: due,
      action: () => c.tasks(),
    },
  ]
  const moreNav: NavItem[] = [
    {
      id: 'group',
      label: '团队与项目',
      icon: UsersRound,
      active: route === 'group',
      action: () => c.company(),
    },
    {
      id: 'favorites',
      label: '我的收藏',
      icon: Star,
      active: route === 'favorites',
      action: () => c.show('favorites'),
    },
    {
      id: 'apps',
      label: '应用接管',
      icon: AppWindow,
      active: route === 'apps',
      action: () => c.show('apps'),
    },
    {
      id: 'guide',
      label: '使用指南',
      icon: BookOpen,
      active: false,
      action: c.guide,
    },
  ]
  const navItems = [...primaryNav, ...moreNav.slice(0, 3)]
  const moreActive = moreNav.some((item) => item.active)

  return (
    <>
      <header className="bento-topbar" aria-label="主导航">
        <div className="bento-bar-left">
          <Icon label="打开菜单" className="mobile-only bento-menu-btn" onClick={() => c.setMobile(true)}>
            <Menu size={19} />
          </Icon>
          {route !== 'browser' && route !== 'apps' && (
            <Icon label="项目与会话" className="bento-tree-toggle" onClick={onToggleTree}>
              <FolderTree size={18} />
            </Icon>
          )}
          <button
            type="button"
            className="bento-brand"
            onClick={c.talk}
            title="回到对话主视图"
          >
            <img src="/logo.svg" alt="灵核" />
            <span className="bento-brand-text">灵核</span>
          </button>
        </div>

        <nav className="bento-nav-pills" aria-label="工作台视图">
          {primaryNav.map(({ id, label, icon: NavI, active, count, action }) => (
            <button
              key={id}
              type="button"
              className={'bento-pill' + (active ? ' active' : '')}
              aria-current={active ? 'page' : undefined}
              onClick={action}
            >
              <NavI size={15} />
              <span>{label}</span>
              {!!count && <b className="bento-pill-count">{count > 99 ? '99+' : count}</b>}
            </button>
          ))}
          <div className="bento-more-menu" data-menu="">
            <button
              type="button"
              className={'bento-pill' + (moreActive ? ' active' : '')}
              aria-expanded={c.menu === 'more'}
              onClick={() => c.setMenu(c.menu === 'more' ? '' : 'more')}
            >
              <span>更多</span>
              <ChevronDown size={13} />
            </button>
            {c.menu === 'more' && (
              <div className="popup bento-more-pop">
                {moreNav.map(({ id, label, icon: MoreI, active, action }) => (
                  <button
                    key={id}
                    type="button"
                    className={active ? 'active' : ''}
                    onClick={() => {
                      c.setMenu('')
                      action()
                    }}
                  >
                    <MoreI size={15} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </nav>

        <div className="bento-bar-right">
          <Icon
            label="搜索 (Ctrl K)"
            className="bento-bar-icon"
            onClick={() => c.setModal({ type: 'search' })}
          >
            <Search size={17} />
          </Icon>
          <button
            type="button"
            className={'bento-mode-pill' + (c.voiceBarOpen ? ' active' : '')}
            onClick={() => (c.voiceBarOpen ? c.setVoiceBarOpen(false) : c.openVoicePlugin({ autoListen: false }))}
            title="语音与桌面操控插件 (Ctrl Shift V)"
            aria-label="语音操控"
            aria-pressed={c.voiceBarOpen}
          >
            <Mic size={14} />
            <span>语音操控</span>
          </button>
          <div className="m3-theme-menu" data-menu="">
            <Icon
              label="个性化主题与配色"
              className={'bento-bar-icon' + (c.menu === 'theme' ? ' active' : '')}
              aria-expanded={c.menu === 'theme'}
              onClick={() => c.setMenu(c.menu === 'theme' ? '' : 'theme')}
            >
              <Palette size={17} />
            </Icon>
            {c.menu === 'theme' && (
              <div className="popup m3-theme-pop" role="dialog" aria-label="个性化主题">
                <div className="m3-theme-section">
                  <span className="m3-theme-label">个性化配色 · Material You</span>
                  <div className="m3-swatches" role="group" aria-label="主题色板">
                    {M3_SEEDS.map((s) => {
                      const active = theme.seed === s.id
                      return (
                        <button
                          key={s.id}
                          type="button"
                          className={'m3-swatch' + (active ? ' active' : '')}
                          title={s.name}
                          aria-label={s.name}
                          aria-pressed={active}
                          onClick={() => changeSeed(s.id)}
                        >
                          <span
                            className="m3-swatch-disc"
                            style={{
                              background: `conic-gradient(${s.primary} 0deg 180deg, ${s.container} 180deg 270deg, ${s.tertiary} 270deg 360deg)`,
                            }}
                          >
                            {active && <Check size={14} strokeWidth={2.8} />}
                          </span>
                          <small>{s.name}</small>
                        </button>
                      )
                    })}
                  </div>
                </div>
                <div className="m3-theme-section">
                  <span className="m3-theme-label">外观模式</span>
                  <div className="m3-mode-group" role="group" aria-label="外观模式">
                    <button
                      type="button"
                      className={'m3-mode-btn' + (theme.mode === 'light' ? ' active' : '')}
                      aria-pressed={theme.mode === 'light'}
                      onClick={() => changeMode('light')}
                    >
                      <Sun size={14} />
                      <span>浅色</span>
                    </button>
                    <button
                      type="button"
                      className={'m3-mode-btn' + (theme.mode === 'dark' ? ' active' : '')}
                      aria-pressed={theme.mode === 'dark'}
                      onClick={() => changeMode('dark')}
                    >
                      <Moon size={14} />
                      <span>深色</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
          <Icon label="通知" className="bento-bar-icon top-bell" onClick={() => c.setModal({ type: 'reminders' })}>
            <Bell size={18} />
            {bellDot && <span />}
          </Icon>
          <Icon label="设置" className="bento-bar-icon" onClick={() => c.settings()}>
            <Settings2 size={18} />
          </Icon>
          {w.status?.mode === 'desktop' && (
            <Icon
              label="收起到系统托盘"
              className="bento-bar-icon"
              onClick={() => void desktop('hide').catch(() => c.toast('无法隐藏窗口'))}
            >
              <Monitor size={18} />
            </Icon>
          )}
        </div>
      </header>

      {mobile && (
        <>
          <div className="shade bento-nav-shade" onClick={() => c.setMobile(false)} />
          <aside className="bento-mobile-drawer" aria-label="移动导航菜单">
            <div className="bento-drawer-head">
              <div className="bento-brand">
                <img src="/logo.svg" alt="灵核" />
                <span className="bento-brand-text">灵核</span>
                <span className="bento-brand-mono">OmniCore</span>
              </div>
              <Icon label="关闭菜单" onClick={() => c.setMobile(false)}>
                <X size={18} />
              </Icon>
            </div>
            <nav className="bento-drawer-list">
              {navItems.map(({ id, label, icon: NavI, active, count, action }) => (
                <button
                  key={id}
                  type="button"
                  className={'bento-drawer-item' + (active ? ' active' : '')}
                  onClick={() => {
                    c.setMobile(false)
                    action()
                  }}
                >
                  <NavI size={17} />
                  <span>{label}</span>
                  {!!count && <b className="bento-pill-count">{count > 99 ? '99+' : count}</b>}
                </button>
              ))}
            </nav>
            <div className="bento-drawer-foot">
              <button
                type="button"
                className="bento-drawer-item"
                onClick={() => {
                  c.setMobile(false)
                  c.setModal({ type: 'search' })
                }}
              >
                <Search size={17} />
                <span>全局搜索</span>
              </button>
              <button
                type="button"
                className="bento-drawer-item"
                onClick={() => {
                  c.setMobile(false)
                  c.guide()
                }}
              >
                <BookOpen size={17} />
                <span>使用指南</span>
              </button>
              <button
                type="button"
                className="bento-drawer-item"
                onClick={() => {
                  c.setMobile(false)
                  c.settings()
                }}
              >
                <Settings2 size={17} />
                <span>设置</span>
              </button>
            </div>
          </aside>
        </>
      )}
    </>
  )
}

function ContactMenu() {
  const c = useApp()
  const archivedTotal =
    c.w.archivedThreads.length + c.w.archivedPeople.length + c.w.archivedGroups.length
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
          <button
            onClick={() => {
              c.setMenu('')
              if (c.w.threadId) void c.archiveThread(c.w.threadId, c.w.scope)
              else void c.archiveMainThread(c.w.scope)
            }}
          >
            <Archive />
            归档当前会话
          </button>
          <button onClick={() => c.company('archive')}>
            <Archive />
            已归档{archivedTotal > 0 ? ` (${archivedTotal})` : ''}
          </button>
          <div className="popup-rule" />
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
            {c.w.readyForModel ? '模型设置' : '连接模型'}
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

// Skip very short local operations and avoid carrying stale captions across scope switches.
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

function Contact({ activity, showFace = true }: { activity: Activity | null; showFace?: boolean }) {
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
    <div className="conversation-contact bento-contact">
      {showFace &&
        (group ? (
          <button
            className="contact-face"
            onClick={() => c.company('group', w.room)}
            aria-label="查看讨论群成员"
            title="查看群成员"
          >
            <Stack
              size={30}
              avatars={group.data.members.map(
                (id) => w.people.find((p) => p.id === id)?.profile.avatar ?? 'whale',
              )}
            />
          </button>
        ) : (
          <button
            className="contact-face"
            onClick={c.browse}
            aria-label={'打开 ' + name + ' 的内置浏览器'}
            title={'点击 ' + name + ' 图标打开内置浏览器'}
          >
            <Face avatar={w.profile.avatar} size={30} />
          </button>
        ))}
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

const routeTitles: Record<string, string> = {
  space: '工作空间',
  agent: '任务中心',
  job: '任务详情',
  tasks: '日程与待办',
  favorites: '我的收藏',
  browser: '内置浏览器',
  apps: '应用接管',
}

export function Header() {
  const c = useApp()
  const { w, route, now } = c
  const activity = useContactActivity(c)
  const chatMode = route === 'chat' || route === 'group'
  const activeThread = w.threadId ? w.threads.find((t) => t.id === w.threadId) : undefined
  const threadTitle = activeThread?.data.title ?? '助理会话'
  const projLabel = w.projectName(w.profile.projectId)
  return (
    <header className={'topline bento-stage-head' + (activity ? ' with-activity' : '')}>
      <div className="top-left">
        {chatMode ? (
          <>
            <Contact activity={activity} showFace={true} />
            {route === 'chat' && (
              <div className="stage-thread-meta" title={`${projLabel} / ${threadTitle}`}>
                <span className="stage-sep">·</span>
                <span className="stage-proj">{projLabel}</span>
                <span className="stage-sep">/</span>
                {activeThread?.data.origin === 'assistant' && (
                  <b className="thread-ai-tag" title={activeThread.data.reason || ''}>
                    助理发起
                  </b>
                )}
                <span className="stage-thread-name">{threadTitle}</span>
              </div>
            )}
          </>
        ) : (
          <div className="bento-route-crumb">
            <span className="bento-route-dot" />
            <strong>{routeTitles[route] ?? w.common.name}</strong>
            <ChevronRight size={13} className="crumb-chevron" />
            <button
              type="button"
              className="breadcrumb"
              onClick={c.browse}
              title={route === 'browser' ? '返回对话' : '打开 ' + w.profile.name + ' 的内置浏览器'}
            >
              <Face avatar={w.profile.avatar} size={22} />
              <span>{w.profile.name}</span>
            </button>
          </div>
        )}
      </div>
      <div className="top-right">
        {route === 'chat' && (
          <>
            <StageQuickControls />
            <button
              type="button"
              className="stage-cite-btn"
              title="从其他隔离对话中选择片段并引用到本轮"
              onClick={() => c.cite({ scope: w.scope, kind: 'conversation' })}
            >
              <Link2 size={13} />
              <span>跨会话引用</span>
            </button>
          </>
        )}
        {w.offline ? (
          <button className="offline" onClick={() => void w.refresh()}>
            <CloudOff size={15} />
            重新连接
          </button>
        ) : chatMode ? null : (
          <button className="date-shortcut" title="查看今天的安排" onClick={() => c.tasks()}>
            <CalendarDays size={15} />
            {fullDate(now)}
          </button>
        )}
        {route === 'chat' && <ContactMenu />}
        {route === 'group' && (
          <Icon label="群成员与设置" onClick={() => c.company('group', w.room)}>
            <UsersRound />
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
    <div className="gate bento-gate">
      <div className="gate-panel bento-gate-card">
        <img src="/logo.svg" alt="灵核" />
        <h1>{w.screen === 'login' ? '连接灵核' : w.screen === 'error' ? '没有连上灵核' : '灵核'}</h1>
        {w.screen === 'loading' ? (
          <Spinner />
        ) : w.screen === 'login' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void w.connect(token)
            }}
          >
            <p>输入本地访问令牌，进入你的工作空间。</p>
            <input
              required
              type="password"
              aria-label="访问令牌"
              placeholder="访问令牌"
              autoComplete="current-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            {w.problem && <div className="error">{w.problem}</div>}
            <button className="primary" disabled={w.busy || !token.trim()}>
              {w.busy ? <Spinner /> : '进入灵核'}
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
