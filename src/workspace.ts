import { companyBook, projectMemories, profileKey, projectMember, validMember, groupId } from './company'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  call,
  decodeRow,
  fetchState,
  getTabKey,
  initialAuth,
  RequestError,
  setAuth,
  setTabKey,
  submit,
} from './api.ts'
import {
  defaults,
  rows,
  type Edit,
  type Profile,
  type Status,
  type Stored,
  type Toast,
} from './types.ts'

export function useWorkspace(toast: Toast) {
  const cache = useRef(new Map<string, Stored>())
  const [all, setAll] = useState<Stored[]>([])
  const [selected, setSelected] = useState(() => {
    try {
      return localStorage.getItem('xj:person') ?? ''
    } catch {
      return ''
    }
  })
  const [room, setRoom] = useState(() => {
    try {
      return localStorage.getItem('xj:room') ?? ''
    } catch {
      return ''
    }
  })
  const book = useMemo(() => companyBook(all), [all])
  const member = book.activePeople.find((p) => p.id === selected) ?? book.activePeople[0]
  const scope = member.id
  const group = book.openGroups.find((g) => g.id === room)
  const rounds = useMemo(
    () =>
      group
        ? rows(all, 'round')
            .filter((r) => r.scope === group.id)
            .sort((a, b) => a.data.started - b.data.started)
        : [],
    [all, group],
  )
  const chooseMember = (id: string) => {
    if (!validMember(id)) return
    setSelected(id)
    setRoom('')
    try {
      localStorage.setItem('xj:person', id)
      localStorage.removeItem('xj:room')
    } catch {}
  }
  const chooseGroup = (id: string) => {
    if (id && !groupId(id)) return
    setRoom(id)
    try {
      localStorage.setItem('xj:room', id)
    } catch {}
  }
  const [status, setStatus] = useState<Status | null>(null)
  const [session, setSession] = useState(getTabKey)
  const [screen, setScreen] = useState<'loading' | 'login' | 'ready' | 'error'>('loading')
  const [problem, setProblem] = useState('')
  const [offline, setOffline] = useState(false)
  const cursor = useRef(0)
  const revision = useRef(0)
  const [busy, setBusy] = useState(false)
  const writes = useRef<Promise<unknown>>(Promise.resolve())
  const reading = useRef(false)
  const mounted = useRef(false)
  const update = useCallback((items: Stored[], reset = false) => {
    if (reset) cache.current.clear()
    let changed = reset
    for (const value of items) {
      const row = decodeRow(value)
      if (!row) continue
      const curr = cache.current.get(row.id)
      if (!reset && curr && (row.at < curr.at || (row.at === curr.at && row.version <= curr.version)))
        continue
      cache.current.set(row.id, row)
      changed = true
    }
    if (changed) setAll([...cache.current.values()])
  }, [])
  const refresh = useCallback(
    async (force = false) => {
      if (reading.current && !force) return
      const seen = revision.current
      reading.current = true
      try {
        let more: boolean
        do {
          const { status: info, delta } = await fetchState(cursor.current)
          if (!mounted.current || revision.current !== seen) return
          setStatus((cur) => (JSON.stringify(cur) === JSON.stringify(info) ? cur : info))
          update(delta.items, delta.reset)
          cursor.current = delta.cursor
          more = !!delta.more
        } while (more)
        setScreen('ready')
        setProblem('')
        setOffline(false)
      } catch (e) {
        if (revision.current !== seen) return
        if (e instanceof RequestError && e.status === 401) {
          setAuth('')
          setScreen('login')
        } else if (force) setScreen('error')
        else setOffline(true)
        setProblem(e instanceof Error ? e.message : '连接失败')
      } finally {
        reading.current = false
      }
    },
    [update],
  )
  const start = useCallback(async () => {
    setProblem('')
    setScreen('loading')
    try {
      const { mode } = await call<Pick<Status, 'mode'>>('bootstrap')
      if (!initialAuth() && mode === 'server') {
        setScreen('login')
        return
      }
      if (!mounted.current) return
      await refresh(true)
    } catch (e) {
      setScreen('error')
      setProblem(e instanceof Error ? e.message : '连接失败')
    }
  }, [refresh])
  useEffect(() => {
    mounted.current = true
    void start()
    return () => {
      mounted.current = false
    }
  }, [start])
  useEffect(() => {
    if (screen !== 'ready') return
    const pull = () => {
      if (!document.hidden) void refresh()
    }
    const timer = window.setInterval(pull, 12000)
    window.addEventListener('online', pull)
    window.addEventListener('focus', pull)
    document.addEventListener('visibilitychange', pull)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', pull)
      window.removeEventListener('focus', pull)
      document.removeEventListener('visibilitychange', pull)
    }
  }, [screen, refresh])
  const rawCommit = useCallback(
    (...edits: Edit[]): Promise<boolean> => {
      if (!edits.length) return Promise.resolve(true)
      const save = async () => {
        try {
          const input = edits.map((edit) => {
            const expected = edit.expected ?? cache.current.get(edit.id)?.version ?? ''
            return { id: edit.id, kind: edit.kind, data: edit.data, expected, scope: edit.scope ?? '' }
          })
          const { items } = await submit(input)
          update(items)
          setOffline(false)
          return true
        } catch (e) {
          if (e instanceof RequestError && (e.status === 409 || e.status === 401)) void refresh()
          if (e instanceof RequestError && e.status === 0) setOffline(true)
          toast(e instanceof Error ? e.message : '保存失败')
          return false
        }
      }
      const task = writes.current.then(save, save)
      writes.current = task
      return task
    },
    [update, toast, refresh],
  )
  const commit = useCallback(
    (...edits: Edit[]) =>
      rawCommit(
        ...edits.map((edit) => {
          const owner = edit.scope ?? scope
          const id = edit.kind === 'profile' && edit.id === 'profile' ? profileKey(owner) : edit.id
          return { ...edit, id, scope: owner }
        }),
      ),
    [scope, rawCommit],
  )
  const profile = member.profile
  const saveProfile = useCallback(
    (patch: Partial<Profile>) => {
      const item = cache.current.get(profileKey(scope))
      return commit({
        id: 'profile',
        kind: 'profile',
        data: { ...((item?.data as Profile) || defaults), ...patch },
        expected: item?.version ?? '',
      })
    },
    [commit, scope],
  )
  const data = useMemo(() => projectMember(all, scope), [all, scope])
  const memorize = useMemo(
    () => projectMemories(book.sharedMemories, data.memories, book.common.enabled),
    [book.sharedMemories, data.memories, book.common.enabled],
  )
  const connect = async (token: string) => {
    setBusy(true)
    setAuth(token.trim())
    revision.current++
    await refresh(true)
    setBusy(false)
  }
  const logout = () => {
    revision.current++
    setAuth('')
    setTabKey('')
    setSession(false)
    cache.current.clear()
    cursor.current = 0
    setAll([])
    setScreen('login')
    setProblem('')
    location.reload()
  }
  const updateKey = (key: string, st?: Status) => {
    setTabKey(key)
    setSession(!!key)
    if (st) setStatus(st)
  }
  const readyForModel = session || (!!status && status.key !== 'none')
  return {
    all,
    ...data,
    ...book,
    member,
    scope,
    group,
    room,
    rounds,
    chooseMember,
    chooseGroup,
    memorize,
    commit,
    rawCommit,
    profile,
    saveProfile,
    session,
    readyForModel,
    updateKey,
    screen,
    problem,
    status,
    setStatus,
    connect,
    logout,
    offline,
    refresh,
    busy,
    start,
    toast,
    receive: (item: Stored) => update([item]),
    inspect: (id: string) => cache.current.get(id),
    lookup: (id: string) => cache.current.get(id === 'profile' ? profileKey(scope) : id),
  }
}

export type Workspace = ReturnType<typeof useWorkspace>
