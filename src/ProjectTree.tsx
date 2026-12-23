import { useEffect, useState } from 'react'
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import { Face, Stack } from './Faces'
import { projectMember, scopeOf } from './company'

const COLLAPSE_KEY = 'oc:collapsed-projects'
const COLLAPSE_ASSISTANTS_KEY = 'oc:collapsed-assistants'

function loadCollapsed(key = COLLAPSE_KEY): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}')
  } catch {
    return {}
  }
}

export function ProjectTree({
  drawerOpen = false,
  onCloseDrawer,
}: {
  drawerOpen?: boolean
  onCloseDrawer?: () => void
}) {
  const c = useApp()
  const { w, route } = c
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => loadCollapsed(COLLAPSE_KEY))
  const [collapsedAssistants, setCollapsedAssistants] = useState<Record<string, boolean>>(() =>
    loadCollapsed(COLLAPSE_ASSISTANTS_KEY),
  )
  const [newThreadScope, setNewThreadScope] = useState<string | null>(null)
  const [newThreadTitle, setNewThreadTitle] = useState('')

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

  const submitNewThread = async (targetScope: string, count: number) => {
    const label = newThreadTitle.trim() || `新对话 ${count + 1}`
    const tid = await c.createThread(label, '', targetScope)
    if (tid) {
      setNewThreadScope(null)
      setNewThreadTitle('')
      onCloseDrawer?.()
    }
  }

  return (
    <>
      {drawerOpen && <div className="bento-tree-shade" onClick={onCloseDrawer} />}
      <aside className={'bento-tree' + (drawerOpen ? ' drawer-open' : '')} aria-label="项目与会话列表">
        <div className="tree-mobile-head">
          <span>项目与会话</span>
          <button type="button" className="icon-btn" aria-label="关闭项目列表" onClick={onCloseDrawer}>
            <X size={16} />
          </button>
        </div>

        <div className="tree-top-actions">
          <button
            type="button"
            className="tree-new-project"
            onClick={() => {
              onCloseDrawer?.()
              c.company('project')
            }}
          >
            <FolderPlus size={15} />
            <span>新建项目</span>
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
                              {!assistantOpen && hasUnread && (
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
                                return (
                                  <div className={'tree-thread-row' + (active ? ' active' : '')} key={th.id}>
                                    <button
                                      type="button"
                                      className={'tree-thread-item' + (active ? ' active' : '')}
                                      title={
                                        byAssistant
                                          ? `由 ${person.profile.name} 发起${th.data.reason ? '：' + th.data.reason : ''}`
                                          : th.data.summary || th.data.title
                                      }
                                      onClick={() => {
                                        c.openAssistantThread(person.id, th.id)
                                        onCloseDrawer?.()
                                      }}
                                    >
                                      {byAssistant ? (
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

          {(() => {
            const groupsOpen = !collapsed['__groups__']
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
                    onClick={() => toggleProject('__groups__')}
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
                      <div className="tree-empty">暂无已归档的会话或助理</div>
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
                              <small>点击管理恢复</small>
                            </div>
                            <div className="tree-archive-actions">
                              <button
                                type="button"
                                className="tree-archive-btn"
                                aria-label={'管理已归档群聊 ' + g.data.name}
                                title="管理群聊"
                                onClick={() => {
                                  onCloseDrawer?.()
                                  c.company('group', g.id)
                                }}
                              >
                                <RotateCcw size={12} />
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
      </aside>
    </>
  )
}
