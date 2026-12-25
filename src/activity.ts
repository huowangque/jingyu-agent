import type { JobSummary, Mode } from './engine'
import type { Round } from './types'

export type Activity = { label: string; speaker?: string; waiting?: boolean; job?: string }

// A narrow, predictable vocabulary, independent of the task title, event detail,
// model text, or the contents of a file, webpage, tool response or email.
const steps = {
  plan: '正在制定计划',
  set_plan: '正在制定计划',
  think: '正在思考下一步',
  adjust: '正在调整方案',
  retry: '正在重新连接',
  agenda: '正在核对日程',
  review_agenda: '正在梳理安排',
  memory: '正在查找记忆',
  review_memory: '正在核对偏好',
  files: '正在查找资料',
  choose_files: '正在筛选资料',
  read_file: '正在读取文件',
  review_files: '正在整理资料',
  mail_list: '正在检查收件箱',
  mail_read: '正在阅读邮件',
  mail_draft: '正在起草回复',
  review_mail: '正在整理邮件',
  search: '正在搜索资料',
  review_sources: '正在核对来源',
  fetch: '正在读取网页',
  browser: '正在浏览网页',
  browser_open: '正在打开网页',
  browser_read: '正在阅读网页',
  browser_click: '正在查看链接',
  browser_down: '正在向下翻页',
  browser_up: '正在向上翻页',
  browser_back: '正在返回上页',
  browser_forward: '正在前往下页',
  browser_search: '正在站内搜索',
  browser_find: '正在页内查找',
  review_page: '正在梳理网页',
  write_file: '正在生成文件',
  verify: '正在检查文件',
  review_result: '正在核对结果',
  domestic: '正在查询信息',
  connect: '正在检查接入',
  connected_tool: '正在调用服务',
  question: '正在整理问题',
  confirm: '正在核对操作',
  finish: '正在整理结果',
}

// Fallback for older paired hosts or a worker that has only just started.
const modes: Record<Mode, string> = {
  brief: '正在准备简报',
  review: '正在梳理本周安排',
  digest: '正在整理资料',
  research: '正在查找资料',
  mail: '正在整理邮件',
  browse: '正在浏览网页',
  organize: '正在整理文件',
  reminder: '正在安排提醒',
  domestic: '正在查询信息',
  mcp: '正在使用接入服务',
  custom: '正在处理任务',
}

export function taskActivity(jobs: JobSummary[], scope: string): Activity | null {
  // Boards are newest first. A running operation wins over queued or paused work.
  let queued: JobSummary | undefined, waiting: JobSummary | undefined
  for (const j of jobs) {
    if ((j.scope ?? '') !== scope) continue
    if (j.status === 'running') {
      const step = j.activity
      const label =
        step && Object.hasOwn(steps, step)
          ? steps[step as keyof typeof steps]
          : Object.hasOwn(modes, j.mode)
            ? modes[j.mode]
            : modes.custom
      return { label, job: j.id }
    }
    if (j.status === 'queued') queued ??= j
    if (j.status === 'waiting' && (j.inChat || j.handoff || j.unread)) waiting ??= j
  }
  if (queued) return { label: '任务排队中', job: queued.id }
  if (!waiting) return null
  const label = waiting.handoff
    ? '等你交还浏览器'
    : waiting.activity === 'question'
      ? '等你补充信息'
      : '等你确认'
  return { label, job: waiting.id, waiting: true }
}

export function meetingActivity(round?: Round): Activity | null {
  if (!round) return null
  if (round.status === 'running') {
    const name = round.people.find((p) => p.id === round.speaker)?.name
    const action = round.phase === 'summary' ? '总结' : round.phase === 'response' ? '回应' : '思考'
    return { label: '正在' + action, speaker: name }
  }
  if (round.taskStage === 'planning') return { label: '正在拆解任务' }
  if (round.taskStage === 'executing') return { label: '正在并行执行任务' }
  if (round.taskStage === 'reporting') return { label: '正在汇总任务进度' }
  return null
}
