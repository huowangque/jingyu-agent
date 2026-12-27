import { Face, Stack } from './Faces'
import { useEffect, useMemo, useState } from 'react'
import { meetingActivity, taskActivity, type Activity } from './activity'
import {
  Archive,
  BookOpen,
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CloudOff,
  Ellipsis,
  FileCode2,
  FolderKanban,
  Link2,
  Moon,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Sparkles,
  Sun,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import { fullDate } from './time'
import { Icon, Spinner } from './ui'
import { extractConversationArtifacts, extractGroupArtifacts } from './artifacts'
import { rows } from './types'
import {
  M3_SEEDS,
  UI_FONT_PRESETS,
  applyTheme,
  loadTheme,
  subscribeTheme,
  type M3Mode,
  type M3Seed,
  type UIFontPreset,
} from './theme'

export function SidebarThemeMenu({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const c = useApp()
  const [theme, setTheme] = useState(loadTheme)
  useEffect(() => subscribeTheme(setTheme), [])
  const changeSeed = (seed: M3Seed) => applyTheme(seed, theme.mode, theme.font)
  const changeMode = (mode: M3Mode) => applyTheme(theme.seed, mode, theme.font)
  const changeFont = (font: UIFontPreset) => applyTheme(theme.seed, theme.mode, font)
  const open = c.menu === 'theme'

  return (
    <div className="m3-theme-menu" data-menu="">
      <Icon
        label="个性化主题与配色"
        className={'tree-dock-btn' + (open ? ' active' : '')}
        aria-expanded={open}
        onClick={() => c.setMenu(open ? '' : 'theme')}
      >
        <Palette size={17} />
      </Icon>
      {open && (
        <div className="popup m3-theme-pop tree-theme-pop" role="dialog" aria-label="外观设置">
          <div className="m3-theme-section">
            <span className="m3-theme-label">外观</span>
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
          <div className="m3-theme-section">
            <span className="m3-theme-label">色彩主题</span>
            <div className="m3-swatches m3-swatches-compact" role="group" aria-label="色彩主题">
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
                        background: `linear-gradient(135deg, ${s.primary} 0%, ${s.primary} 56%, ${s.tertiary} 100%)`,
                      }}
                    >
                      {active && <Check size={13} strokeWidth={2.6} />}
                    </span>
                    <small>{s.name}</small>
                  </button>
                )
              })}
            </div>
          </div>
          <div className="m3-theme-section">
            <span className="m3-theme-label">字体</span>
            <div className="m3-font-grid" role="group" aria-label="界面字体">
              {UI_FONT_PRESETS.map((f) => {
                const active = theme.font === f.id
                return (
                  <button
                    key={f.id}
                    type="button"
                    className={'m3-font-btn' + (active ? ' active' : '')}
                    style={{ fontFamily: f.stack }}
                    aria-pressed={active}
                    onClick={() => changeFont(f.id)}
                  >
                    <span>{f.name}</span>
                    {active && <Check size={13} strokeWidth={2.4} />}
                  </button>
                )
              })}
            </div>
            <div className="m3-theme-foot">
              <p className="m3-font-hint">代码区固定等宽</p>
              <button
                type="button"
                className="m3-theme-settings-link"
                onClick={() => {
                  c.setMenu('')
                  onOpenSettings?.()
                  c.settings('personal')
                }}
              >
                更多设置
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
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
              c.cite({ scope: c.w.scope, kind: 'conversation' })
            }}
          >
            <Link2 />
            跨会话引用
          </button>
          <button
            onClick={() => {
              c.setMenu('')
              c.toggleArtifacts()
            }}
          >
            <FileCode2 />
            {c.artifactsOpen ? '收起产出面板' : '产出与改动面板'}
          </button>
          <button
            onClick={() => {
              c.setMenu('')
              c.tasks()
            }}
          >
            <CalendarDays />
            今日日程
          </button>
          <button
            onClick={() => {
              c.setMenu('')
              c.show('space')
            }}
          >
            <FolderKanban />
            工作空间与资料库
          </button>
          <div className="popup-rule" />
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
    const activeRound = w.rounds.find(
      (r) =>
        r.data.status === 'running' ||
        r.data.taskStage === 'planning' ||
        r.data.taskStage === 'executing' ||
        r.data.taskStage === 'reporting',
    )
    return w.offline ? null : meetingActivity(activeRound?.data)
  }
  if (route !== 'chat') return null
  if (c.bgThreadLive && c.bgThreadLive.scope === w.scope && c.bgThreadLive.threadId === w.threadId) {
    const waiting = c.bgThreadLive.status === 'waiting'
    return { label: waiting ? '等待确认操作' : '正在执行群聊任务', waiting }
  }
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
            <Face avatar={w.profile.avatar} size={24} />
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

export function Header({
  treeCollapsed = false,
  onToggleTree,
}: {
  treeCollapsed?: boolean
  onToggleTree?: () => void
}) {
  const c = useApp()
  const { w, route, now } = c
  const activity = useContactActivity(c)
  const chatMode = route === 'chat' || route === 'group'
  const activeThread = w.threadId ? w.threads.find((t) => t.id === w.threadId) : undefined
  const threadTitle = activeThread?.data.title ?? '助理会话'
  const projLabel = w.projectName(w.profile.projectId)

  const activeBgLive =
    c.bgThreadLive &&
    c.bgThreadLive.scope === w.scope &&
    c.bgThreadLive.threadId === w.threadId
      ? c.bgThreadLive
      : null
  const liveMsg = c.draftReply?.msg ?? activeBgLive?.msg
  const artifactCounts = useMemo(() => {
    if (route === 'chat') {
      const msgs = liveMsg ? [...c.chat.messages, liveMsg] : c.chat.messages
      return extractConversationArtifacts(msgs, w.documents).counts
    }
    if (route === 'group') {
      const groupRounds = rows(w.all, 'round').filter((r) => r.scope === w.room)
      return extractGroupArtifacts(groupRounds, w.all, w.documents).counts
    }
    return null
  }, [route, c.chat.messages, liveMsg, w.all, w.room, w.documents])

  return (
    <header className={'topline bento-stage-head' + (activity ? ' with-activity' : '')}>
      <div className="top-left">
        {onToggleTree && (
          <Icon
            label={treeCollapsed ? '展开侧边栏' : '收起侧边栏'}
            className={'stage-sidebar-toggle' + (!treeCollapsed ? ' is-tree-open' : '')}
            aria-expanded={!treeCollapsed}
            onClick={onToggleTree}
          >
            {treeCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </Icon>
        )}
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
        {chatMode && artifactCounts && (artifactCounts.total > 0 || c.artifactsOpen) && (
          <button
            type="button"
            className={'stage-artifacts-btn' + (c.artifactsOpen ? ' active' : '')}
            aria-label="查看本会话文件、代码改动与产出"
            aria-pressed={c.artifactsOpen}
            title={
              artifactCounts.total > 0
                ? `产出与改动：${artifactCounts.files} 文件 · ${artifactCounts.commands} 指令 · ${artifactCounts.docs + artifactCounts.snippets} 文档/片段`
                : '打开文件、代码改动与产出面板'
            }
            onClick={c.toggleArtifacts}
          >
            <FileCode2 size={14} />
            <span>产出</span>
            {artifactCounts.total > 0 && (
              <b className="stage-chip-count">{artifactCounts.total > 99 ? '99+' : artifactCounts.total}</b>
            )}
            {(artifactCounts.addedLines > 0 || artifactCounts.removedLines > 0) && (
              <small className="stage-diff-mini">
                <i className="add">+{artifactCounts.addedLines}</i>
                <i className="del">-{artifactCounts.removedLines}</i>
              </small>
            )}
          </button>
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
        {route === 'group' && w.group && (
          <>
            <Icon label="归档群聊" onClick={() => c.archiveGroup(w.group!.id)}>
              <Archive size={16} />
            </Icon>
            <Icon label="群成员与设置" onClick={() => c.company('group', w.room)}>
              <UsersRound />
            </Icon>
          </>
        )}
        {!chatMode && (
          <button
            type="button"
            className="stage-close-view-btn"
            aria-label="关闭并返回对话"
            title="关闭当前页面并返回对话"
            onClick={() => c.talk()}
          >
            <span>返回对话</span>
            <X size={14} />
          </button>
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
