import { useEffect, useMemo, useState } from 'react'
import {
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileDiff,
  FileText,
  FolderOpen,
  LocateFixed,
  Maximize2,
  Minimize2,
  RefreshCw,
  TerminalSquare,
  X,
} from 'lucide-react'
import { useApp } from './controller'
import {
  download,
  openFileOp,
  revealFileOp,
  withAuthQuery,
  workspaceFileOp,
  type WorkspaceFileResult,
} from './api'
import {
  classifyPreviewKind,
  isRichPreviewKind,
  parseDelimitedTable,
  prefersPreviewByDefault,
  sortDeliverableFiles,
  type CommandArtifact,
  type ConversationArtifacts,
  type DocArtifact,
  type FileArtifact,
  type PreviewKind,
  type SnippetArtifact,
} from './artifacts'
import { parseDiffLines } from './traceFormat'
import { Icon, Markdown, Spinner } from './ui'

export function DiffCodeView({ text, className = '' }: { text: string; className?: string }) {
  const lines = useMemo(() => parseDiffLines(text), [text])
  return (
    <div className={'diff-code' + (className ? ' ' + className : '')} role="region" aria-label="代码差异视图">
      {lines.map((line, i) => (
        <div className={'diff-line ' + line.kind} key={i}>
          {line.text || ' '}
        </div>
      ))}
    </div>
  )
}

function NumberedCodeView({ text }: { text: string }) {
  const lines = useMemo(() => text.replace(/\r\n/g, '\n').split('\n'), [text])
  return (
    <div className="code-lines" role="region" aria-label="完整代码视图">
      {lines.map((line, i) => (
        <div className="code-line-row" key={i}>
          <span className="code-line-no">{i + 1}</span>
          <span className="code-line-text">{line || ' '}</span>
        </div>
      ))}
    </div>
  )
}

type FilterTab = 'all' | 'files' | 'commands' | 'docs'
type FileSubTab = 'preview' | 'diff' | 'written' | 'disk'

type ArtifactItem =
  | { id: string; kind: 'file'; data: FileArtifact }
  | { id: string; kind: 'command'; data: CommandArtifact }
  | { id: string; kind: 'doc'; data: DocArtifact }
  | { id: string; kind: 'snippet'; data: SnippetArtifact }

const FILE_ACTION_LABEL: Record<FileArtifact['action'], string> = {
  created: '新建',
  overwritten: '覆写',
  edited: '已修改',
  remote_write: '远程写入',
}

const TOOL_LABEL: Record<CommandArtifact['tool'], string> = {
  python_exec: 'Python',
  shell_exec: 'Shell',
  ssh_exec: 'SSH',
}

const LANG_EXT_MAP: Record<string, string> = {
  python: 'py',
  py: 'py',
  javascript: 'js',
  js: 'js',
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  jsx: 'jsx',
  json: 'json',
  css: 'css',
  html: 'html',
  markdown: 'md',
  md: 'md',
  bash: 'sh',
  sh: 'sh',
  powershell: 'ps1',
  sql: 'sql',
  yaml: 'yml',
  yml: 'yml',
}

export function ArtifactsPanel({ artifacts }: { artifacts: ConversationArtifacts }) {
  const c = useApp()
  const [tab, setTab] = useState<FilterTab>('all')
  const [expanded, setExpanded] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [fileTab, setFileTab] = useState<FileSubTab>('preview')
  const [renderMd, setRenderMd] = useState(false)
  const [previewFullscreen, setPreviewFullscreen] = useState(false)
  const [previewKey, setPreviewKey] = useState(0)
  const [imgZoom, setImgZoom] = useState<'fit' | 'actual'>('fit')
  const [snippetPreview, setSnippetPreview] = useState(false)
  const [diskState, setDiskState] = useState<{
    path: string
    loading: boolean
    data?: WorkspaceFileResult
    error?: string
  } | null>(null)

  const sortedFiles = useMemo(() => sortDeliverableFiles(artifacts.files), [artifacts.files])

  const items = useMemo<ArtifactItem[]>(() => {
    const out: ArtifactItem[] = []
    if (tab === 'all' || tab === 'files') {
      for (const f of sortedFiles) out.push({ id: f.id, kind: 'file', data: f })
    }
    if (tab === 'all' || tab === 'commands') {
      for (const cmd of artifacts.commands) out.push({ id: cmd.id, kind: 'command', data: cmd })
    }
    if (tab === 'all' || tab === 'docs') {
      for (const d of artifacts.docs) out.push({ id: d.id, kind: 'doc', data: d })
      for (const s of artifacts.snippets) out.push({ id: s.id, kind: 'snippet', data: s })
    }
    return out
  }, [sortedFiles, artifacts.commands, artifacts.docs, artifacts.snippets, tab])

  useEffect(() => {
    const req = c.artifactFocusReq
    const target = req?.id || c.artifactFocusId
    if (!target) return
    const fileMatch = artifacts.files.find((f) => f.id === target)
    if (fileMatch) {
      setTab('files')
      const kind = classifyPreviewKind(fileMatch.ext || fileMatch.name)
      if (req?.preview || prefersPreviewByDefault(kind)) setFileTab('preview')
      if (req?.fullscreen && isRichPreviewKind(kind)) setPreviewFullscreen(true)
    } else if (artifacts.commands.some((cmd) => cmd.id === target)) {
      setTab('commands')
    } else if (
      artifacts.docs.some((d) => d.id === target) ||
      artifacts.snippets.some((s) => s.id === target)
    ) {
      setTab('docs')
    }
    setSelectedId(target)
    if (c.artifactFocusId) c.setArtifactFocusId('')
    if (req) c.setArtifactFocusReq(null)
  }, [c.artifactFocusReq, c.artifactFocusId, artifacts, c])

  useEffect(() => {
    if (!previewFullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewFullscreen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [previewFullscreen])

  const selected = useMemo<ArtifactItem | null>(() => {
    if (!items.length) return null
    return items.find((it) => it.id === selectedId) ?? items[0]
  }, [items, selectedId])

  useEffect(() => {
    setSnippetPreview(false)
    setImgZoom('fit')
    if (!selected || selected.kind !== 'file') return
    const f = selected.data
    setRenderMd(false)
    const kind = classifyPreviewKind(f.ext || f.name)
    if (isRichPreviewKind(kind) && prefersPreviewByDefault(kind)) setFileTab('preview')
    else if (f.edits.some((e) => e.diff)) setFileTab('diff')
    else if (f.latestContent !== undefined) setFileTab('written')
    else setFileTab('disk')
  }, [selected?.id])

  const loadDiskFile = async (filePath: string) => {
    setDiskState({ path: filePath, loading: true })
    try {
      const res = await workspaceFileOp(filePath)
      setDiskState({ path: filePath, loading: false, data: res })
    } catch (e) {
      setDiskState({
        path: filePath,
        loading: false,
        error: e instanceof Error ? e.message : '读取文件失败',
      })
    }
  }

  useEffect(() => {
    if (
      !selected ||
      selected.kind !== 'file' ||
      (fileTab !== 'disk' && fileTab !== 'preview') ||
      selected.data.remoteHost
    ) {
      return
    }
    const p = selected.data.path
    if (diskState?.path === p && (diskState.loading || diskState.data || diskState.error)) return
    void loadDiskFile(p)
  }, [selected?.id, fileTab])

  const renderFilePreview = (
    f: FileArtifact,
    kind: PreviewKind,
    curDisk: typeof diskState,
    fullscreen = false,
  ) => {
    const liveUrl = curDisk?.data?.previewUrl ? withAuthQuery(curDisk.data.previewUrl) : ''
    const textContent = curDisk?.data?.content ?? f.latestContent ?? ''
    if (curDisk?.loading && !liveUrl && !textContent) {
      return (
        <div className="artifact-note loading">
          <Spinner />
          <span>正在加载实时预览…</span>
        </div>
      )
    }
    if (kind === 'html') {
      if (liveUrl) {
        return (
          <iframe
            key={`${f.id}:${previewKey}:${fullscreen ? 'fs' : 'side'}`}
            className="artifact-live-frame"
            src={liveUrl}
            sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-pointer-lock"
            title={f.name}
          />
        )
      }
      if (f.latestContent) {
        return (
          <iframe
            key={`${f.id}:${previewKey}:${fullscreen ? 'fs' : 'side'}`}
            className="artifact-live-frame"
            srcDoc={f.latestContent}
            sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-pointer-lock"
            title={f.name}
          />
        )
      }
    }
    if (kind === 'svg') {
      if (liveUrl) {
        return (
          <iframe
            key={`${f.id}:${previewKey}:${fullscreen ? 'fs' : 'side'}`}
            className="artifact-live-frame artifact-svg-frame"
            src={liveUrl}
            sandbox="allow-scripts"
            title={f.name}
          />
        )
      }
      if (f.latestContent) {
        return (
          <iframe
            key={`${f.id}:${previewKey}:${fullscreen ? 'fs' : 'side'}`}
            className="artifact-live-frame artifact-svg-frame"
            srcDoc={f.latestContent}
            sandbox="allow-scripts"
            title={f.name}
          />
        )
      }
    }
    if (kind === 'image') {
      if (liveUrl) {
        return (
          <div className="artifact-image-stage">
            <img src={liveUrl} alt={f.name} className={imgZoom} />
          </div>
        )
      }
    }
    if (kind === 'pdf' && liveUrl) {
      return <iframe className="artifact-live-frame" src={liveUrl} title={f.name} />
    }
    if (kind === 'video' && liveUrl) {
      return (
        <div className="artifact-media-stage">
          <video controls src={liveUrl} />
        </div>
      )
    }
    if (kind === 'audio' && liveUrl) {
      return (
        <div className="artifact-media-stage">
          <audio controls src={liveUrl} />
        </div>
      )
    }
    if (kind === 'markdown' || kind === 'docx') {
      if (textContent) {
        return (
          <div className="artifact-md-view">
            <Markdown text={textContent} />
          </div>
        )
      }
    }
    if (kind === 'csv' && textContent) {
      const delim: ',' | '\t' = f.ext === '.tsv' ? '\t' : ','
      const rows = parseDelimitedTable(textContent, delim)
      if (rows.length > 0) {
        const head = rows[0]
        const body = rows.slice(1)
        return (
          <div className="artifact-table-wrap">
            <table className="artifact-data-table">
              <thead>
                <tr>
                  {head.map((cell, ci) => (
                    <th key={ci}>{cell}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {body.map((r, ri) => (
                  <tr key={ri}>
                    {head.map((_, ci) => (
                      <td key={ci}>{r[ci] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
    }
    if (kind === 'json' && textContent) {
      let pretty = textContent
      try {
        pretty = JSON.stringify(JSON.parse(textContent), null, 2)
      } catch {}
      return <NumberedCodeView text={pretty} />
    }
    if (curDisk?.error) {
      return (
        <div className="artifact-error">
          <div>{curDisk.error}</div>
          <div className="artifact-note">若文件不在授权工作目录内，可点击「系统打开」或在设置中添加工作目录。</div>
        </div>
      )
    }
    return <div className="artifact-note">暂无可预览内容。</div>
  }

  const jumpToMessage = (messageId: string) => {
    if (!messageId || messageId.startsWith('round:')) {
      c.toast('该内容来自群聊消息')
      return
    }
    c.setAnchor({ message: messageId })
    if (expanded) setExpanded(false)
  }

  const renderDetail = () => {
    if (!selected) {
      return (
        <div className="artifacts-empty">
          <FileCode2 size={32} />
          <strong>暂无产出与代码改动</strong>
          <p>当助理在当前对话中写入或修改文件、执行代码指令、归档文档或输出代码块时，这里会完整汇总并支持查看 Diff 与磁盘全文。</p>
        </div>
      )
    }

    if (selected.kind === 'file') {
      const f = selected.data
      const kind = classifyPreviewKind(f.ext || f.name)
      const canPreview = isRichPreviewKind(kind)
      const isMd = kind === 'markdown' || kind === 'docx'
      const curDisk = diskState?.path === f.path ? diskState : null
      const liveUrl = curDisk?.data?.previewUrl ? withAuthQuery(curDisk.data.previewUrl) : ''
      const activeText =
        fileTab === 'disk' || fileTab === 'preview'
          ? curDisk?.data?.content ?? f.latestContent ?? ''
          : fileTab === 'written'
            ? f.latestContent ?? ''
            : f.edits.map((e) => e.diff).filter(Boolean).join('\n\n')
      return (
        <div className="artifact-detail">
          <div className="artifact-detail-head">
            <div className="artifact-detail-title">
              <strong title={f.path}>{f.name}</strong>
              <span className={'artifact-status-pill act-' + f.action}>
                {FILE_ACTION_LABEL[f.action]}
              </span>
              {(f.addedLines > 0 || f.removedLines > 0) && (
                <span className="trace-diff-stat">
                  <i className="add">+{f.addedLines}</i>
                  <i className="del">-{f.removedLines}</i>
                </span>
              )}
              {f.editCount > 1 && <small>{f.editCount} 次操作</small>}
            </div>
            <div className="artifact-detail-path" title={f.path}>
              {f.remoteHost ? `[SSH: ${f.remoteHost}] ` : ''}
              {f.path}
            </div>
            <div className="artifact-detail-actions">
              <div className="artifact-subtabs" role="tablist" aria-label="文件视图">
                {canPreview && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fileTab === 'preview'}
                    className={fileTab === 'preview' ? 'active' : ''}
                    onClick={() => setFileTab('preview')}
                  >
                    <Eye size={13} />
                    <span>实时预览</span>
                  </button>
                )}
                {f.edits.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fileTab === 'diff'}
                    className={fileTab === 'diff' ? 'active' : ''}
                    onClick={() => setFileTab('diff')}
                  >
                    <FileDiff size={13} />
                    <span>改动 Diff</span>
                  </button>
                )}
                {f.latestContent !== undefined && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fileTab === 'written'}
                    className={fileTab === 'written' ? 'active' : ''}
                    onClick={() => setFileTab('written')}
                  >
                    <FileCode2 size={13} />
                    <span>写入内容</span>
                  </button>
                )}
                {!f.remoteHost && !curDisk?.data?.isBinary && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fileTab === 'disk'}
                    className={fileTab === 'disk' ? 'active' : ''}
                    onClick={() => setFileTab('disk')}
                  >
                    <FileText size={13} />
                    <span>磁盘完整文件</span>
                  </button>
                )}
              </div>
              <div className="artifact-btn-row">
                {canPreview && (
                  <button
                    type="button"
                    className="subtle small primary-outline"
                    onClick={() => {
                      setFileTab('preview')
                      setPreviewFullscreen(true)
                    }}
                  >
                    <Maximize2 size={12} />
                    <span>全屏预览</span>
                  </button>
                )}
                {fileTab === 'preview' && kind === 'image' && liveUrl && (
                  <button
                    type="button"
                    className="subtle small"
                    onClick={() => setImgZoom((z) => (z === 'fit' ? 'actual' : 'fit'))}
                  >
                    {imgZoom === 'fit' ? '原始尺寸' : '适应窗口'}
                  </button>
                )}
                {fileTab === 'preview' && liveUrl && (
                  <a
                    className="subtle small artifact-link-btn"
                    href={liveUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={12} />
                    <span>新标签页</span>
                  </a>
                )}
                {isMd && fileTab !== 'diff' && fileTab !== 'preview' && (
                  <button
                    type="button"
                    className={'subtle small' + (renderMd ? ' active' : '')}
                    onClick={() => setRenderMd((v) => !v)}
                  >
                    {renderMd ? '看源码' : '渲染预览'}
                  </button>
                )}
                {(fileTab === 'disk' || fileTab === 'preview') && !f.remoteHost && (
                  <button
                    type="button"
                    className="subtle small"
                    disabled={curDisk?.loading}
                    onClick={() => {
                      setPreviewKey((k) => k + 1)
                      void loadDiskFile(f.path)
                    }}
                  >
                    <RefreshCw size={12} />
                    <span>刷新</span>
                  </button>
                )}
                {!curDisk?.data?.isBinary && (
                  <button
                    type="button"
                    className="subtle small"
                    disabled={!activeText}
                    onClick={() => void c.copy(activeText)}
                  >
                    <Copy size={12} />
                    <span>复制</span>
                  </button>
                )}
                {curDisk?.data?.isBinary && liveUrl ? (
                  <a className="subtle small artifact-link-btn" href={liveUrl} download={f.name}>
                    <Download size={12} />
                    <span>下载</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    className="subtle small"
                    disabled={!activeText}
                    onClick={() =>
                      download(
                        fileTab === 'diff' ? `${f.name}.diff` : f.name,
                        activeText,
                      )
                    }
                  >
                    <Download size={12} />
                    <span>下载</span>
                  </button>
                )}
                {!f.remoteHost && (
                  <>
                    <button
                      type="button"
                      className="subtle small"
                      onClick={() =>
                        void openFileOp(f.path).catch((e) =>
                          c.toast(e instanceof Error ? e.message : '无法用系统应用打开'),
                        )
                      }
                    >
                      <ExternalLink size={12} />
                      <span>系统打开</span>
                    </button>
                    <button
                      type="button"
                      className="subtle small"
                      onClick={() =>
                        void revealFileOp(f.path).catch((e) =>
                          c.toast(e instanceof Error ? e.message : '无法打开所在目录'),
                        )
                      }
                    >
                      <FolderOpen size={12} />
                      <span>打开目录</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="subtle small"
                  onClick={() => jumpToMessage(f.lastMessageId)}
                >
                  <LocateFixed size={12} />
                  <span>定位消息</span>
                </button>
              </div>
            </div>
          </div>

          <div
            className={
              'artifact-detail-body' + (fileTab === 'preview' ? ' artifact-preview-stage' : '')
            }
          >
            {fileTab === 'preview' && canPreview && renderFilePreview(f, kind, curDisk, false)}

            {fileTab === 'diff' && (
              <div className="artifact-diff-list">
                {(() => {
                  const reversed = [...f.edits].reverse()
                  const foldOlder = reversed.length > 4
                  const renderBody = (edit: (typeof reversed)[number]) =>
                    edit.diff ? (
                      <DiffCodeView text={edit.diff} />
                    ) : (
                      <div className="artifact-note">该次操作未记录差异明细，可切换到「写入内容」或「磁盘完整文件」。</div>
                    )
                  return reversed.map((edit, idx) => {
                    const label = `#${f.edits.length - idx} · ${FILE_ACTION_LABEL[edit.action]}${
                      typeof edit.replacements === 'number' ? `（替换 ${edit.replacements} 处）` : ''
                    }`
                    if (foldOlder && idx >= 3) {
                      return (
                        <details className="artifact-edit-block artifact-op-fold" key={edit.id}>
                          <summary className="artifact-edit-meta">
                            <strong>{label}</strong>
                            <span className="trace-diff-stat">
                              <i className="add">+{edit.added}</i>
                              <i className="del">-{edit.removed}</i>
                            </span>
                          </summary>
                          {renderBody(edit)}
                        </details>
                      )
                    }
                    return (
                      <div className="artifact-edit-block" key={edit.id}>
                        <div className="artifact-edit-meta">
                          <strong>{label}</strong>
                          <span className="trace-diff-stat">
                            <i className="add">+{edit.added}</i>
                            <i className="del">-{edit.removed}</i>
                          </span>
                        </div>
                        {renderBody(edit)}
                      </div>
                    )
                  })
                })()}
              </div>
            )}

            {fileTab === 'written' && f.latestContent !== undefined && (
              renderMd && isMd ? (
                <div className="artifact-md-view">
                  <Markdown text={f.latestContent} />
                </div>
              ) : (
                <NumberedCodeView text={f.latestContent} />
              )
            )}

            {fileTab === 'disk' && !f.remoteHost && (
              <>
                {curDisk?.loading && (
                  <div className="artifact-note loading">
                    <Spinner />
                    <span>正在读取磁盘完整文件…</span>
                  </div>
                )}
                {curDisk?.error && <div className="artifact-error">{curDisk.error}</div>}
                {curDisk?.data && (
                  <>
                    <div className="artifact-disk-meta">
                      <span>{curDisk.data.lines} 行</span>
                      <span>{(curDisk.data.size / 1024).toFixed(curDisk.data.size < 1024 ? 2 : 1)} KB</span>
                      {curDisk.data.truncated && <b className="artifact-warn-tag">文件过大，已截断至前 300KB</b>}
                    </div>
                    {renderMd && isMd ? (
                      <div className="artifact-md-view">
                        <Markdown text={curDisk.data.content} />
                      </div>
                    ) : (
                      <NumberedCodeView text={curDisk.data.content} />
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )
    }

    if (selected.kind === 'command') {
      const cmd = selected.data
      return (
        <div className="artifact-detail">
          <div className="artifact-detail-head">
            <div className="artifact-detail-title">
              <TerminalSquare size={15} />
              <strong>{TOOL_LABEL[cmd.tool]} 指令</strong>
              {typeof cmd.exitCode === 'number' && (
                <span className={'artifact-status-pill ' + (cmd.exitCode === 0 ? 'act-created' : 'act-error')}>
                  exit {cmd.exitCode}
                </span>
              )}
              {typeof cmd.durationMs === 'number' && <small>{cmd.durationMs}ms</small>}
            </div>
            {cmd.meta.length > 0 && <div className="artifact-detail-path">{cmd.meta.join(' · ')}</div>}
            <div className="artifact-btn-row">
              <button type="button" className="subtle small" onClick={() => void c.copy(cmd.code)}>
                <Copy size={12} />
                <span>复制指令</span>
              </button>
              {cmd.output && (
                <button type="button" className="subtle small" onClick={() => void c.copy(cmd.output)}>
                  <Copy size={12} />
                  <span>复制输出</span>
                </button>
              )}
              <button type="button" className="subtle small" onClick={() => jumpToMessage(cmd.messageId)}>
                <LocateFixed size={12} />
                <span>定位消息</span>
              </button>
            </div>
          </div>
          <div className="artifact-detail-body artifact-cmd-body">
            <section>
              <h4>执行代码 / 指令</h4>
              <NumberedCodeView text={cmd.code || '(空)'} />
            </section>
            <section>
              <h4>完整输出</h4>
              {cmd.output ? (
                <pre className="artifact-output-pre">{cmd.output}</pre>
              ) : (
                <div className="artifact-note">(无输出)</div>
              )}
            </section>
          </div>
        </div>
      )
    }

    if (selected.kind === 'doc') {
      const doc = selected.data
      return (
        <div className="artifact-detail">
          <div className="artifact-detail-head">
            <div className="artifact-detail-title">
              <FileText size={15} />
              <strong>{doc.name}</strong>
              <span className="artifact-status-pill act-created">
                {doc.source === 'job_report' ? '任务报告' : doc.shared ? '共享文档' : '项目文档'}
              </span>
              <small>{doc.text.length} 字</small>
            </div>
            <div className="artifact-btn-row">
              <button
                type="button"
                className={'subtle small' + (renderMd ? ' active' : '')}
                onClick={() => setRenderMd((v) => !v)}
              >
                {renderMd ? '渲染预览' : '看源码'}
              </button>
              <button type="button" className="subtle small" onClick={() => void c.copy(doc.text)}>
                <Copy size={12} />
                <span>复制</span>
              </button>
              <button
                type="button"
                className="subtle small"
                onClick={() =>
                  download(doc.name.endsWith('.md') ? doc.name : `${doc.name}.md`, doc.text)
                }
              >
                <Download size={12} />
                <span>下载 .md</span>
              </button>
              <button type="button" className="subtle small" onClick={() => jumpToMessage(doc.messageId)}>
                <LocateFixed size={12} />
                <span>定位消息</span>
              </button>
            </div>
          </div>
          <div className="artifact-detail-body">
            {renderMd ? (
              <NumberedCodeView text={doc.text} />
            ) : (
              <div className="artifact-md-view">
                <Markdown text={doc.text} />
              </div>
            )}
          </div>
        </div>
      )
    }

    const snip = selected.data
    const langLower = snip.language.toLowerCase()
    const ext = LANG_EXT_MAP[langLower] || 'txt'
    const canLiveSnip = langLower === 'html' || langLower === 'htm' || langLower === 'svg'
    return (
      <div className="artifact-detail">
        <div className="artifact-detail-head">
          <div className="artifact-detail-title">
            <Code2 size={15} />
            <strong>{snip.title}</strong>
            <span className="artifact-status-pill act-edited">{snip.language}</span>
            <small>{snip.lines} 行</small>
          </div>
          <div className="artifact-btn-row">
            {canLiveSnip && (
              <button
                type="button"
                className={'subtle small' + (snippetPreview ? ' active' : '')}
                onClick={() => setSnippetPreview((v) => !v)}
              >
                <Eye size={12} />
                <span>{snippetPreview ? '看源码' : '实时预览'}</span>
              </button>
            )}
            <button type="button" className="subtle small" onClick={() => void c.copy(snip.code)}>
              <Copy size={12} />
              <span>复制</span>
            </button>
            <button
              type="button"
              className="subtle small"
              onClick={() => download(`snippet-${snip.lines}lines.${ext}`, snip.code)}
            >
              <Download size={12} />
              <span>下载</span>
            </button>
            <button type="button" className="subtle small" onClick={() => jumpToMessage(snip.messageId)}>
              <LocateFixed size={12} />
              <span>定位消息</span>
            </button>
          </div>
        </div>
        <div className={'artifact-detail-body' + (canLiveSnip && snippetPreview ? ' artifact-preview-stage' : '')}>
          {canLiveSnip && snippetPreview ? (
            <iframe
              className="artifact-live-frame"
              srcDoc={snip.code}
              sandbox="allow-scripts allow-forms allow-modals"
              title={snip.title}
            />
          ) : (
            <NumberedCodeView text={snip.code} />
          )}
        </div>
      </div>
    )
  }

  const counts = artifacts.counts
  return (
    <aside
      className={'artifacts-panel' + (expanded ? ' expanded' : '')}
      aria-label="本会话产出与代码改动"
    >
      <div className="artifacts-head">
        <div className="artifacts-title-block">
          <div className="artifacts-title-row">
            <FileCode2 size={16} />
            <strong>本会话产出与改动</strong>
          </div>
          <div className="artifacts-summary-pills">
            <span>{counts.files} 文件</span>
            {(counts.addedLines > 0 || counts.removedLines > 0) && (
              <span className="trace-diff-stat">
                <i className="add">+{counts.addedLines}</i>
                <i className="del">-{counts.removedLines}</i>
              </span>
            )}
            <span>{counts.commands} 指令</span>
            <span>{counts.docs + counts.snippets} 文档/片段</span>
          </div>
        </div>
        <div className="artifacts-head-tools">
          <Icon
            label={expanded ? '还原分栏' : '最大化查看'}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </Icon>
          <Icon label="关闭产出面板" onClick={c.closeArtifacts}>
            <X size={16} />
          </Icon>
        </div>
      </div>

      <div className="artifacts-filter-tabs" role="tablist" aria-label="产出分类">
        {(
          [
            ['all', `全部 (${counts.total})`],
            ['files', `文件与改动 (${counts.files})`],
            ['commands', `执行代码 (${counts.commands})`],
            ['docs', `文档与片段 (${counts.docs + counts.snippets})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'active' : ''}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {items.length > 0 && (
        <div className="artifacts-list" role="listbox" aria-label="产出列表">
          {items.map((it) => {
            const active = selected?.id === it.id
            if (it.kind === 'file') {
              const f = it.data
              return (
                <button
                  key={it.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={'artifact-item' + (active ? ' active' : '')}
                  onClick={() => setSelectedId(it.id)}
                >
                  <FileDiff size={14} className="artifact-item-icon" />
                  <span className="artifact-item-meta">
                    <strong>{f.name}</strong>
                    <small>{f.dir || f.path}</small>
                  </span>
                  <span className="artifact-item-right">
                    <span className="trace-diff-stat">
                      <i className="add">+{f.addedLines}</i>
                      <i className="del">-{f.removedLines}</i>
                    </span>
                    <small>{FILE_ACTION_LABEL[f.action]}</small>
                  </span>
                </button>
              )
            }
            if (it.kind === 'command') {
              const cmd = it.data
              return (
                <button
                  key={it.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={'artifact-item' + (active ? ' active' : '')}
                  onClick={() => setSelectedId(it.id)}
                >
                  <TerminalSquare size={14} className="artifact-item-icon" />
                  <span className="artifact-item-meta">
                    <strong>{TOOL_LABEL[cmd.tool]}</strong>
                    <small>{cmd.preview}</small>
                  </span>
                  <span className="artifact-item-right">
                    {typeof cmd.exitCode === 'number' && (
                      <small className={cmd.exitCode === 0 ? 'ok' : 'err'}>exit {cmd.exitCode}</small>
                    )}
                  </span>
                </button>
              )
            }
            if (it.kind === 'doc') {
              const doc = it.data
              return (
                <button
                  key={it.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={'artifact-item' + (active ? ' active' : '')}
                  onClick={() => setSelectedId(it.id)}
                >
                  <FileText size={14} className="artifact-item-icon" />
                  <span className="artifact-item-meta">
                    <strong>{doc.name}</strong>
                    <small>{doc.source === 'job_report' ? '任务报告' : '归档文档'}</small>
                  </span>
                  <span className="artifact-item-right">
                    <small>{doc.text.length} 字</small>
                  </span>
                </button>
              )
            }
            const snip = it.data
            return (
              <button
                key={it.id}
                type="button"
                role="option"
                aria-selected={active}
                className={'artifact-item' + (active ? ' active' : '')}
                onClick={() => setSelectedId(it.id)}
              >
                <Code2 size={14} className="artifact-item-icon" />
                <span className="artifact-item-meta">
                  <strong>{snip.title}</strong>
                  <small>{snip.language}</small>
                </span>
                <span className="artifact-item-right">
                  <small>{snip.lines} 行</small>
                </span>
              </button>
            )
          })}
        </div>
      )}

      {renderDetail()}

      {previewFullscreen && selected?.kind === 'file' && (() => {
        const f = selected.data
        const kind = classifyPreviewKind(f.ext || f.name)
        const curDisk = diskState?.path === f.path ? diskState : null
        const liveUrl = curDisk?.data?.previewUrl ? withAuthQuery(curDisk.data.previewUrl) : ''
        return (
          <div
            className="artifact-preview-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`全屏预览 ${f.name}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) setPreviewFullscreen(false)
            }}
          >
            <div className="artifact-preview-modal">
              <div className="artifact-preview-modal-head">
                <div className="artifact-preview-modal-title">
                  <Eye size={16} />
                  <strong>{f.name}</strong>
                  <small title={f.path}>{f.path}</small>
                </div>
                <div className="artifact-btn-row">
                  {kind === 'image' && liveUrl && (
                    <button
                      type="button"
                      className="subtle small"
                      onClick={() => setImgZoom((z) => (z === 'fit' ? 'actual' : 'fit'))}
                    >
                      {imgZoom === 'fit' ? '原始尺寸' : '适应窗口'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="subtle small"
                    onClick={() => {
                      setPreviewKey((k) => k + 1)
                      if (!f.remoteHost) void loadDiskFile(f.path)
                    }}
                  >
                    <RefreshCw size={12} />
                    <span>刷新</span>
                  </button>
                  {liveUrl && (
                    <a className="subtle small artifact-link-btn" href={liveUrl} target="_blank" rel="noreferrer">
                      <ExternalLink size={12} />
                      <span>新标签页</span>
                    </a>
                  )}
                  {!f.remoteHost && (
                    <>
                      <button
                        type="button"
                        className="subtle small"
                        onClick={() =>
                          void openFileOp(f.path).catch((e) =>
                            c.toast(e instanceof Error ? e.message : '无法用系统应用打开'),
                          )
                        }
                      >
                        <ExternalLink size={12} />
                        <span>系统打开</span>
                      </button>
                      <button
                        type="button"
                        className="subtle small"
                        onClick={() =>
                          void revealFileOp(f.path).catch((e) =>
                            c.toast(e instanceof Error ? e.message : '无法打开所在目录'),
                          )
                        }
                      >
                        <FolderOpen size={12} />
                        <span>打开目录</span>
                      </button>
                    </>
                  )}
                  <Icon label="关闭全屏预览 (Esc)" onClick={() => setPreviewFullscreen(false)}>
                    <X size={18} />
                  </Icon>
                </div>
              </div>
              <div className="artifact-preview-modal-body">
                {renderFilePreview(f, kind, curDisk, true)}
              </div>
            </div>
          </div>
        )
      })()}
    </aside>
  )
}
