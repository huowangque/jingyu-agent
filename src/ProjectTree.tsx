import { useEffect, useState } from 'react'
import {
  AppWindow,
  Archive,
  Bell,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  ListChecks,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  Minus,
  Monitor,
  PanelLeftClose,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Star,
  Trash2,
  UsersRound,
  X,
  ZoomIn,
} from 'lucide-react'
import { useApp } from './controller'
import { Face, Stack } from './Faces'
import { projectMember, scopeOf } from './company'
import { rows } from './types'
import { Icon, Spinner } from './ui'
import { SidebarThemeMenu } from './Layout'
import { checkForUpdates, desktop, type UpdateCheckResult } from './api'
import { UI_ZOOM_OPTIONS, applyZoom, loadZoom, subscribeZoom } from './theme'
import { dateKey, overdue, orderTasks } from './time'

const COLLAPSE_KEY = 'oc:collapsed-projects'
const COLLAPSE_ASSISTANTS_KEY = 'oc:collapsed-assistants'

function loadCollapsed(key = COLLAPSE_KEY): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}')
  } catch {
    return {}
  }
}

function BrandAppMenu({ onCloseDrawer }: { onCloseDrawer?: () => void }) {
  const c = useApp()
  const open = c.menu === 'brand'
  const [zoom, setZoom] = useState<number>(loadZoom)
  const [zoomOpen, setZoomOpen] = useState(true)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null)
  const version = c.w.status?.version || '2.0.0'

  useEffect(() => subscribeZoom(setZoom), [])

  const changeZoom = (next: number) => {
    setZoom(applyZoom(next))
  }

  const stepZoom = (delta: number) => {
    const idx = UI_ZOOM_OPTIONS.findIndex((v) => Math.abs(v - zoom) < 0.01)
    if (idx >= 0) {
      const target = UI_ZOOM_OPTIONS[Math.max(0, Math.min(UI_ZOOM_OPTIONS.length - 1, idx + delta))]
      changeZoom(target)
      return
    }
    changeZoom(zoom + delta * 0.1)
  }

  const runUpdateCheck = async () => {
    if (checking) return
    setChecking(true)
    try {
      const res = await checkForUpdates()
      setUpdateInfo(res)
    } catch (e) {
      setUpdateInfo({
        ok: false,
        status: 'error',
        hasUpdate: false,
        currentVersion: version,
        error: e instanceof Error ? e.message : '检查更新失败，请稍后重试',
      })
    } finally {
      setChecking(false)
    }
  }

  const toggleUpdateDropdown = () => {
    const next = !updateOpen
    setUpdateOpen(next)
    if (next && (!updateInfo || updateInfo.status === 'error')) {
      void runUpdateCheck()
    }
  }

  return (
    <div className="brand-menu" data-menu="">
      <button
        type="button"
        className={'bento-brand tree-brand-btn' + (open ? ' active' : '')}
        aria-label="应用菜单（界面缩放与检查更新）"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => c.setMenu(open ? '' : 'brand')}
        title="界面缩放与检查更新"
      >
        <img src="/logo.svg" alt="灵核" />
        <span className="bento-brand-text">灵核</span>
        <ChevronDown size={13} className="brand-caret" />
      </button>
      {open && (
        <div className="popup brand-pop" role="dialog" aria-label="界面缩放与检查更新">
          <div className="brand-drop-group">
            <button
              type="button"
              className={'brand-drop-trigger' + (zoomOpen ? ' open' : '')}
              aria-expanded={zoomOpen}
              onClick={() => setZoomOpen((v) => !v)}
            >
              <ZoomIn size={14} className="brand-drop-ico zoom" />
              <span>界面缩放</span>
              <b className="brand-drop-badge">{Math.round(zoom * 100)}%</b>
              <ChevronDown size={13} className="brand-drop-arrow" />
            </button>
            {zoomOpen && (
              <div className="brand-drop-body">
                <select
                  aria-label="界面缩放比例"
                  className="brand-zoom-select"
                  value={String(zoom)}
                  onChange={(e) => changeZoom(Number(e.target.value))}
                >
                  {UI_ZOOM_OPTIONS.map((opt) => (
                    <option key={opt} value={String(opt)}>
                      {opt === 1 ? '100%（默认）' : `${Math.round(opt * 100)}%`}
                    </option>
                  ))}
                </select>
                <div className="brand-zoom-stepper" role="group" aria-label="微调缩放">
                  <button
                    type="button"
                    aria-label="缩小界面"
                    disabled={zoom <= UI_ZOOM_OPTIONS[0]}
                    onClick={() => stepZoom(-1)}
                  >
                    <Minus size={12} />
                  </button>
                  <button
                    type="button"
                    className="brand-zoom-reset"
                    disabled={Math.abs(zoom - 1) < 0.01}
                    onClick={() => changeZoom(1)}
                  >
                    重置
                  </button>
                  <button
                    type="button"
                    aria-label="放大界面"
                    disabled={zoom >= UI_ZOOM_OPTIONS[UI_ZOOM_OPTIONS.length - 1]}
                    onClick={() => stepZoom(1)}
                  >
                    <Plus size={12} />
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="brand-drop-rule" />

          <div className="brand-drop-group">
            <button
              type="button"
              className={'brand-drop-trigger' + (updateOpen ? ' open' : '')}
              aria-expanded={updateOpen}
              onClick={toggleUpdateDropdown}
            >
              <RefreshCw size={14} className={'brand-drop-ico update' + (checking ? ' spin' : '')} />
              <span>检查更新</span>
              <b className={'brand-drop-badge' + (updateInfo?.hasUpdate ? ' has-update' : '')}>
                {updateInfo?.hasUpdate ? '有新版' : `v${version}`}
              </b>
              <ChevronDown size={13} className="brand-drop-arrow" />
            </button>
            {updateOpen && (
              <div className="brand-drop-body brand-update-body">
                {checking ? (
                  <div className="brand-update-loading">
                    <Spinner />
                    <span>正在检查更新…</span>
                  </div>
                ) : updateInfo ? (
                  <>
                    <div
                      className={
                        'brand-update-status ' +
                        (updateInfo.hasUpdate
                          ? 'has-update'
                          : updateInfo.ok
                            ? 'up-to-date'
                            : 'is-error')
                      }
                    >
                      <strong>{updateInfo.message || updateInfo.error || '检查完成'}</strong>
                      <small>
                        当前 v{updateInfo.currentVersion}
                        {updateInfo.localCommit ? ` · ${updateInfo.localCommit}` : ''}
                        {updateInfo.branch ? ` (${updateInfo.branch})` : ''}
                      </small>
                    </div>
                    {updateInfo.releaseNotes && (
                      <p className="brand-update-notes" title={updateInfo.releaseNotes}>
                        {updateInfo.releaseNotes}
                      </p>
                    )}
                    <div className="brand-update-actions">
                      <button
                        type="button"
                        className="brand-update-btn"
                        onClick={() => void runUpdateCheck()}
                      >
                        <RefreshCw size={12} />
                        <span>重新检查</span>
                      </button>
                      {(updateInfo.releaseUrl || updateInfo.repoUrl) && (
                        <a
                          className="brand-update-link"
                          href={updateInfo.releaseUrl || updateInfo.repoUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <ExternalLink size={12} />
                          <span>{updateInfo.hasUpdate ? '查看更新' : '项目主页'}</span>
                        </a>
                      )}
                    </div>
                    {updateInfo.hasUpdate && updateInfo.isGitRepo && (
                      <button
                        type="button"
                        className="brand-update-copy"
                        onClick={() => void c.copy('git pull && npm run build')}
                      >
                        <Copy size={11} />
                        <span>复制拉取命令：git pull && npm run build</span>
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    className="brand-update-btn full"
                    onClick={() => void runUpdateCheck()}
                  >
                    <RefreshCw size={12} />
                    <span>立即检查更新</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {c.route !== 'chat' && (
            <>
              <div className="brand-drop-rule" />
              <button
                type="button"
                className="brand-home-btn"
                onClick={() => {
                  c.setMenu('')
                  c.talk()
                  onCloseDrawer?.()
                }}
              >
                返回对话主视图
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function ProjectTree({
  drawerOpen = false,
  onCloseDrawer,
  collapsed: treeCollapsed = false,
  onToggleCollapse,
  overlayOnly = false,
}: {
  drawerOpen?: boolean
  onCloseDrawer?: () => void
  collapsed?: boolean
  onToggleCollapse?: () => void
  overlayOnly?: boolean
}) {
  const c = useApp()
  const { w, ag, now, route } = c
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => loadCollapsed(COLLAPSE_KEY))
  const [collapsedAssistants, setCollapsedAssistants] = useState<Record<string, boolean>>(() =>
    loadCollapsed(COLLAPSE_ASSISTANTS_KEY),
  )
  const [newThreadScope, setNewThreadScope] = useState<string | null>(null)
  const [newThreadTitle, setNewThreadTitle] = useState('')

  const pending = ag.board.jobs.filter((r) => r.unread || r.status === 'waiting').length
  const due = w.tasks.filter((t) => !t.data.done && t.data.date === dateKey(now)).length
  const upcoming = w.tasks
    .filter((t) => (t.data.date === dateKey(now) && !t.data.done) || overdue(t.data, now))
    .sort(orderTasks)
  const bellDot = pending > 0 || upcoming.length > 0
  const secondaryRoute =
    route === 'space' ||
    route === 'agent' ||
    route === 'job' ||
    route === 'tasks' ||
    route === 'favorites' ||
    route === 'apps'
  const workspaceOpen = collapsed['__workspace__'] === false || secondaryRoute
  const workspaceCount = pending + due

  const workspaceItems = [
    { id: 'space', label: '工作空间', icon: FolderKanban, active: route === 'space', count: 0, action: () => c.show('space') },
    { id: 'jobs', label: '任务中心', icon: ListChecks, active: route === 'agent' || route === 'job', count: pending, action: () => c.jobs() },
    { id: 'tasks', label: '日程', icon: CalendarDays, active: route === 'tasks', count: due, action: () => c.tasks() },
    { id: 'team', label: '团队与项目', icon: UsersRound, active: false, count: 0, action: () => c.company() },
    { id: 'favorites', label: '我的收藏', icon: Star, active: route === 'favorites', count: 0, action: () => c.show('favorites') },
    { id: 'apps', label: '应用接管', icon: AppWindow, active: route === 'apps', count: 0, action: () => c.show('apps') },
    {
      id: 'voice',
      label: '语音操控',
      icon: Mic,
      active: c.voiceBarOpen,
      count: 0,
      action: () => {
        if (c.voiceBarOpen) c.setVoiceBarOpen(false)
        else c.openVoicePlugin({ autoListen: false })
      },
    },
    { id: 'guide', label: '使用指南', icon: BookOpen, active: false, count: 0, action: c.guide },
  ]

  const startNewChat = () => {
    onCloseDrawer?.()
    if (route === 'chat' && !c.chat.messages.length && !c.draftReply) {
      c.focus()
      return
    }
    const activeThreads = projectMember(w.all, w.scope).threads.filter((t) => t.data.status !== 'archived')
    void c.createThread(`新对话 ${activeThreads.length + 1}`, '', w.scope)
  }

  const toggleProject = (pid: string) => {
    setCollapsed((prev) => {
      const next = { ...prev, [pid]: !prev[pid] }
      try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
      } catch {}
      return next
    })
  }

  const toggleAssistant = (scope: string) => {
    setCollapsedAssistants((prev) => {
      const next = { ...prev, [scope]: !prev[scope] }
      try {
        localStorage.setItem(COLLAPSE_ASSISTANTS_KEY, JSON.stringify(next))
      } catch {}
      return next
    })
  }

  const expandAssistant = (scope: string) => {
    setCollapsedAssistants((prev) => {
      if (!prev[scope]) return prev
      const next = { ...prev, [scope]: false }
      try {
        localStorage.setItem(COLLAPSE_ASSISTANTS_KEY, JSON.stringify(next))
      } catch {}
      return next
    })
  }

  useEffect(() => {
    const sig = c.expandSignal
    if (!sig) return
    setCollapsed((prev) => {
      if (!prev[sig.projectId]) return prev
      const next = { ...prev, [sig.projectId]: false }
      try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
      } catch {}
      return next
    })
    expandAssistant(sig.scope)
  }, [c.expandSignal])

  const projects = [
    { id: '', name: '默认项目', custom: false },
    ...w.activeProjects.map((p) => ({ id: p.id, name: p.data.name, custom: true })),
  ]
  const liveTaskStatusByThread = new Map<string, string>()
  for (const r of rows(w.all, 'round')) {
    for (const t of r.data.tasks ?? []) {
      if (t.threadId && (t.status === 'queued' || t.status === 'running' || t.status === 'waiting')) {
        liveTaskStatusByThread.set(t.threadId, t.status)
      }
    }
  }
  for (const item of w.status?.activeTaskThreads ?? []) {
    liveTaskStatusByThread.set(item.threadId, item.status)
  }

  const submitNewThread = async (targetScope: string, count: number) => {
    const label = newThreadTitle.trim() || `新对话 ${count + 1}`
    const tid = await c.createThread(label, '', targetScope)
    if (tid) {
      setNewThreadScope(null)
      setNewThreadTitle('')
      onCloseDrawer?.()
    }
  }

  const hiddenDesktop = (treeCollapsed || overlayOnly) && !drawerOpen

  return (
    <>
      {drawerOpen && <div className="bento-tree-shade" onClick={onCloseDrawer} />}
      <aside
        className={
          'bento-tree' +
          (drawerOpen ? ' drawer-open' : '') +
          (hiddenDesktop ? ' collapsed' : '') +
          (overlayOnly ? ' overlay-only' : '')
        }
        aria-label="主导航与项目列表"
      >
        <div className="tree-brand-bar">
          <BrandAppMenu onCloseDrawer={onCloseDrawer} />
          <div className="tree-brand-tools">
            <Icon
              label="搜索 (Ctrl K)"
              className="tree-tool-btn"
              onClick={() => {
                onCloseDrawer?.()
                c.setModal({ type: 'search' })
              }}
            >
              <Search size={15} />
            </Icon>
            {drawerOpen ? (
              <Icon label="关闭侧边栏" className="tree-tool-btn" onClick={() => onCloseDrawer?.()}>
                <X size={15} />
              </Icon>
            ) : (
              onToggleCollapse && (
                <Icon label="收起侧边栏" className="tree-tool-btn" onClick={onToggleCollapse}>
                  <PanelLeftClose size={15} />
                </Icon>
              )
            )}
          </div>
        </div>

        <div className="tree-top-actions">
          <button type="button" className="tree-new-chat" onClick={startNewChat}>
            <Plus size={14} strokeWidth={2} />
            <span>新建对话</span>
          </button>
          <button
            type="button"
            className="tree-new-project-icon"
            title="新建项目"
            aria-label="新建项目"
            onClick={() => {
              onCloseDrawer?.()
              c.company('project')
            }}
          >
            <FolderPlus size={15} />
          </button>
        </div>

        <div className="tree-scroll">
          {projects.map((proj) => {
            const members = w.activePeople.filter((p) => (p.profile.projectId ?? '') === proj.id)
            const isOpen = !collapsed[proj.id]
            return (
              <section className="tree-project" key={proj.id || '__default__'}>
                <div className="tree-project-head">
                  <button
                    type="button"
                    className="tree-project-toggle"
                    aria-expanded={isOpen}
                    onClick={() => toggleProject(proj.id)}
                  >
                    {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {isOpen ? <FolderOpen size={14} /> : <Folder size={14} />}
                    <span className="tree-project-name" title={proj.name}>
                      {proj.name}
                    </span>
                  </button>
                  <div className="tree-row-tools">
                    <button
                      type="button"
                      className="tree-mini-icon"
                      title={`在「${proj.name}」下添加助理`}
                      aria-label={`在${proj.name}下添加助理`}
                      onClick={() => {
                        onCloseDrawer?.()
                        c.company('assistant', undefined, proj.id)
                      }}
                    >
                      <Plus size={13} />
                    </button>
                    {proj.custom && (
                      <button
                        type="button"
                        className="tree-mini-icon"
                        title={`编辑项目「${proj.name}」`}
                        aria-label={`编辑项目${proj.name}`}
                        onClick={() => {
                          onCloseDrawer?.()
                          c.company('project', proj.id)
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                    )}
                  </div>
                </div>

                {isOpen && (
                  <div className="tree-project-body">
                    {members.map((person) => {
                      const data = projectMember(w.all, person.id)
                      const threads = data.threads
                        .filter((t) => t.data.status !== 'archived')
                        .sort((a, b) => b.data.updated - a.data.updated)
                      const mainTurnsCount = data.turns.filter((t) => !(t.data.threadId ?? '')).length
                      const isCurrentPerson = route === 'chat' && w.scope === person.id
                      const isCreatingHere = newThreadScope === person.id
                      const assistantOpen = !collapsedAssistants[person.id]
                      const hasUnread = threads.some((th) => c.unreadThreads.includes(th.id))
                      const hasRunningTask = threads.some((th) => liveTaskStatusByThread.has(th.id))
                      return (
                        <div className="tree-assistant" key={person.id || '__main__'}>
                          <div className={'tree-assistant-head' + (isCurrentPerson ? ' current' : '')}>
                            <button
                              type="button"
                              className="tree-assistant-chevron"
                              aria-expanded={assistantOpen}
                              aria-label={
                                (assistantOpen ? '折叠' : '展开') + person.profile.name + '名下会话'
                              }
                              title={assistantOpen ? '折叠会话' : '展开会话'}
                              onClick={() => toggleAssistant(person.id)}
                            >
                              {assistantOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            </button>
                            <button
                              type="button"
                              className="tree-assistant-face"
                              aria-label={'打开 ' + person.profile.name + ' 的内置浏览器'}
                              title={'点击图标打开 ' + person.profile.name + ' 的内置浏览器'}
                              onClick={() => {
                                c.browseFor(person.id)
                                onCloseDrawer?.()
                              }}
                            >
                              <Face avatar={person.profile.avatar} size={18} />
                            </button>
                            <button
                              type="button"
                              className="tree-assistant-btn"
                              onClick={() => {
                                expandAssistant(person.id)
                                c.openAssistantThread(person.id, '')
                                onCloseDrawer?.()
                              }}
                              title={`${person.profile.name} · ${person.profile.role || '助理'}`}
                            >
                              <span className="tree-assistant-name">{person.profile.name}</span>
                              {!assistantOpen && hasRunningTask && <Spinner />}
                              {!assistantOpen && !hasRunningTask && hasUnread && (
                                <i className="tree-thread-unread" aria-label="名下有未读新会话" />
                              )}
                              {threads.length > 0 && (
                                <span
                                  className="tree-assistant-count"
                                  title={`名下共 ${threads.length} 个子会话`}
                                >
                                  {threads.length}
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              className="tree-mini-icon"
                              title={`为${person.profile.name}发起新对话`}
                              aria-label={`为${person.profile.name}发起新对话`}
                              onClick={() => {
                                expandAssistant(person.id)
                                setNewThreadScope(isCreatingHere ? null : person.id)
                                setNewThreadTitle('')
                              }}
                            >
                              <MessageSquarePlus size={13} />
                            </button>
                            {person.id !== '' && (
                              <button
                                type="button"
                                className="tree-mini-icon tree-assistant-archive"
                                title={`归档助理 ${person.profile.name}`}
                                aria-label={`归档助理 ${person.profile.name}`}
                                onClick={() => c.archiveAssistant(person.id)}
                              >
                                <Archive size={12} />
                              </button>
                            )}
                          </div>

                          {assistantOpen && (
                            <div className="tree-threads">
                              <div
                                className={
                                  'tree-thread-row' +
                                  (isCurrentPerson && w.threadId === '' ? ' active' : '')
                                }
                              >
                                <button
                                  type="button"
                                  className={
                                    'tree-thread-item' +
                                    (isCurrentPerson && w.threadId === '' ? ' active' : '')
                                  }
                                  onClick={() => {
                                    c.openAssistantThread(person.id, '')
                                    onCloseDrawer?.()
                                  }}
                                >
                                  <MessageSquare size={12} />
                                  <span className="tree-thread-title">助理会话</span>
                                </button>
                                {mainTurnsCount > 0 && (
                                  <button
                                    type="button"
                                    className="tree-thread-archive"
                                    aria-label={'归档 ' + person.profile.name + ' 的当前助理会话'}
                                    title="归档当前会话"
                                    onClick={() => void c.archiveMainThread(person.id)}
                                  >
                                    <Archive size={12} />
                                  </button>
                                )}
                              </div>

                              {threads.map((th) => {
                                const active = isCurrentPerson && w.threadId === th.id
                                const unread = c.unreadThreads.includes(th.id)
                                const byAssistant = th.data.origin === 'assistant'
                                const liveTaskStatus = liveTaskStatusByThread.get(th.id)
                                const isGroupTask = !!th.data.groupId
                                return (
                                  <div className={'tree-thread-row' + (active ? ' active' : '')} key={th.id}>
                                    <button
                                      type="button"
                                      className={'tree-thread-item' + (active ? ' active' : '')}
                                      title={
                                        isGroupTask
                                          ? th.data.reason || th.data.title
                                          : byAssistant
                                            ? `由 ${person.profile.name} 发起${th.data.reason ? '：' + th.data.reason : ''}`
                                            : th.data.summary || th.data.title
                                      }
                                      onClick={() => {
                                        c.openAssistantThread(person.id, th.id)
                                        onCloseDrawer?.()
                                      }}
                                    >
                                      {liveTaskStatus ? (
                                        <b className="thread-ai-tag live-task">
                                          <Spinner />
                                          {liveTaskStatus === 'waiting' ? '待确认' : '执行中'}
                                        </b>
                                      ) : isGroupTask ? (
                                        <b className="thread-ai-tag group-task">群任务</b>
                                      ) : byAssistant ? (
                                        <b className="thread-ai-tag">助理</b>
                                      ) : (
                                        <MessageSquare size={12} />
                                      )}
                                      <span className="tree-thread-title">{th.data.title}</span>
                                      {unread && (
                                        <i className="tree-thread-unread" aria-label="未读新会话" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      className="tree-thread-archive"
                                      aria-label={'归档会话 ' + th.data.title}
                                      title="归档会话"
                                      onClick={() => void c.archiveThread(th.id, person.id)}
                                    >
                                      <Archive size={12} />
                                    </button>
                                  </div>
                                )
                              })}

                              {isCreatingHere && (
                                <form
                                  className="tree-new-thread-form"
                                  onSubmit={(e) => {
                                    e.preventDefault()
                                    void submitNewThread(person.id, threads.length)
                                  }}
                                >
                                  <input
                                    autoFocus
                                    maxLength={80}
                                    placeholder="新对话标题…"
                                    aria-label="新对话标题"
                                    value={newThreadTitle}
                                    onChange={(e) => setNewThreadTitle(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Escape') {
                                        setNewThreadScope(null)
                                        setNewThreadTitle('')
                                      }
                                    }}
                                  />
                                  <div className="tree-new-thread-actions">
                                    <button type="submit" className="tree-inline-btn accent">
                                      创建
                                    </button>
                                    <button
                                      type="button"
                                      className="tree-inline-btn"
                                      onClick={() => {
                                        setNewThreadScope(null)
                                        setNewThreadTitle('')
                                      }}
                                    >
                                      取消
                                    </button>
                                  </div>
                                </form>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}

                    {members.length === 0 && (
                      <div className="tree-empty">暂无助理，点右侧 + 添加</div>
                    )}
                  </div>
                )}
              </section>
            )
          })}

          <section className="tree-project tree-workspace-section">
            <div className="tree-project-head">
              <button
                type="button"
                className="tree-project-toggle"
                aria-expanded={workspaceOpen}
                onClick={() => {
                  setCollapsed((prev) => {
                    const next = { ...prev, __workspace__: workspaceOpen }
                    try {
                      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
                    } catch {}
                    return next
                  })
                }}
              >
                {workspaceOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <FolderKanban size={14} />
                <span className="tree-project-name">工作台</span>
                {workspaceCount > 0 && (
                  <span className="tree-assistant-count">{workspaceCount > 99 ? '99+' : workspaceCount}</span>
                )}
              </button>
            </div>
            {workspaceOpen && (
              <div className="tree-workspace-list">
                {workspaceItems.map(({ id, label, icon: ItemIcon, active, count, action }) => (
                  <button
                    key={id}
                    type="button"
                    className={'tree-workspace-item' + (active ? ' active' : '')}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      onCloseDrawer?.()
                      action()
                    }}
                  >
                    <ItemIcon size={13} />
                    <span>{label}</span>
                    {count > 0 && (
                      <b className="bento-pill-count">{count > 99 ? '99+' : count}</b>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>

          {(() => {
            const groupsOpen = collapsed['__groups__'] === false || route === 'group'
            const branches = [
              {
                key: 'project' as const,
                title: '项目内群聊',
                addLabel: '新建项目内群聊',
                emptyText: '暂无项目内群聊',
                current: route === 'group' && w.group?.data.kind === 'project',
                icon: <Folder size={14} />,
                items: w.projectGroups,
              },
              {
                key: 'collective' as const,
                title: '集体群聊',
                addLabel: '新建集体群聊',
                emptyText: '暂无集体群聊',
                current: route === 'group' && !!w.group && w.group.data.kind !== 'project',
                icon: <UsersRound size={14} />,
                items: w.collectiveGroups,
              },
            ]
            return (
              <section className="tree-project tree-groups-section">
                <div className="tree-project-head">
                  <button
                    type="button"
                    className="tree-project-toggle"
                    aria-expanded={groupsOpen}
                    onClick={() => {
                      setCollapsed((prev) => {
                        const next = { ...prev, __groups__: groupsOpen }
                        try {
                          localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
                        } catch {}
                        return next
                      })
                    }}
                  >
                    {groupsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <UsersRound size={14} />
                    <span className="tree-project-name" title="群聊">
                      群聊
                    </span>
                  </button>
                  <div className="tree-row-tools">
                    <button
                      type="button"
                      className="tree-mini-icon"
                      title="创建群聊"
                      aria-label="创建群聊"
                      onClick={() => {
                        onCloseDrawer?.()
                        c.company('group')
                      }}
                    >
                      <Plus size={13} />
                    </button>
                  </div>
                </div>

                {groupsOpen && (
                  <div className="tree-project-body">
                    {branches.map((branch) => (
                      <div className="tree-assistant" key={branch.key}>
                        <div className={'tree-assistant-head' + (branch.current ? ' current' : '')}>
                          <div className="tree-assistant-btn tree-group-branch-label">
                            {branch.icon}
                            <span className="tree-assistant-name">{branch.title}</span>
                          </div>
                          <button
                            type="button"
                            className="tree-mini-icon"
                            title={branch.addLabel}
                            aria-label={branch.addLabel}
                            onClick={() => {
                              onCloseDrawer?.()
                              c.company('group', undefined, undefined, branch.key)
                            }}
                          >
                            <Plus size={13} />
                          </button>
                        </div>

                        <div className="tree-threads">
                          {branch.items.map((g) => {
                            const active = route === 'group' && w.group?.id === g.id
                            const gm = g.data.members.map((id) => w.people.find((p) => p.id === id))
                            return (
                              <div className={'tree-thread-row' + (active ? ' active' : '')} key={g.id}>
                                <button
                                  type="button"
                                  className={'tree-thread-item' + (active ? ' active' : '')}
                                  title={
                                    branch.key === 'project'
                                      ? `${g.data.name} · ${w.projectName(g.data.projectId)}`
                                      : g.data.name
                                  }
                                  onClick={() => {
                                    c.switchDesk(g.id, true)
                                    onCloseDrawer?.()
                                  }}
                                >
                                  <Stack size={16} avatars={gm.map((p) => p?.profile.avatar ?? 'whale')} />
                                  <span className="tree-thread-title">{g.data.name}</span>
                                  {branch.key === 'project' && (
                                    <small className="tree-group-badge">
                                      {w.projectName(g.data.projectId)}
                                    </small>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="tree-thread-edit"
                                  aria-label={'编辑群聊 ' + g.data.name}
                                  title="编辑群聊"
                                  onClick={() => {
                                    onCloseDrawer?.()
                                    c.company('group', g.id)
                                  }}
                                >
                                  <Pencil size={11} />
                                </button>
                                <button
                                  type="button"
                                  className="tree-thread-archive"
                                  aria-label={'归档群聊 ' + g.data.name}
                                  title="归档群聊"
                                  onClick={() => c.archiveGroup(g.id)}
                                >
                                  <Archive size={12} />
                                </button>
                              </div>
                            )
                          })}
                          {branch.items.length === 0 && (
                            <div className="tree-empty">{branch.emptyText}</div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )
          })()}

          {(() => {
            const archiveOpen = collapsed['__archive__'] === false
            const archivedTotal =
              w.archivedThreads.length + w.archivedPeople.length + w.archivedGroups.length
            return (
              <section className="tree-project tree-archive-section">
                <div className="tree-project-head">
                  <button
                    type="button"
                    className="tree-project-toggle"
                    aria-expanded={archiveOpen}
                    onClick={() => {
                      setCollapsed((prev) => {
                        const next = { ...prev, __archive__: archiveOpen }
                        try {
                          localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
                        } catch {}
                        return next
                      })
                    }}
                  >
                    {archiveOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <Archive size={14} />
                    <span className="tree-project-name">已归档</span>
                    {archivedTotal > 0 && (
                      <span className="tree-assistant-count">{archivedTotal}</span>
                    )}
                  </button>
                  <div className="tree-row-tools">
                    <button
                      type="button"
                      className="tree-mini-icon"
                      title="打开归档中心"
                      aria-label="打开归档中心"
                      onClick={() => {
                        onCloseDrawer?.()
                        c.company('archive')
                      }}
                    >
                      <Pencil size={12} />
                    </button>
                  </div>
                </div>

                {archiveOpen && (
                  <div className="tree-project-body">
                    {archivedTotal === 0 && (
                      <div className="tree-empty">暂无已归档的会话、助理或群聊</div>
                    )}

                    {w.archivedThreads.length > 0 && (
                      <div className="tree-archive-group">
                        <div className="tree-archive-group-label">已归档会话</div>
                        {w.archivedThreads.map((th) => {
                          const ownerScope = scopeOf(th)
                          const owner = w.people.find((p) => p.id === ownerScope)
                          return (
                            <div className="tree-archive-row" key={th.id}>
                              <div className="tree-archive-meta" title={th.data.title}>
                                <strong>{th.data.title}</strong>
                                <small>{owner?.profile.name || '已归档助理'}</small>
                              </div>
                              <div className="tree-archive-actions">
                                <button
                                  type="button"
                                  className="tree-archive-btn"
                                  aria-label={'恢复会话 ' + th.data.title}
                                  title="恢复会话"
                                  onClick={() => {
                                    void c.restoreThread(th.id, ownerScope, true)
                                    onCloseDrawer?.()
                                  }}
                                >
                                  <RotateCcw size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="tree-archive-btn danger"
                                  aria-label={'彻底删除会话 ' + th.data.title}
                                  title="彻底删除"
                                  onClick={() => c.deleteArchivedThread(th.id, ownerScope)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {w.archivedPeople.length > 0 && (
                      <div className="tree-archive-group">
                        <div className="tree-archive-group-label">已归档助理</div>
                        {w.archivedPeople.map((p) => (
                          <div className="tree-archive-row" key={p.id}>
                            <Face avatar={p.profile.avatar} size={16} />
                            <div className="tree-archive-meta" title={p.profile.name}>
                              <strong>{p.profile.name}</strong>
                              <small>{w.projectName(p.profile.projectId)}</small>
                            </div>
                            <div className="tree-archive-actions">
                              <button
                                type="button"
                                className="tree-archive-btn"
                                aria-label={'恢复助理 ' + p.profile.name}
                                title="恢复助理"
                                onClick={() => void c.restoreAssistant(p.id, false)}
                              >
                                <RotateCcw size={12} />
                              </button>
                              <button
                                type="button"
                                className="tree-archive-btn danger"
                                aria-label={'彻底删除助理 ' + p.profile.name}
                                title="彻底删除"
                                onClick={() => c.deleteArchivedAssistant(p.id)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {w.archivedGroups.length > 0 && (
                      <div className="tree-archive-group">
                        <div className="tree-archive-group-label">已归档群聊</div>
                        {w.archivedGroups.map((g) => (
                          <div className="tree-archive-row" key={g.id}>
                            <UsersRound size={14} />
                            <div className="tree-archive-meta" title={g.data.name}>
                              <strong>{g.data.name}</strong>
                              <small>
                                {g.data.kind === 'project' ? w.projectName(g.data.projectId) : '跨项目'} ·{' '}
                                {g.data.members.length} 位成员
                              </small>
                            </div>
                            <div className="tree-archive-actions">
                              <button
                                type="button"
                                className="tree-archive-btn"
                                aria-label={'恢复群聊 ' + g.data.name}
                                title="恢复群聊"
                                onClick={() => {
                                  void c.restoreGroup(g.id, true)
                                  onCloseDrawer?.()
                                }}
                              >
                                <RotateCcw size={12} />
                              </button>
                              <button
                                type="button"
                                className="tree-archive-btn danger"
                                aria-label={'彻底删除群聊 ' + g.data.name}
                                title="彻底删除"
                                onClick={() => c.deleteArchivedGroup(g.id)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )
          })()}
        </div>

        <div className="tree-footer-dock" aria-label="系统与外观">
          <SidebarThemeMenu onOpenSettings={onCloseDrawer} />
          <Icon
            label="通知"
            className="tree-dock-btn top-bell"
            onClick={() => {
              onCloseDrawer?.()
              c.setModal({ type: 'reminders' })
            }}
          >
            <Bell size={17} />
            {bellDot && <span />}
          </Icon>
          <Icon
            label="设置"
            className="tree-dock-btn"
            onClick={() => {
              onCloseDrawer?.()
              c.settings()
            }}
          >
            <Settings2 size={17} />
          </Icon>
          {w.status?.mode === 'desktop' && (
            <Icon
              label="收起到系统托盘"
              className="tree-dock-btn"
              onClick={() => void desktop('hide').catch(() => c.toast('无法隐藏窗口'))}
            >
              <Monitor size={17} />
            </Icon>
          )}
        </div>
      </aside>
    </>
  )
}
