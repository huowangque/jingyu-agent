import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildFlowchartLayout,
  buildMindMapLayout,
  exportProcessSvg,
  extractThoughtPoints,
  formatDurationMs,
  loadThinkingView,
  resolveThinkingView,
  resolveTraceArtifactId,
  saveThinkingView,
  THINKING_VIEW_KEY,
} from '../src/thinkingGraph.ts'
import type { Message } from '../src/types.ts'

function installStorage() {
  const data = new Map<string, string>()
  const mock = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, String(v))
    },
    removeItem: (k: string) => {
      data.delete(k)
    },
    clear: () => data.clear(),
  }
  Object.defineProperty(globalThis, 'localStorage', { value: mock, configurable: true })
  return data
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

test('thinking view preferences persist and auto-resolve by tool usage', () => {
  const store = installStorage()
  assert.equal(loadThinkingView(), 'auto')
  assert.equal(resolveThinkingView('auto', true), 'flow')
  assert.equal(resolveThinkingView('auto', false), 'mindmap')
  assert.equal(resolveThinkingView('text', true), 'text')

  saveThinkingView('mindmap')
  assert.equal(loadThinkingView(), 'mindmap')
  assert.equal(store.get(THINKING_VIEW_KEY), 'mindmap')

  store.set(THINKING_VIEW_KEY, 'unknown')
  assert.equal(loadThinkingView(), 'auto')
})

test('extractThoughtPoints parses headings, numbered items, bullets, and prose sentences', () => {
  const structured = [
    '# 问题拆解',
    '先明确稳定性边界条件。',
    '',
    '1. 频域分析：检查开环传递函数的相位裕度。',
    '2. 时域验证：测试阶跃响应超调量与调节时间。',
    '- 补充积分限幅避免饱和。',
  ].join('\n')
  const pts = extractThoughtPoints(structured, 6)
  assert.ok(pts.length >= 3)
  assert.ok(pts.every((p) => p.title.length > 0 && p.detail.length > 0))

  const prose =
    '首先需要读取控制器源代码确认现有参数定义。然后补充微分项和积分抗饱和限幅逻辑。最后运行仿真脚本核对稳态误差是否收敛。'
  const prosePts = extractThoughtPoints(prose, 6)
  assert.equal(prosePts.length, 3)
})

test('buildFlowchartLayout builds non-overlapping DAG for multi-step ReAct turn', () => {
  const msg: Message = {
    id: 'm_react',
    role: 'assistant',
    at: 1000,
    text: '已修复控制器并完成测试。',
    thinkingSteps: [
      { step: 1, text: '1. 读取 controller.py 定位积分饱和问题。\n2. 检查调用方接口。' },
      { step: 2, text: '应用限幅修改并运行 Python 回归脚本验证输出。' },
    ],
    traces: [
      {
        id: 't1',
        name: 'fs_read',
        step: 1,
        status: 'done',
        durationMs: 12,
        args: { path: 'D:/repo/controller.py' },
        output: JSON.stringify({ path: 'D:/repo/controller.py', content: 'class PID: pass' }),
      },
      {
        id: 't2',
        name: 'fs_edit',
        step: 2,
        status: 'done',
        durationMs: 18,
        args: { path: 'D:/repo/controller.py', target: 'a = 1', replacement: 'a = 2' },
        output: JSON.stringify({ ok: true, path: 'D:/repo/controller.py', replacements: 1, added: 1, removed: 1 }),
      },
      {
        id: 't3',
        name: 'python_exec',
        step: 2,
        status: 'done',
        durationMs: 55,
        args: { code: 'print(42)' },
        output: JSON.stringify({ exitCode: 0, stdout: '42\n' }),
      },
    ],
  }

  const layout = buildFlowchartLayout({
    message: msg,
    promptText: '修复 PID 控制器积分饱和并运行测试',
    loading: false,
  })
  assert.equal(layout.mode, 'flow')
  assert.equal(layout.stats.steps, 2)
  assert.equal(layout.stats.tools, 3)
  assert.equal(layout.stats.totalDurationMs, 85)
  assert.ok(layout.nodes.some((n) => n.kind === 'goal'))
  assert.ok(layout.nodes.some((n) => n.kind === 'result'))
  const editNode = layout.nodes.find((n) => n.toolName === 'fs_edit')
  assert.ok(editNode)
  assert.equal(editNode.artifactId, 'file:d:/repo/controller.py')
  assert.equal(resolveTraceArtifactId(msg.traces![1]), 'file:d:/repo/controller.py')
  assert.ok(layout.edges.every((e) => e.path.startsWith('M ') && e.path.includes(' C ')))

  for (let i = 0; i < layout.nodes.length; i += 1) {
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      assert.equal(
        rectsOverlap(layout.nodes[i], layout.nodes[j]),
        false,
        `Overlap between ${layout.nodes[i].id} and ${layout.nodes[j].id}`,
      )
    }
  }
})

test('buildFlowchartLayout decomposes pure reasoning CoT into multiple stages', () => {
  const msg: Message = {
    id: 'm_cot',
    role: 'assistant',
    at: 2000,
    text: '闭环系统在相位裕度大于 45° 时具备良好阻尼。',
    thinkingSteps: [
      {
        step: 1,
        text: '1. 列出开环特征方程与极点分布。\n2. 绘制奈奎斯特曲线观察 (-1, 0) 包围圈数。\n3. 计算增益裕度与相位裕度。',
      },
    ],
  }
  const layout = buildFlowchartLayout({ message: msg, promptText: '分析 PID 稳定性' })
  assert.ok(layout.nodes.length >= 5)
  assert.equal(layout.stats.tools, 0)
})

test('buildMindMapLayout supports branch collapsing, zero overlap, and SVG export', () => {
  const msg: Message = {
    id: 'm_mm',
    role: 'assistant',
    at: 3000,
    text: '分析结论如下。',
    thinkingSteps: [
      { step: 1, text: '1. 检索模块\n确认参数入口。' },
      { step: 2, text: '2. 实施验证\n运行测试集。' },
    ],
    traces: [
      {
        id: 'tc_doc',
        name: 'doc_save',
        step: 2,
        status: 'done',
        durationMs: 9,
        args: { name: '报告 <v1>', text: 'ok' },
        output: JSON.stringify({ ok: true, document: { id: 'doc_99', name: '报告 <v1>' } }),
      },
    ],
  }

  const openMap = buildMindMapLayout({ message: msg, promptText: '生成稳定性报告' })
  const closedMap = buildMindMapLayout({
    message: msg,
    promptText: '生成稳定性报告',
    collapsedBranches: new Set(['branch_s2']),
  })
  assert.ok(openMap.nodes.length > closedMap.nodes.length)
  const foldedBranch = closedMap.nodes.find((n) => n.id === 'branch_s2')
  assert.equal(foldedBranch?.collapsed, true)
  assert.ok((foldedBranch?.hiddenCount ?? 0) > 0)

  for (let i = 0; i < openMap.nodes.length; i += 1) {
    for (let j = i + 1; j < openMap.nodes.length; j += 1) {
      assert.equal(
        rectsOverlap(openMap.nodes[i], openMap.nodes[j]),
        false,
        `Mind-map overlap between ${openMap.nodes[i].id} and ${openMap.nodes[j].id}`,
      )
    }
  }

  const svg = exportProcessSvg(openMap, true)
  assert.ok(svg.includes('<svg xmlns="http://www.w3.org/2000/svg"'))
  assert.ok(svg.includes('&lt;v1&gt;'))
  assert.ok(svg.includes('<path d="M '))
})

test('formatDurationMs formats ms, seconds, and minutes cleanly', () => {
  assert.equal(formatDurationMs(0), '0ms')
  assert.equal(formatDurationMs(77), '77ms')
  assert.equal(formatDurationMs(1390), '1.4s')
  assert.equal(formatDurationMs(166481), '2m 46s')
  assert.equal(formatDurationMs(119900), '2m 0s')
})

test('long 50-step session summarizes Flowchart/MindMap and wraps full Flowchart into multiple rows', () => {
  const thinkingSteps = Array.from({ length: 48 }, (_, i) => ({
    step: i + 1,
    text: `第 ${i + 1} 轮检查与修改动画细节，验证渲染结果。`,
  }))
  const traces = Array.from({ length: 78 }, (_, i) => {
    const step = (i % 48) + 1
    const isWrite = i === 2 || i === 3
    const isEdit = !isWrite && i % 2 === 0
    return {
      id: `tc_${i}`,
      name: isWrite ? 'fs_write' : isEdit ? 'fs_edit' : i % 5 === 0 ? 'fs_list' : 'shell_exec',
      step,
      status: i === 2 ? ('error' as const) : ('done' as const),
      durationMs: 2100,
      args: isEdit
        ? { path: 'C:/ws/spider_test/index.html', target: 'a', replacement: 'b' }
        : isWrite
          ? { path: 'C:/ws/spider_test/index.html', content: '<html/>' }
          : { command: i % 3 === 0 ? 'node verify.mjs' : 'ls' },
      output: isEdit
        ? JSON.stringify({ ok: true, path: 'C:/ws/spider_test/index.html', added: 2, removed: 1 })
        : JSON.stringify({ exitCode: 0, stdout: 'ok' }),
    }
  })
  const msg: Message = {
    id: 'm_long',
    role: 'assistant',
    at: 5000,
    text: '已完成 50 轮迭代。',
    thinkingSteps,
    traces,
  }

  const flowSum = buildFlowchartLayout({ message: msg, promptText: '创建蜘蛛独轮车动画' })
  assert.equal(flowSum.stats.isSummarized, true)
  assert.ok(flowSum.nodes.length >= 6 && flowSum.nodes.length <= 8, `Got ${flowSum.nodes.length} summary nodes`)
  assert.ok(flowSum.width < 1250, `Summary flowchart too wide: ${flowSum.width}`)
  assert.ok(flowSum.nodes.some((n) => n.status === 'error'))
  const sumResult = flowSum.nodes.find((n) => n.kind === 'result')
  assert.equal(sumResult?.badge, '31 项产出', 'Summary result badge must deduplicate repeated file edits (1 file + 30 commands)')
  for (let i = 0; i < flowSum.nodes.length; i += 1) {
    for (let j = i + 1; j < flowSum.nodes.length; j += 1) {
      assert.equal(rectsOverlap(flowSum.nodes[i], flowSum.nodes[j]), false)
    }
  }

  const flowFull = buildFlowchartLayout({ message: msg, promptText: '创建蜘蛛独轮车动画', detailLevel: 'full' })
  assert.equal(flowFull.stats.isSummarized, false)
  assert.ok(flowFull.width < 2200, `Full multi-row flowchart should wrap cleanly, got ${flowFull.width}`)
  const fullResult = flowFull.nodes.find((n) => n.kind === 'result')
  assert.equal(fullResult?.badge, '31 项产出', 'Full result badge must deduplicate repeated file edits (1 file + 30 commands)')
  for (let i = 0; i < flowFull.nodes.length; i += 1) {
    for (let j = i + 1; j < flowFull.nodes.length; j += 1) {
      assert.equal(rectsOverlap(flowFull.nodes[i], flowFull.nodes[j]), false)
    }
  }

  const mmCollapsed = buildMindMapLayout({ message: msg, promptText: '创建蜘蛛独轮车动画', defaultCollapsed: true })
  assert.equal(mmCollapsed.stats.isSummarized, true)
  assert.ok(mmCollapsed.height < 1100, `Collapsed mind map too tall: ${mmCollapsed.height}`)
  assert.ok(mmCollapsed.nodes.some((n) => n.collapsed))

  const mmExpanded = buildMindMapLayout({ message: msg, promptText: '创建蜘蛛独轮车动画', defaultCollapsed: false })
  const outputs = mmExpanded.nodes.filter((n) => n.id.startsWith('m_out_'))
  assert.equal(outputs.length, 1, 'Repeated edits to the same file must deduplicate to 1 output leaf')
  for (let i = 0; i < mmExpanded.nodes.length; i += 1) {
    for (let j = i + 1; j < mmExpanded.nodes.length; j += 1) {
      assert.equal(rectsOverlap(mmExpanded.nodes[i], mmExpanded.nodes[j]), false)
    }
  }
})
