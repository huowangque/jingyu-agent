import { useThreadFollow } from './useThreadFollow'
import { useEffect, useRef, useState, useLayoutEffect } from 'react'
import {
  ArrowUp,
  BookOpen,
  Check,
  ClipboardList,
  Copy,
  FileDown,
  FileText,
  MessageSquarePlus,
  Pencil,
  Sparkles,
  Square,
  UsersRound,
} from 'lucide-react'
import { useApp } from './controller'
import { agentCommand, decodeRow, download } from './api'
import { Face, Stack } from './Faces'
import { CitationBar } from './CompanyView'
import { Icon, Markdown, Spinner } from './ui'
import { newRecord, uid, clip, type Round, type Stored, type Row } from './types'
import { shared, sharedUpdate, readRequest } from './company'
import { credentialText } from './mcp'
import { readableTime } from './time'

const phases = { opinion: '观点', response: '回应', summary: '总结' }
const minutes = (r: Round) =>
  '# ' +
  r.topic +
  '\n\n' +
  r.posts
    .map(
      (p) =>
        '## ' +
        (r.people.find((m) => m.id === p.member)?.name ?? '成员') +
        ' · ' +
        phases[p.phase] +
        '\n\n' +
        p.text,
    )
    .join('\n\n')
const errorText = (err: unknown) => (err instanceof Error ? err.message : '讨论暂时不可用。')

function RoundView({ item, continueFrom }: { item: Row<'round'>; continueFrom: () => void }) {
  const c = useApp(),
    { w } = c
  const r = item.data
  const [store, setStore] = useState(false)
  const sharedCopy = w.sharedDocuments.find((v) => v.data.origin === item.id)
  const archive = async () => {
    if (sharedCopy || store) return
    const data = {
      name: clip('讨论纪要 · ' + r.topic, 92),
      text: minutes(r).slice(0, 230000),
      origin: item.id,
      active: true,
      generated: true,
    }
    setStore(true)
    try {
      if (await w.rawCommit({ ...newRecord('document', data, 'document_' + item.id), scope: shared }))
        c.toast('讨论纪要已保存到共享工作空间')
    } finally {
      setStore(false)
    }
  }
  const active = r.people.find((m) => m.id === r.speaker)
  return (
    <section className="discussion-round">
      <div className="time-gap">
        {readableTime(new Date(r.started))} · {r.mode === 'model' ? '模型讨论' : '本地提纲'}
      </div>
      <div className="message you">
        <div className="message-col">
          {r.cite && <small className="meta">本轮引用 · {r.cite}</small>}
          <div className="user-bubble">{r.topic}</div>
        </div>
      </div>
      {r.posts.map((post, i) => {
        const speaker = r.people.find((p) => p.id === post.member)
        return (
          <article className="message assistant group-post" key={i}>
            <Face avatar={speaker?.avatar} size={35} />
            <div className="message-col">
              <div className="speaker-line">
                <strong>{speaker?.name}</strong>
                <span>{phases[post.phase]}</span>
              </div>
              <Markdown text={post.text} />
              <div className="msg-actions">
                <Icon label="复制发言" onClick={() => void c.copy(post.text)}>
                  <Copy />
                </Icon>
                <Icon
                  label="提取为记忆或灵魂"
                  onClick={() => c.setModal({ type: 'adopt', scope: post.member, text: post.text })}
                >
                  <Sparkles />
                </Icon>
                <Icon
                  label="从发言创建待办"
                  onClick={() =>
                    c.setModal({
                      type: 'task',
                      assign: true,
                      scope: post.member,
                      value: {
                        date: '',
                        time: '',
                        done: false,
                        important: false,
                        text: clip(post.text, 160),
                        note: clip('来自讨论群 · ' + w.group?.data.name + '\n' + post.text, 3900),
                      },
                    })
                  }
                >
                  <ClipboardList />
                </Icon>
              </div>
            </div>
          </article>
        )
      })}
      {r.status === 'running' && (
        <div className="group-progress">
          <Face avatar={active?.avatar} size={32} />
          <Spinner />
          {active?.name} 正在{r.phase === 'summary' ? '总结' : r.phase === 'response' ? '回应' : '思考'}{' '}
          · {r.posts.length + 1}/{r.limit}
        </div>
      )}
      {r.error && (
        <p className="error" role="alert">
          {r.error}
        </p>
      )}
      {r.status === 'stopped' && <div className="time-gap">已停止讨论</div>}
      {r.status !== 'running' && !!r.posts.length && (
        <div className="round-tools">
          <button
            className="subtle small"
            disabled={!!sharedCopy || store}
            onClick={() => void archive()}
          >
            {sharedCopy ? <Check /> : <FileText />}
            {sharedCopy ? '已共享纪要' : '保存到共享空间'}
          </button>
          <button
            className="bare small"
            onClick={() =>
              download(
                '讨论纪要-' + item.id.slice(-6) + '.md',
                minutes(r),
                'text/markdown;charset=utf-8',
              )
            }
          >
            <FileDown />
            下载纪要
          </button>
          <button className="bare small" onClick={continueFrom}>
            <MessageSquarePlus />
            继续讨论
          </button>
        </div>
      )}
    </section>
  )
}

export function Discussion() {
  const c = useApp(),
    { w, ag } = c
  const group = w.group
  const [draft, changeDraft] = useState(() => c.meetingDrafts.current.get(w.room) ?? '')
  const setDraft = (text: string) => {
    if (text) c.meetingDrafts.current.set(w.room, text)
    else c.meetingDrafts.current.delete(w.room)
    changeDraft(text)
  }
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [concluding, setConcluding] = useState(false)
  const [first, setFirst] = useState<string | undefined>()
  const feed = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const follow = useThreadFollow(feed, 80)
  const latest = w.rounds.at(-1)
  const running = w.rounds.find((r) => r.data.status === 'running')
  const activeId = running?.id
  const target = group?.id
  const host = running?.data.host
  const remote = host ? host === w.status?.pairedId : ag.remote
  const modeKey = remote
    ? ag.board.key
    : w.session || w.status?.key === 'device' || w.status?.key === 'server'
  useEffect(() => {
    if (!target || !activeId) return
    let stale = false,
      timer: number | undefined
    const poll = async () => {
      try {
        const updated = await agentCommand<Stored>(
          { action: 'discussion-status', discussion: { group: target, round: activeId } },
          remote,
        )
        if (stale) return
        const record = decodeRow(updated)
        if (record && record.kind === 'round' && record.scope === target) {
          w.receive(record)
          setNote('')
        }
        if (record?.data && 'status' in record.data && record.data.status !== 'running') {
          void w.refresh()
          return
        }
      } catch (e) {
        if (!stale) setNote(errorText(e))
      }
      if (!stale) timer = window.setTimeout(() => void poll(), document.hidden ? 3200 : 870)
    }
    void poll()
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [target, activeId, remote])
  useLayoutEffect(() => {
    if (!feed.current || !follow.current) return
    feed.current.scrollTop = feed.current.scrollHeight
  }, [latest?.version, activeId, busy])
  if (!group) return null
  const people = group.data.members.map((id) => w.activePeople.find((p) => p.id === id))
  const line = people.map((p) => p?.profile.name ?? '未同步').join('、')
  const send = async () => {
    const text = draft.trim()
    const ref = c.citation?.target === target ? c.citation : null
    if (!text || busy || running) return
    if (credentialText.test(text)) {
      setNote('请勿在讨论群中粘贴凭据。')
      return
    }
    if (!ref) {
      const intent = readRequest(text, w.activePeople, '@group')
      if (intent) {
        c.cite(intent)
        return
      }
    }
    const mention = people.find((p) => p && text.startsWith('@' + p.profile.name))
    const id = uid('round')
    const learn = ref ? undefined : sharedUpdate(text, w.sharedMemories, id)
    setBusy(true)
    setNote('')
    setConcluding(false)
    try {
      if (learn && !(await w.rawCommit(learn))) return
      if (learn) c.toast('已更新团队共享' + (learn.data?.category === '灵魂' ? '灵魂' : '记忆'))
      const item = await agentCommand<Stored>(
        {
          action: 'discuss',
          discussion: {
            group: group.id,
            round: id,
            topic: text,
            first: mention?.id ?? first,
            cite: ref?.label,
            excerpt: ref?.excerpt,
          },
        },
        ag.remote,
      )
      if (item.kind !== 'round' || item.scope !== group.id) throw Error('未取得这一轮讨论，请再试一次。')
      follow.current = true
      w.receive(item)
      if (c.meetingDrafts.current.get(w.room) === draft) setDraft('')
      c.setCitation((current) => (current === ref ? null : current))
      setFirst(undefined)
    } catch (e) {
      setNote(errorText(e))
    } finally {
      setBusy(false)
      area.current?.focus()
    }
  }
  const control = async (act: 'stop' | 'conclude') => {
    if (!activeId) return
    try {
      await agentCommand(
        { action: 'discussion-' + act, discussion: { group: group.id, round: activeId } },
        remote,
      )
      if (act === 'conclude') setConcluding(true)
    } catch (e) {
      setNote(errorText(e))
    }
  }
  return (
    <div className="discussion">
      <div className="group-banner">
        <button onClick={() => c.company('group', group.id)} aria-label="群设置">
          <Stack avatars={people.map((p) => p?.profile.avatar ?? 'whale')} size={33} />
          <span>{line}</span>
          <Pencil size={14} />
        </button>
        <small>{people.length + group.data.depth} 次发言以内</small>
      </div>
      <div ref={feed} className="messages">
        <div className="thread-width group-thread">
          {!w.rounds.length ? (
            <div className="meeting-empty">
              <Stack avatars={people.map((p) => p?.profile.avatar ?? 'whale')} size={76} />
              <span className="group-scope-tag">
                {group.data.kind === 'project'
                  ? '项目内群聊 · ' + w.projectName(group.data.projectId)
                  : '集体群聊 · 跨项目协同'}
              </span>
              <strong>{group.data.name}</strong>
              <p>
                {group.data.guide ||
                  '发一个议题，让大家从各自的分工出发，提出建议、回应分歧、整理下一步。'}
              </p>
              <button className="bare small" onClick={() => c.company('group', group.id)}>
                <UsersRound />
                管理成员
              </button>
            </div>
          ) : (
            w.rounds.map((item) => (
              <RoundView
                item={item}
                key={item.id}
                continueFrom={() => {
                  setDraft(
                    item.data.cite
                      ? '继续讨论，请先重新引用需要的内容。'
                      : '继续讨论「' +
                          clip(item.data.topic, 95) +
                          '」，把尚未解决的问题变成具体的下一步。',
                  )
                  area.current?.focus()
                }}
              />
            ))
          )}
        </div>
      </div>
      <div className="compose-area meeting-compose">
        {note && <p className="error">{note}</p>}
        {!modeKey && !running && (
          <div className="meeting-status">
            <span>未连接模型，只在本地整理议题和问题。</span>
            <button className="text-button" onClick={() => c.settings('model')}>
              连接模型
            </button>
          </div>
        )}
        {running && (
          <div className="meeting-status">
            <span>成员正在讨论，可以离开此页。</span>
            <button
              className="text-button"
              disabled={concluding || running.data.phase === 'summary'}
              onClick={() => void control('conclude')}
            >
              {concluding ? '等待总结' : '现在总结'}
            </button>
            <button className="text-button" onClick={() => void control('stop')}>
              <Square size={12} />
              停止
            </button>
          </div>
        )}
        <div className="composer">
          <CitationBar />
          <textarea
            ref={area}
            aria-label="讨论议题"
            rows={2}
            maxLength={6000}
            value={draft}
            placeholder={running ? '准备下一个议题…' : '发给群里的助理们…'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229 &&
                window.matchMedia('(pointer: fine)').matches
              ) {
                e.preventDefault()
                void send()
              }
            }}
          />
          <div className="compose-actions">
            <div className="tools-left">
              <Icon label="引用上下文" onClick={() => c.cite()}>
                <BookOpen size={18} />
              </Icon>
              <select
                value={first ?? 'default'}
                aria-label="指定先发言的助理"
                onChange={(e) => setFirst(e.target.value === 'default' ? undefined : e.target.value)}
              >
                <option value="default">主持人先说</option>
                {people.map(
                  (p) =>
                    p && (
                      <option key={p.id} value={p.id}>
                        {p.profile.name}先说
                      </option>
                    ),
                )}
              </select>
            </div>
            <div className="tools-right">
              <Icon
                label="开始讨论"
                disabled={busy || !!running || !draft.trim()}
                className="send"
                onClick={() => void send()}
              >
                {busy ? <Spinner /> : <ArrowUp size={20} />}
              </Icon>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
