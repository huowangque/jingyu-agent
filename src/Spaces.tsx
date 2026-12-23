import { useRef, useState } from 'react'
import {
  Archive,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Circle,
  ClipboardList,
  Copy,
  FilePlus2,
  FileText,
  FolderClosed,
  FolderOpen,
  HardDrive,
  Lock,
  Plus,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
  UsersRound,
} from 'lucide-react'
import { useApp } from './controller'
import { Face } from './Faces'
import { Dialog, Empty, Field, Icon, Spinner, Switch } from './ui'
import { blankTask, clip, newRecord, rows, type Row, type Edit } from './types'
import { documentsForProject, shared, SHARED_LIBRARY } from './company'
import { type Work } from './engine'
import { desktop, download } from './api'
import { readAttachment, supported } from './files'
import { readableTime, when } from './time'

type Part = 'document' | 'task' | 'folder'
type Doc = Row<'document'>
const errMsg = (e: unknown) => (e instanceof Error ? e.message : '没有完成此操作。')
export function Spaces() {
  const c = useApp(),
    { w, ag } = c
  const [source, setSource] = useState(w.scope)
  const [part, setPart] = useState<Part>('document')
  const [action, setAction] = useState<Part>()
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const [editor, setEditor] = useState<{ doc?: Doc; title: string; body: string }>()
  const [read, setRead] = useState<Doc>()
  const file = useRef<HTMLInputElement>(null)
  const own = w.scope === source,
    common = source === shared,
    foreign = !common && !own
  const member = w.activePeople.find((p) => p.id === source)
  const spaceProjectId = member?.profile.projectId ?? ''
  const title = common ? '团队共享' : (member?.profile.name ?? '未同步')
  const data = w.all.filter((r) => (r.scope ?? '') === source)
  const rawDocs = common
    ? documentsForProject(w.all, w.people, SHARED_LIBRARY, false)
    : documentsForProject(w.all, w.people, spaceProjectId, false)
  const rawTasks = rows(data, 'task')
  const keyword = query.toLowerCase().trim()
  const docs = rawDocs.filter((m) => (m.data.name + ' ' + m.data.text).toLowerCase().includes(keyword))
  const tasks = rawTasks
    .filter((t) => (t.data.text + ' ' + t.data.note).toLowerCase().includes(keyword))
    .sort((a, b) => Number(a.data.done) - Number(b.data.done))
  const ready = w.status?.mode === 'desktop'
  const activeFiles = rawDocs.filter((m) => m.data.active).length
  const canRun =
    part === 'folder' ? ag.board.folder : part === 'document' ? !!activeFiles : !!rawTasks.length
  const change = (id: string) => {
    setSource(id)
    setQuery('')
    setNote('')
    setEditor(undefined)
    setRead(undefined)
  }
  const switchPart = (to: Part) => {
    setPart(to)
    setNote('')
    setQuery('')
  }
  const saveDoc = async () => {
    if (!editor || !editor.body.trim() || !editor.title.trim() || foreign || loading) return
    const { doc, title, body } = editor
    setLoading(true)
    try {
      const data = { ...doc?.data, name: title.trim(), text: body, active: doc?.data.active ?? true }
      if (!common && data.projectId === undefined) data.projectId = spaceProjectId
      if (
        await w.rawCommit({
          ...newRecord('document', data, doc?.id),
          expected: doc?.version ?? '',
          scope: doc ? (doc.scope ?? '') : source,
        })
      ) {
        setEditor(undefined)
        setQuery('')
        c.toast(common ? '文件已保存到共享空间' : '文件已保存')
      }
    } finally {
      setLoading(false)
    }
  }
  const upload = async (files: File[]) => {
    if (!files.length || loading || foreign) return
    setLoading(true)
    setNote('')
    try {
      if (files.length > 8) throw Error('一次最多添加 8 个文件。')
      const edits: Edit[] = []
      for (const f of files) {
        const result = await readAttachment(f)
        const docData: {
          text: string
          name: string
          active: boolean
          clipped?: boolean
          projectId?: string
        } = {
          text: result.content,
          name: f.name,
          active: true,
          clipped: result.clipped,
        }
        if (!common) docData.projectId = spaceProjectId
        edits.push({
          ...newRecord('document', docData),
          scope: source,
        })
      }
      if (await w.rawCommit(...edits)) {
        setQuery('')
        c.toast('已添加 ' + edits.length + ' 份文件到' + title + '工作空间')
      }
    } catch (e) {
      setNote(errMsg(e))
    } finally {
      setLoading(false)
    }
  }
  const transfer = (r: Doc | Row<'task'>) => {
    const target = common ? w.scope : shared
    const label = common ? '复制到' + w.profile.name : '共享副本'
    c.setModal({
      type: 'confirm',
      title: label,
      body: common
        ? '在你的助理空间保留一份单独的副本。'
        : '所有助理都可以读取并使用这个副本。以后的编辑互不影响。',
      ok: label,
      run: async () => {
        const copy =
          r.kind === 'task'
            ? newRecord('task', { ...r.data, note: r.data.note })
            : newRecord('document', {
                name: r.data.name,
                text: r.data.text,
                active: true,
                clipped: r.data.clipped,
                generated: r.data.generated,
                ...(common ? { projectId: w.profile.projectId ?? '' } : {}),
              })
        const created = { ...copy, scope: target }
        if (await w.rawCommit(created)) c.toast('已保存副本', () => change(target), '查看')
      },
    })
  }
  const openFolder = () => void desktop('folder', source).catch((e) => setNote(errMsg(e)))
  const create = () => {
    if (part === 'task') c.setModal({ type: 'task', scope: source, value: blankTask })
    else setEditor({ title: '', body: '' })
  }
  return (
    <div className="page">
      <div className="page-inner space-page">
        <div className="page-head">
          <div>
            <h1>工作空间</h1>
            <p>
              由{w.profile.name}处理 · {ag.remote ? 'Linux 云端' : ready ? '本机' : '当前服务器'}
            </p>
          </div>
          <button className="subtle small" onClick={() => c.company()}>
            <UsersRound />
            {w.common.name}
          </button>
        </div>
        <div className="space-selector">
          <button aria-pressed={own} onClick={() => change(w.scope)}>
            <Face avatar={w.profile.avatar} size={28} />
            {w.profile.name}
          </button>
          <button aria-pressed={common} onClick={() => change(shared)}>
            <UsersRound size={19} />
            团队共享
          </button>
          {w.activePeople.length > 1 && (
            <label className={'other-workspace' + (foreign ? ' on' : '')}>
              <Lock size={15} />
              <span>{foreign ? title + ' · 只读' : '其他助理'}</span>
              <ChevronDown size={14} />
              <select
                aria-label="查看其他助理的工作空间"
                value={foreign ? source : 'choose'}
                onChange={(e) => change(e.target.value)}
              >
                <option value="choose" disabled>
                  其他助理
                </option>
                {w.activePeople
                  .filter((m) => m.id !== w.scope)
                  .map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.profile.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
        </div>
        <div className="space-banner">
          {common ? <UsersRound /> : <Lock />}
          <span>
            {common
              ? '这里的文件和待办由所有助理共用。私有资料需要你主动共享。'
              : own
                ? '当前只供' + w.profile.name + '使用。分享副本后，其他助理可以在团队共享空间读取。'
                : '你正在查看' +
                  title +
                  '的工作空间。' +
                  w.profile.name +
                  '还不能读取这里的内容，需由你指定本次范围。'}
          </span>
        </div>
        <div className="pane space-card">
          <div className="spread space-tabs">
            <div className="tabs">
              <button
                className={part === 'document' ? 'chosen' : ''}
                onClick={() => switchPart('document')}
              >
                <FolderClosed />
                文件 <small>{rawDocs.length}</small>
              </button>
              <button className={part === 'task' ? 'chosen' : ''} onClick={() => switchPart('task')}>
                <ClipboardList />
                待办 <small>{rawTasks.length}</small>
              </button>
              {ready && (
                <button
                  className={part === 'folder' ? 'chosen' : ''}
                  onClick={() => switchPart('folder')}
                >
                  <HardDrive />
                  本机文件
                </button>
              )}
            </div>
            {part !== 'folder' && (
              <label className="space-search">
                <Search size={16} />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索当前空间"
                  aria-label="搜索工作空间"
                />
              </label>
            )}
          </div>
          <div className="spread space-controls">
            <div className="row-buttons tight">
              {!foreign && part !== 'folder' && (
                <button className="soft-blue small" onClick={create}>
                  <Plus />
                  {part === 'task' ? '新建待办' : '新建文档'}
                </button>
              )}
              {!foreign && part === 'document' && (
                <button className="bare small" disabled={loading} onClick={() => file.current?.click()}>
                  {loading ? <Spinner /> : <Upload />}上传文件
                </button>
              )}
              {part === 'folder' && (
                <button className="soft-blue small" onClick={openFolder}>
                  <FolderOpen />
                  打开本机文件夹
                </button>
              )}
              {!own && part !== 'folder' && canRun && (
                <button className="bare small" onClick={() => c.cite({ scope: source, kind: part })}>
                  <BookOpen />
                  挑选引用
                </button>
              )}
            </div>
            <button
              className="primary small"
              disabled={!canRun || ag.pending}
              onClick={() => setAction(part)}
            >
              <ShieldCheck />
              交给{w.profile.name}读取
            </button>
          </div>
          <input
            type="file"
            ref={file}
            hidden
            multiple
            accept={supported}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              void upload(files)
            }}
          />
          {note && <p className="error">{note}</p>}
          {part === 'folder' ? (
            <div className="folder-note">
              <HardDrive size={36} />
              <strong>{title}的本机工作文件夹</strong>
              <p>
                Windows
                为每位助理和团队共享空间分别保留目录。仅处理当前目录的文件，不读取子目录。文本、Markdown、CSV
                和 TSV 可直接读取。其他格式请上传提取。
              </p>
              {!ag.board.folder && <p>本机目录不会同步到云端。请先在任务中心切换到本机。</p>}
              {own && ag.board.folder && (
                <button className="subtle small" onClick={() => c.openAgent({ mode: 'organize' })}>
                  <Archive />
                  按类型整理
                </button>
              )}
            </div>
          ) : part === 'document' ? (
            <>
              {docs.length ? (
                docs.map((doc) => (
                  <div className="doc-row" key={doc.id}>
                    <span className="mini-icon">
                      <FileText />
                    </span>
                    <button className="doc-main" onClick={() => setRead(doc)}>
                      <strong>{doc.data.name}</strong>
                      <small>
                        {doc.data.generated ? '成果 · ' : ''}
                        {doc.data.text.length.toLocaleString()} 字 · {readableTime(new Date(doc.at))}{' '}
                        {doc.data.clipped ? '· 节选' : ''} {!doc.data.active ? '· 已停用' : ''}
                      </small>
                    </button>
                    {!foreign && (
                      <>
                        <Switch
                          label={'允许读取 ' + doc.data.name}
                          value={doc.data.active}
                          set={(active) =>
                            void w.rawCommit({
                              ...doc,
                              scope: doc.scope ?? '',
                              data: { ...doc.data, active },
                              expected: doc.version,
                            })
                          }
                        />
                        <Icon
                          label={common ? '复制到个人空间' : '共享文档副本'}
                          onClick={() => transfer(doc)}
                        >
                          {common ? <Copy /> : <Share2 />}
                        </Icon>
                        <Icon label="删除文档" onClick={() => void c.removeRow(doc)}>
                          <Trash2 />
                        </Icon>
                      </>
                    )}
                    <Icon label="查看文档" onClick={() => setRead(doc)}>
                      <ArrowUpRight />
                    </Icon>
                  </div>
                ))
              ) : (
                <Empty
                  icon={FilePlus2}
                  title={query ? '这个空间没有匹配的文件' : '还没有文件'}
                  desc={
                    common
                      ? '在这里添加资料，所有成员就都能使用。'
                      : foreign
                        ? '其他空间里的内容不会出现在这里。'
                        : '上传文件、记下想法或归档任务报告。'
                  }
                />
              )}
            </>
          ) : (
            <>
              {tasks.length ? (
                tasks.map((t) => (
                  <div className="doc-row" key={t.id}>
                    <Icon
                      label={t.data.done ? '标为待办' : '标为完成'}
                      disabled={foreign}
                      onClick={() => void c.toggleTask(t)}
                    >
                      {t.data.done ? <CheckCircle2 color="#17ac71" /> : <Circle />}
                    </Icon>
                    <button
                      className="doc-main"
                      onClick={() =>
                        foreign
                          ? c.setModal({
                              type: 'text',
                              title: t.data.text,
                              body: t.data.note || '没有备注',
                            })
                          : c.setModal({ type: 'task', scope: source, id: t.id, value: t.data })
                      }
                    >
                      <strong>{t.data.text}</strong>
                      <small>
                        {when(t.data)} {t.data.note ? clip(t.data.note, 40) : ''}
                      </small>
                    </button>
                    {!foreign && (
                      <>
                        <Icon
                          label={common ? '复制到个人待办' : '共享待办副本'}
                          onClick={() => transfer(t)}
                        >
                          {common ? <Copy /> : <Share2 />}
                        </Icon>
                        <Icon label="删除待办" onClick={() => void c.removeRow(t)}>
                          <Trash2 />
                        </Icon>
                      </>
                    )}
                  </div>
                ))
              ) : (
                <Empty
                  icon={ClipboardList}
                  title={query ? '没找到相关待办' : '还没有待办'}
                  desc={common ? '可以在这里记录需要大家跟进的事项。' : '只显示属于这个空间的任务。'}
                />
              )}
            </>
          )}
        </div>
        {part === 'document' && (
          <small className="subtext">
            支持 Word、Excel、PPT、PDF 和文本文件。每份最多 12 MB，保留提取的文字。
          </small>
        )}
        {editor && (
          <Dialog
            title={editor.doc ? '编辑文档' : '新建文档'}
            icon={FilePlus2}
            close={() => setEditor(undefined)}
            footer={
              <>
                <button className="subtle" onClick={() => setEditor(undefined)}>
                  取消
                </button>
                <button
                  className="primary"
                  disabled={loading || !editor.body.trim() || !editor.title.trim()}
                  onClick={() => void saveDoc()}
                >
                  {common ? '保存到共享空间' : '保存文档'}
                </button>
              </>
            }
          >
            <div className="person-editor">
              <Field name="文件名">
                <input
                  data-autofocus
                  value={editor.title}
                  maxLength={180}
                  onChange={(e) => setEditor({ ...editor, title: e.target.value })}
                />
              </Field>
              <Field name="正文">
                <textarea
                  rows={10}
                  value={editor.body}
                  maxLength={240000}
                  onChange={(e) => setEditor({ ...editor, body: e.target.value })}
                />
              </Field>
              <small className="meta">
                保存到 {title}
                {common ? '，所有助理可读取' : ''}
              </small>
            </div>
          </Dialog>
        )}
        {read && (
          <Dialog
            className="output-dialog"
            title={read.data.name}
            icon={FileText}
            close={() => setRead(undefined)}
            footer={
              <>
                {!foreign && (
                  <button
                    className="bare small"
                    onClick={() => {
                      setEditor({ doc: read, title: read.data.name, body: read.data.text })
                      setRead(undefined)
                    }}
                  >
                    编辑文档
                  </button>
                )}
                <button
                  className="subtle small"
                  onClick={() => download(read.data.name + '.txt', read.data.text)}
                >
                  下载文本
                </button>
                <button
                  className="primary small"
                  disabled={!read.data.active}
                  onClick={() => {
                    setRead(undefined)
                    c.talk()
                    c.setCitation({
                      label: title + ' · ' + clip(read.data.name, 80),
                      kind: 'document',
                      scope: source,
                      excerpt: read.data.text.slice(0, 12000),
                    })
                  }}
                >
                  本次引用{read.data.text.length > 12000 ? '前 12,000 字' : ''}
                </button>
              </>
            }
          >
            <pre className="space-preview">{read.data.text}</pre>
          </Dialog>
        )}
        {action && (
          <ReadAccess
            source={source}
            name={title}
            part={action}
            close={() => setAction(undefined)}
            n={action === 'task' ? rawTasks.length : activeFiles}
          />
        )}
      </div>
    </div>
  )
}
function ReadAccess({
  source,
  name,
  part,
  n,
  close,
}: {
  source: string
  name: string
  part: Part
  n: number
  close: () => void
}) {
  const c = useApp(),
    { w, ag } = c
  const [goal, setGoal] = useState(
    part === 'task'
      ? '帮我核对这个空间的待办、近期安排和时间冲突。'
      : '整理这份工作空间中的可用资料，提取关键结论和需要跟进的事项。',
  )
  const [ai, setAI] = useState(false)
  const hasKey = ag.remote
    ? ag.board.key
    : w.session || w.status?.key === 'device' || w.status?.key === 'server'
  const submit = async () => {
    const work: Work = {
      readSpace: source,
      mode: part === 'task' ? 'brief' : 'digest',
      model: c.profile.model,
      effort: c.profile.effort,
      access: {
        browser: false,
        mail: false,
        agenda: part === 'task',
        library: part === 'document',
        folder: part === 'folder',
        web: false,
        memory: false,
      },
      goal: goal.trim(),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      auto: false,
      archive: false,
      follow: false,
      builtin: !ai,
      readOnly: true,
    }
    if (await c.runJob({ action: 'start', work })) close()
  }
  return (
    <Dialog
      title="核对本次读取范围"
      icon={ShieldCheck}
      close={close}
      footer={
        <>
          <button className="subtle" onClick={close}>
            取消
          </button>
          <button
            className="primary"
            disabled={ag.pending || !goal.trim()}
            onClick={() => void submit()}
          >
            允许本次读取
          </button>
        </>
      }
    >
      <div className="person-editor">
        <strong>
          {w.profile.name} ← {name} ·{' '}
          {part === 'document'
            ? '已启用文件 ' + n + ' 份'
            : part === 'task'
              ? '待办 ' + n + ' 项'
              : 'Windows 工作文件夹'}
        </strong>
        <p className="subtext">
          本次任务可以读取上述范围。不会读取来源助理的私聊、记忆或灵魂，也不能写回。结果和记录保留在
          {w.profile.name}的任务中心。
        </p>
        <Field name="交代的事">
          <textarea rows={3} value={goal} maxLength={1200} onChange={(e) => setGoal(e.target.value)} />
        </Field>
        {hasKey && (
          <div className="spread">
            <strong>交给模型分析</strong>
            <Switch label="交给模型分析" value={ai} set={setAI} />
          </div>
        )}
        <small className="subtext">
          {ai
            ? '所选范围内的相关内容将发给当前模型服务商。'
            : part === 'task'
              ? '使用内置日程简报。'
              : part === 'folder'
                ? '内置工具最多摘录 5 份文件，每份取前 12,000 字。'
                : '内置工具会摘录匹配的资料，最多处理 12 份。'}
        </small>
      </div>
    </Dialog>
  )
}
