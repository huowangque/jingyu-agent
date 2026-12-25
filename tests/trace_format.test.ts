import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSyntheticEditDiff,
  formatApprovalCommand,
  formatTraceArgs,
  formatTraceOutput,
  isUnifiedDiffText,
  parseDiffLines,
  summarizeTraceHeader,
} from '../src/traceFormat.ts'

test('formatTraceArgs unwraps multiline python_exec code and collects metadata', () => {
  const res = formatTraceArgs('python_exec', {
    code: 'import math\r\nprint(math.pi)\n',
    cwd: 'D:/work',
    timeout: 30,
  })
  assert.deepEqual(res, {
    label: 'Python 指令',
    code: 'import math\nprint(math.pi)\n',
    meta: ['目录: D:/work', '超时: 30s'],
  })
  assert.ok(res && !res.code.includes('\\n'))
})

test('formatTraceArgs handles shell_exec, ssh_exec, empty args, and generic tools', () => {
  assert.equal(formatTraceArgs('shell_exec', {}), null)
  assert.equal(formatTraceArgs('shell_exec', undefined), null)

  assert.deepEqual(
    formatTraceArgs('shell_exec', { command: 'Get-ChildItem\r\n| Select-Object Name', cwd: 'C:/tmp' }),
    {
      label: 'Shell 指令',
      code: 'Get-ChildItem\n| Select-Object Name',
      meta: ['目录: C:/tmp'],
    },
  )

  assert.deepEqual(
    formatTraceArgs('ssh_exec', { host_id: 'prod-1', command: 'ls -la /var/log', timeout: 15 }),
    {
      label: 'SSH 指令',
      code: 'ls -la /var/log',
      meta: ['主机: prod-1', '超时: 15s'],
    },
  )

  assert.deepEqual(formatTraceArgs('fs_read', { path: 'a.txt', limit: 100 }), {
    label: '参数',
    code: JSON.stringify({ path: 'a.txt', limit: 100 }, null, 2),
    meta: [],
  })
})

test('formatTraceOutput unwraps execution JSON and preserves plain text or non-command output', () => {
  const out = formatTraceOutput(
    'python_exec',
    JSON.stringify({
      exitCode: 0,
      cwd: 'D:/work',
      stdout: 'line1\r\nline2\n',
      stderr: 'warn1\r\n',
    }),
  )
  assert.equal(out, '[exitCode: 0 · cwd: D:/work]\nline1\nline2\n[stderr]\nwarn1')

  const timed = formatTraceOutput(
    'shell_exec',
    JSON.stringify({ exitCode: -1, timedOut: true, stdout: '', stderr: 'Execution timed out after 60s' }),
  )
  assert.equal(timed, '[exitCode: -1 · timedOut]\n[stderr]\nExecution timed out after 60s')

  const emptyExec = formatTraceOutput('shell_exec', JSON.stringify({ stdout: '', stderr: '' }))
  assert.equal(emptyExec, '(无输出)')

  assert.equal(formatTraceOutput('shell_exec', 'raw plain output'), 'raw plain output')
  assert.equal(
    formatTraceOutput('fs_read', JSON.stringify({ exitCode: 0, stdout: 'keep json' })),
    JSON.stringify({ exitCode: 0, stdout: 'keep json' }),
  )
  assert.equal(formatTraceOutput('python_exec', ''), '')
})

test('formatApprovalCommand prefers full args for python/shell, summary for ssh, null otherwise', () => {
  const pyLong = 'x = 1\n' + 'y = ' + '2'.repeat(700)
  assert.deepEqual(
    formatApprovalCommand({
      tool: 'python_exec',
      summary: pyLong.slice(0, 600),
      args: { code: pyLong, cwd: 'D:/repo', timeout: 45 },
    }),
    { code: pyLong, meta: ['目录: D:/repo', '超时: 45s'] },
  )

  assert.deepEqual(
    formatApprovalCommand({
      tool: 'shell_exec',
      summary: 'short',
      args: { command: 'echo hello\r\necho world', cwd: 'D:/repo' },
    }),
    { code: 'echo hello\necho world', meta: ['目录: D:/repo'] },
  )

  assert.deepEqual(
    formatApprovalCommand({
      tool: 'ssh_exec',
      summary: 'root@10.0.0.1:22\n$ uname -a',
      args: { host_id: 'srv1', command: 'uname -a', timeout: 20 },
    }),
    { code: 'root@10.0.0.1:22\n$ uname -a', meta: ['超时: 20s'] },
  )

  assert.equal(
    formatApprovalCommand({
      tool: 'fs_write',
      summary: 'write file',
      args: { path: 'a.txt', content: 'hi' },
    }),
    null,
  )
})

test('traceFormat formats fs_write, fs_edit, ssh_write_file, doc_save, diff lines, and header summaries', () => {
  const writeArgs = formatTraceArgs('fs_write', { path: 'src/app.py', content: 'line1\r\nline2' })
  assert.deepEqual(writeArgs, {
    label: '写入文件',
    code: 'line1\nline2',
    meta: ['src/app.py', '2 行'],
  })

  const editArgs = formatTraceArgs('fs_edit', {
    path: 'src/app.py',
    target: 'old = 1',
    replacement: 'new = 2\nextra = 3',
  })
  assert.equal(editArgs?.label, '代码改动')
  assert.equal(editArgs?.isDiff, true)
  assert.ok(editArgs?.code.includes('-old = 1'))
  assert.ok(editArgs?.code.includes('+new = 2'))

  const diffText = buildSyntheticEditDiff('a = 1', 'a = 2', 'src/a.py')
  assert.equal(isUnifiedDiffText(diffText), true)
  const parsed = parseDiffLines(diffText)
  assert.ok(parsed.some((l) => l.kind === 'meta'))
  assert.ok(parsed.some((l) => l.kind === 'hunk'))
  assert.ok(parsed.some((l) => l.kind === 'del' && l.text === '-a = 1'))
  assert.ok(parsed.some((l) => l.kind === 'add' && l.text === '+a = 2'))

  const editOut = formatTraceOutput(
    'fs_edit',
    JSON.stringify({
      ok: true,
      path: 'D:/work/app.py',
      replacements: 1,
      added: 2,
      removed: 1,
      diff: diffText,
    }),
  )
  assert.ok(editOut.startsWith('[替换 1 处 · +2 -1 · D:/work/app.py]\n'))
  assert.equal(isUnifiedDiffText(editOut), true)

  const docOut = formatTraceOutput('doc_save', JSON.stringify({ ok: true, document: { id: 'doc_1', name: '设计方案' } }))
  assert.equal(docOut, '[已归档 · 设计方案]')

  const headEdit = summarizeTraceHeader(
    'fs_edit',
    { path: 'D:/work/app.py', target: 'x', replacement: 'y\nz' },
    JSON.stringify({ ok: true, path: 'D:/work/app.py', added: 2, removed: 1 }),
  )
  assert.deepEqual(headEdit, { target: 'app.py', added: 2, removed: 1, badge: '修改' })

  const sshArgs = formatTraceArgs('ssh_write_file', { host_id: 'prod', path: '/etc/demo.conf', content: 'k=v' })
  assert.equal(sshArgs?.label, '写入远程文件')
  assert.ok(sshArgs?.meta.includes('主机: prod'))
})
