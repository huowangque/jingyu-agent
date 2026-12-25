import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  Download,
  ExternalLink,
  GitFork,
  Maximize2,
  Minus,
  Network,
  Plus,
  RotateCcw,
  Sparkles,
  Target,
  TerminalSquare,
  Workflow,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import { download } from './api'
import type { Message } from './types'
import {
  buildFlowchartLayout,
  buildMindMapLayout,
  exportProcessSvg,
  formatDurationMs,
  loadThinkingView,
  resolveThinkingView,
  subscribeThinkingView,
  type ProcessLayout,
  type ProcessNode,
  type ThinkingViewMode,
  type ThinkingViewPref,
} from './thinkingGraph'
import { isUnifiedDiffText } from './traceFormat'
import { DiffCodeView } from './ArtifactsPanel'
import { Icon, Markdown, Spinner } from './ui'

const MIN_ZOOM = 0.2
const MAX_ZOOM = 1.85

const NODE_KIND_LABEL: Record<ProcessNode['kind'], string> = {
  goal: '任务目标',
  thought: '推理阶段',
  subthought: '思考要点',
  tool: '工具调用',
  result: '结论与产出',
}

function NodeIcon({ node }: { node: ProcessNode }) {
  if (node.status === 'active') return <Spinner />
  if (node.status === 'error') return <CircleAlert size={13} />
  if (node.kind === 'goal') return <Target size={13} />
  if (node.kind === 'tool') return <TerminalSquare size={13} />
  if (node.kind === 'result') return <CheckCircle2 size={13} />
  if (node.kind === 'subthought') return <GitFork size={12} />
  return <Sparkles size={13} />
}

function NodeInspector({
  node,
  docked,
  onClose,
  onJumpArtifact,
}: {
  node: ProcessNode
  docked?: boolean
  onClose: () => void
  onJumpArtifact: (artifactId: string) => void
}) {
  const c = useApp()
  const showDiff = !!node.detailIsDiff || isUnifiedDiffText(node.detail)
  return (
    <div
      className={'process-node-inspector' + (docked ? ' docked' : '')}
      role="region"
      aria-label="节点详情"
    >
      <div className="process-inspector-head">
        <div className="process-inspector-title">
          <span className={'pnode-badge kind-' + node.kind}>{NODE_KIND_LABEL[node.kind]}</span>
          <strong>{node.title}</strong>
          {node.subtitle && <small className="process-inspector-sub">{node.subtitle}</small>}
          {typeof node.added === 'number' && typeof node.removed === 'number' && (
            <span className="trace-diff-stat">
              <i className="add">+{node.added}</i>
              <i className="del">-{node.removed}</i>
            </span>
          )}
          {typeof node.durationMs === 'number' && <small>{formatDurationMs(node.durationMs)}</small>}
        </div>
        <div className="process-inspector-actions">
          <button type="button" className="subtle small" onClick={() => void c.copy(node.detail)}>
            <Copy size={12} />
            <span>复制</span>
          </button>
          {node.artifactId && (
            <button
              type="button"
              className="subtle small accent"
              onClick={() => onJumpArtifact(node.artifactId!)}
            >
              <ExternalLink size={12} />
              <span>查看完整产出</span>
            </button>
          )}
          <Icon label="关闭节点详情" onClick={onClose}>
            <X size={15} />
          </Icon>
        </div>
      </div>
      <div className="process-inspector-body">
        {showDiff ? (
          <DiffCodeView text={node.detail} />
        ) : node.kind === 'result' ? (
          <div className="process-inspector-md">
            <Markdown text={node.detail} />
          </div>
        ) : (
          <pre className="process-node-detail-pre">{node.detail}</pre>
        )}
      </div>
    </div>
  )
}

function ProcessCanvasStage({
  layout,
  selectedId,
  onSelect,
  onToggleBranch,
  fullscreen = false,
  onExportSvg,
}: {
  layout: ProcessLayout
  selectedId: string
  onSelect: (id: string) => void
  onToggleBranch: (branchId: string) => void
  fullscreen?: boolean
  onExportSvg: () => void
}) {
  const effectiveMinZoom = layout.stats.isSummarized ? 0.35 : MIN_ZOOM
  const viewportRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    origX: number
    origY: number
    moved: boolean
  } | null>(null)
  const userMovedRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 })

  const fitView = useCallback(
    (force = false) => {
      const el = viewportRef.current
      if (!el) return
      if (userMovedRef.current && !force) return
      const rect = el.getBoundingClientRect()
      if (rect.width < 40 || rect.height < 40) return
      const pad = fullscreen ? 36 : 16
      const sx = (rect.width - pad * 2) / Math.max(layout.width, 1)
      const sy = (rect.height - pad * 2) / Math.max(layout.height, 1)
      const nextScale = Math.max(effectiveMinZoom, Math.min(fullscreen ? 1.15 : 1.0, Math.min(sx, sy)))
      const x = (rect.width - layout.width * nextScale) / 2
      const y = (rect.height - layout.height * nextScale) / 2
      setView({ x, y, scale: nextScale })
    },
    [layout.width, layout.height, fullscreen, effectiveMinZoom],
  )

  useLayoutEffect(() => {
    userMovedRef.current = false
    fitView(true)
  }, [layout.mode, layout.width, layout.height, fullscreen, fitView])

  useEffect(() => {
    const el = viewportRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => fitView(false))
    ro.observe(el)
    return () => ro.disconnect()
  }, [fitView])

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!fullscreen && !e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const factor = e.deltaY < 0 ? 1.12 : 0.89
      userMovedRef.current = true
      setView((cur) => {
        const nextScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cur.scale * factor))
        const ratio = nextScale / cur.scale
        return {
          scale: nextScale,
          x: mx - (mx - cur.x) * ratio,
          y: my - (my - cur.y) * ratio,
        }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [fullscreen])

  const zoomBy = (factor: number) => {
    const el = viewportRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const cx = rect.width / 2
    const cy = rect.height / 2
    userMovedRef.current = true
    setView((cur) => {
      const nextScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cur.scale * factor))
      const ratio = nextScale / cur.scale
      return {
        scale: nextScale,
        x: cx - (cx - cur.x) * ratio,
        y: cy - (cy - cur.y) * ratio,
      }
    })
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (target.closest('button') || target.closest('.pnode')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: view.x,
      origY: view.y,
      moved: false,
    }
    setDragging(true)
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
      d.moved = true
      userMovedRef.current = true
    }
    setView((cur) => ({ ...cur, x: d.origX + dx, y: d.origY + dy }))
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null
      setDragging(false)
    }
  }

  const markerId = fullscreen ? 'pflow-arrow-fs' : 'pflow-arrow-in'

  return (
    <div
      ref={viewportRef}
      className={
        'process-canvas-viewport' +
        (fullscreen ? ' fullscreen' : '') +
        (dragging ? ' dragging' : '')
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      aria-label={layout.mode === 'mindmap' ? '思考思维导图画布' : '工作流程图画布'}
    >
      <div
        className="process-stage"
        style={{
          width: layout.width,
          height: layout.height,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
        }}
      >
        <svg
          className="process-edges-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          aria-hidden="true"
        >
          {layout.mode === 'flow' && (
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" className="process-arrow-head" />
              </marker>
            </defs>
          )}
          {layout.edges.map((edge) => (
            <path
              key={edge.id}
              d={edge.path}
              markerEnd={layout.mode === 'flow' ? `url(#${markerId})` : undefined}
              className={
                'process-edge kind-' +
                edge.kind +
                (edge.active ? ' active' : '') +
                (edge.status === 'error' ? ' err' : '') +
                (typeof edge.branchIndex === 'number' ? ` branch-${edge.branchIndex}` : '')
              }
            />
          ))}
        </svg>

        <div className="process-nodes-layer">
          {layout.nodes.map((node) => {
            const isSelected = node.id === selectedId
            const hasDiff = typeof node.added === 'number' && typeof node.removed === 'number'
            return (
              <div
                key={node.id}
                role="button"
                tabIndex={0}
                className={
                  'pnode kind-' +
                  node.kind +
                  ' status-' +
                  node.status +
                  (isSelected ? ' selected' : '') +
                  (node.collapsible ? ' collapsible' : '') +
                  (typeof node.branchIndex === 'number' ? ` branch-${node.branchIndex}` : '')
                }
                style={{ left: node.x, top: node.y, width: node.w, minHeight: node.h }}
                onClick={() => onSelect(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelect(node.id)
                  }
                }}
              >
                <div className="pnode-head">
                  <span className="pnode-icon">
                    <NodeIcon node={node} />
                  </span>
                  <span className="pnode-title" title={node.title}>
                    {node.title}
                  </span>
                  {node.badge && <span className="pnode-pill">{node.badge}</span>}
                </div>
                {node.subtitle && (
                  <div className="pnode-sub" title={node.subtitle}>
                    {node.subtitle}
                  </div>
                )}
                {node.summary && <div className="pnode-summary">{node.summary}</div>}
                {(hasDiff || typeof node.durationMs === 'number') && (
                  <div className="pnode-foot">
                    {hasDiff && (
                      <span className="trace-diff-stat">
                        <i className="add">+{node.added}</i>
                        <i className="del">-{node.removed}</i>
                      </span>
                    )}
                    {typeof node.durationMs === 'number' && (
                      <span className="pnode-time">{formatDurationMs(node.durationMs)}</span>
                    )}
                  </div>
                )}
                {node.collapsible && node.branchId && (
                  <button
                    type="button"
                    className="pnode-fold-btn"
                    title={node.collapsed ? '展开分支' : '折叠分支'}
                    aria-label={node.collapsed ? `展开分支 ${node.title}` : `折叠分支 ${node.title}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onToggleBranch(node.branchId!)
                    }}
                  >
                    {node.collapsed ? `+${node.hiddenCount || ''}` : '−'}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div className="process-canvas-controls" role="toolbar" aria-label="画布控制">
        <button type="button" title="缩小" aria-label="缩小画布" onClick={() => zoomBy(0.84)}>
          <Minus size={13} />
        </button>
        <span className="process-zoom-label">{Math.round(view.scale * 100)}%</span>
        <button type="button" title="放大" aria-label="放大画布" onClick={() => zoomBy(1.18)}>
          <Plus size={13} />
        </button>
        <button
          type="button"
          title="适配居中"
          aria-label="适配居中"
          onClick={() => {
            userMovedRef.current = false
            fitView(true)
          }}
        >
          <RotateCcw size={13} />
        </button>
        <button type="button" title="导出 SVG 图表" aria-label="导出 SVG" onClick={onExportSvg}>
          <Download size={13} />
        </button>
      </div>
    </div>
  )
}

export function ThinkingProcessView({
  message,
  promptText,
  loading = false,
  paused = false,
  activeThinkingStep = null,
  defaultExpanded = false,
  renderRawTimeline,
}: {
  message: Message
  promptText?: string
  loading?: boolean
  paused?: boolean
  activeThinkingStep?: number | null
  defaultExpanded?: boolean
  renderRawTimeline: () => ReactNode
}) {
  const c = useApp()
  const hasTools = (message.traces?.length ?? 0) > 0
  const [pref, setPref] = useState<ThinkingViewPref>(loadThinkingView)
  const [localMode, setLocalMode] = useState<ThinkingViewMode | null>(null)
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [fullscreen, setFullscreen] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const isLongSession =
    (message.thinkingSteps?.length ?? 0) > 6 || (message.traces?.length ?? 0) > 10
  const [detailLevel, setDetailLevel] = useState<'summary' | 'full'>('summary')
  const [collapsedBranches, setCollapsedBranches] = useState<Set<string> | null>(null)
  const prevLoadingRef = useRef(loading)

  useEffect(() => subscribeThinkingView(setPref), [])

  useEffect(() => {
    if (loading && !prevLoadingRef.current) setExpanded(true)
    prevLoadingRef.current = loading
  }, [loading])

  useEffect(() => {
    if (!fullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fullscreen])

  const activeMode: ThinkingViewMode = localMode ?? resolveThinkingView(pref, hasTools)
  const canvasMode: 'flow' | 'mindmap' = activeMode === 'mindmap' ? 'mindmap' : 'flow'

  const layout = useMemo(() => {
    if (canvasMode === 'mindmap') {
      return buildMindMapLayout({
        message,
        promptText,
        loading,
        activeThinkingStep,
        collapsedBranches: collapsedBranches ?? undefined,
        detailLevel,
        defaultCollapsed: isLongSession && detailLevel === 'summary',
      })
    }
    return buildFlowchartLayout({
      message,
      promptText,
      loading,
      activeThinkingStep,
      detailLevel,
    })
  }, [canvasMode, message, promptText, loading, activeThinkingStep, collapsedBranches, detailLevel, isLongSession])

  const selectedNode = useMemo(
    () => layout.nodes.find((n) => n.id === selectedId) ?? null,
    [layout.nodes, selectedId],
  )

  const toggleBranch = useCallback(
    (branchId: string) => {
      setCollapsedBranches((prev) => {
        const base =
          prev !== null
            ? new Set(prev)
            : new Set(
                layout.nodes.filter((n) => n.collapsible && n.collapsed && n.branchId).map((n) => n.branchId!),
              )
        if (base.has(branchId)) base.delete(branchId)
        else base.add(branchId)
        return base
      })
    },
    [layout.nodes],
  )

  const switchMode = (next: ThinkingViewMode) => {
    setLocalMode(next)
    setExpanded(true)
    setSelectedId('')
  }

  const handleExportSvg = () => {
    const dark = document.documentElement.dataset.m3Mode === 'dark'
    const svg = exportProcessSvg(layout, dark)
    download(`thinking-${canvasMode}-${message.id.slice(-8)}.svg`, svg, 'image/svg+xml;charset=utf-8')
    c.toast('已导出可视化 SVG')
  }

  const handleJumpArtifact = (artifactId: string) => {
    setFullscreen(false)
    c.openArtifacts(artifactId)
  }

  const statParts: string[] = []
  if (layout.stats.steps > 0) statParts.push(`${layout.stats.steps} 轮思考`)
  if (layout.stats.tools > 0) statParts.push(`${layout.stats.tools} 次工具`)
  if (layout.stats.totalDurationMs > 0) statParts.push(formatDurationMs(layout.stats.totalDurationMs))

  const modeTabs: { id: ThinkingViewMode; label: string; Icon: typeof Workflow }[] = [
    { id: 'flow', label: '流程图', Icon: Workflow },
    { id: 'mindmap', label: '思维导图', Icon: Network },
    { id: 'text', label: '原文', Icon: Brain },
  ]

  return (
    <div
      className={
        'process-visual-card' +
        (expanded ? ' open' : '') +
        (loading ? ' live' : '') +
        (paused ? ' paused' : '')
      }
    >
      <div className="process-card-head">
        <button
          type="button"
          className="process-head-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {loading && !paused ? (
            <Spinner />
          ) : activeMode === 'mindmap' ? (
            <Network size={14} />
          ) : (
            <Workflow size={14} />
          )}
          <strong>
            {paused ? '已暂停 · 等待反馈' : loading ? '思考与执行中…' : '思考与工作过程'}
          </strong>
          {statParts.length > 0 && <small>{statParts.join(' · ')}</small>}
        </button>

        <div className="process-head-tools">
          {isLongSession && activeMode !== 'text' && (
            <div className="process-mode-seg process-detail-seg" role="group" aria-label="展开粒度">
              <button
                type="button"
                className={detailLevel === 'summary' ? 'active' : ''}
                aria-pressed={detailLevel === 'summary'}
                onClick={() => {
                  setDetailLevel('summary')
                  setCollapsedBranches(null)
                }}
              >
                阶段总览
              </button>
              <button
                type="button"
                className={detailLevel === 'full' ? 'active' : ''}
                aria-pressed={detailLevel === 'full'}
                onClick={() => {
                  setDetailLevel('full')
                  setCollapsedBranches(null)
                }}
              >
                全部步骤
              </button>
            </div>
          )}
          <div className="process-mode-seg" role="tablist" aria-label="思考过程视图">
            {modeTabs.map(({ id, label, Icon: TabI }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeMode === id}
                className={activeMode === id ? 'active' : ''}
                onClick={() => switchMode(id)}
              >
                <TabI size={12} />
                <span>{label}</span>
              </button>
            ))}
          </div>
          {activeMode !== 'text' && (
            <button
              type="button"
              className="process-fs-btn"
              title="打开全屏交互画布"
              aria-label="打开全屏画布"
              onClick={() => {
                setExpanded(true)
                setFullscreen(true)
              }}
            >
              <Maximize2 size={13} />
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="process-card-body">
          {activeMode === 'text' ? (
            <div className="process-raw-wrap">{renderRawTimeline()}</div>
          ) : (
            <>
              <ProcessCanvasStage
                layout={layout}
                selectedId={selectedId}
                onSelect={(id) => setSelectedId((cur) => (cur === id ? '' : id))}
                onToggleBranch={toggleBranch}
                onExportSvg={handleExportSvg}
              />
              {selectedNode && (
                <NodeInspector
                  node={selectedNode}
                  onClose={() => setSelectedId('')}
                  onJumpArtifact={handleJumpArtifact}
                />
              )}
            </>
          )}
        </div>
      )}

      {fullscreen && (
        <div
          className="process-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="思考过程全屏画布"
          onClick={(e) => {
            if (e.target === e.currentTarget) setFullscreen(false)
          }}
        >
          <div className="process-modal">
            <div className="process-modal-head">
              <div className="process-modal-title">
                {canvasMode === 'mindmap' ? <Network size={17} /> : <Workflow size={17} />}
                <strong>思考与工作过程画布</strong>
                {statParts.length > 0 && <small>{statParts.join(' · ')}</small>}
              </div>
              <div className="process-modal-tools">
                {isLongSession && (
                  <div className="process-mode-seg process-detail-seg" role="group" aria-label="画布展开粒度">
                    <button
                      type="button"
                      className={detailLevel === 'summary' ? 'active' : ''}
                      aria-pressed={detailLevel === 'summary'}
                      onClick={() => {
                        setDetailLevel('summary')
                        setCollapsedBranches(null)
                      }}
                    >
                      阶段总览
                    </button>
                    <button
                      type="button"
                      className={detailLevel === 'full' ? 'active' : ''}
                      aria-pressed={detailLevel === 'full'}
                      onClick={() => {
                        setDetailLevel('full')
                        setCollapsedBranches(null)
                      }}
                    >
                      全部步骤
                    </button>
                  </div>
                )}
                <div className="process-mode-seg" role="tablist" aria-label="画布模式">
                  {modeTabs.slice(0, 2).map(({ id, label, Icon: TabI }) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={canvasMode === id}
                      className={canvasMode === id ? 'active' : ''}
                      onClick={() => switchMode(id)}
                    >
                      <TabI size={13} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                <button type="button" className="subtle small" onClick={handleExportSvg}>
                  <Download size={13} />
                  <span>导出 SVG</span>
                </button>
                <Icon label="关闭全屏画布" onClick={() => setFullscreen(false)}>
                  <X size={18} />
                </Icon>
              </div>
            </div>
            <div className="process-modal-body">
              <ProcessCanvasStage
                layout={layout}
                selectedId={selectedId}
                onSelect={(id) => setSelectedId((cur) => (cur === id ? '' : id))}
                onToggleBranch={toggleBranch}
                fullscreen
                onExportSvg={handleExportSvg}
              />
              {selectedNode && (
                <NodeInspector
                  node={selectedNode}
                  docked
                  onClose={() => setSelectedId('')}
                  onJumpArtifact={handleJumpArtifact}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
