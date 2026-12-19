import { useState } from 'react'
import { CalendarDays, Download, FileUp } from 'lucide-react'
import { useApp } from './controller'
import { Dialog } from './ui'
import { calendarPreview } from './calendar'
import { buildICS } from './export'
import { download } from './api'
import { dateKey } from './time'
import { newRecord } from './types'

export function CalendarExchange({ close }: { close: () => void }) {
  const c = useApp()
  const [preview, setPreview] = useState<ReturnType<typeof calendarPreview>>()
  const [selected, setSelected] = useState<number[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const tasks = c.w.tasks
  const visible = tasks.filter((t) => t.data.date && !t.data.done)
  const load = async (file: File) => {
    try {
      setPreview(undefined)
      setError('')
      if (file.size > 2e6) throw Error('单次导入的文件不能超过 2 MB。')
      const result = calendarPreview(
        await file.text(),
        tasks.map((t) => t.data),
      )
      setPreview(result)
      setSelected(result.draft.flatMap((task, i) => (task.date < dateKey() ? [] : [i])))
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取日历失败')
    }
  }
  const save = async () => {
    if (!preview || !selected.length || busy) return
    setBusy(true)
    try {
      const list = selected
        .map((i) => preview.draft[i])
        .filter(
          (t) =>
            !tasks.some(
              (r) => r.data.date === t.date && r.data.time === t.time && r.data.text === t.text,
            ),
        )
      if (!list.length) {
        setError('选择的日程已存在。')
        return
      }
      if (await c.w.commit(...list.map((t) => newRecord('task', t)))) {
        close()
        c.tasks(list[0].date)
        c.toast('已导入 ' + list.length + ' 项日程')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      icon={CalendarDays}
      title="日历互通"
      close={close}
      className="domestic-dialog"
      footer={
        <>
          <button className="subtle" onClick={close}>
            关闭
          </button>
          {preview && (
            <button className="primary" disabled={busy || !selected.length} onClick={() => void save()}>
              确认导入 {selected.length} 项
            </button>
          )}
        </>
      }
    >
      <p className="subtext">
        通过 ICS
        文件与飞书、钉钉、系统日历等支持此格式的应用交换日程。只导入一次性事件的开始时间、名称、地点和备注。
      </p>
      <div className="row-buttons">
        <label className="subtle small cn-upload">
          <FileUp />
          选择 ICS 文件
          <input
            type="file"
            accept=".ics,text/calendar"
            aria-label="选择 ICS 文件"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void load(f)
              e.target.value = ''
            }}
          />
        </label>
        <button
          className="soft-blue small"
          disabled={!visible.length}
          onClick={() =>
            download('鲸屿日历-' + dateKey() + '.ics', buildICS(visible), 'text/calendar;charset=utf-8')
          }
        >
          <Download />
          导出 {visible.length} 项日程
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {preview && (
        <>
          <p className="subtext">
            可导入 {preview.draft.length} 项，跳过 {preview.duplicates} 项重复和 {preview.omitted}{' '}
            项循环、取消或不支持的事件。每次最多 100 项，过去日期默认不选。
          </p>
          <div className="cn-events">
            {preview.draft.map((t, i) => (
              <label key={i}>
                <input
                  type="checkbox"
                  checked={selected.includes(i)}
                  onChange={(e) =>
                    setSelected(e.target.checked ? [...selected, i] : selected.filter((x) => x !== i))
                  }
                />
                <span>
                  {t.text}
                  <small>
                    {t.date} {t.time || '全天'} {t.note?.slice(0, 85)}
                  </small>
                </span>
              </label>
            ))}
          </div>
        </>
      )}
    </Dialog>
  )
}
