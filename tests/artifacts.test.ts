import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyPreviewKind,
  extractConversationArtifacts,
  extractGroupArtifacts,
  isRichPreviewKind,
  parseDelimitedTable,
  prefersPreviewByDefault,
  sortDeliverableFiles,
} from '../src/artifacts.ts'
import type { Message, Row, Stored } from '../src/types.ts'

test('extractConversationArtifacts aggregates deduplicated files, commands, docs, and snippets', () => {
  const docs: Row<'document'>[] = [
    {
      id: 'doc_abc',
      kind: 'document',
      scope: '',
      version: '1',
      at: 200,
      data: { name: '架构总结', text: '# 架构\n完整内容', active: true, generated: true },
    },
  ]

  const messages: Message[] = [
    {
      id: 'm1',
      role: 'assistant',
      at: 100,
      text: '已完成修改：\n\n```python\ndef add(a, b):\n    return a + b\nprint(add(1, 2))\n```',
      traces: [
        {
          id: 'tr_w1',
          name: 'fs_write',
          status: 'done',
          args: { path: 'D:\\repo\\demo.py', content: 'x = 1\ny = 2\n' },
          output: JSON.stringify({
            ok: true,
            path: 'D:\\repo\\demo.py',
            bytes: 12,
            created: true,
            added: 2,
            removed: 0,
            diff: '--- a/demo.py\n+++ b/demo.py\n@@ -0,0 +1,2 @@\n+x = 1\n+y = 2\n',
          }),
        },
        {
          id: 'tr_e1',
          name: 'fs_edit',
          status: 'done',
          // Legacy trace without output.diff should synthesize diff from target/replacement.
          args: { path: 'd:/repo/demo.py', target: 'y = 2', replacement: 'y = 3\nz = 4' },
          output: JSON.stringify({ ok: true, path: 'd:/repo/demo.py', replacements: 1 }),
        },
        {
          id: 'tr_ssh',
          name: 'ssh_write_file',
          status: 'done',
          args: { host_id: 'srv1', path: '/tmp/a.conf', content: 'a=1\nb=2' },
          output: JSON.stringify({ ok: true }),
        },
        {
          id: 'tr_py',
          name: 'python_exec',
          status: 'done',
          durationMs: 42,
          args: { code: 'print("hello")', cwd: 'D:/repo' },
          output: JSON.stringify({ exitCode: 0, stdout: 'hello\n', stderr: '' }),
        },
        {
          id: 'tr_doc',
          name: 'doc_save',
          status: 'done',
          args: { name: '架构总结', text: 'fallback', shared: false },
          output: JSON.stringify({ ok: true, document: { id: 'doc_abc', name: '架构总结' } }),
        },
      ],
    },
  ]

  const res = extractConversationArtifacts(messages, docs)
  assert.equal(res.counts.files, 2)
  assert.equal(res.counts.commands, 1)
  assert.equal(res.counts.docs, 1)
  assert.equal(res.counts.snippets, 1)
  assert.equal(res.counts.total, 5)

  const localFile = res.files.find((f) => !f.remoteHost)
  assert.ok(localFile)
  assert.equal(localFile.editCount, 2)
  assert.equal(localFile.action, 'created')
  assert.equal(localFile.addedLines, 4)
  assert.equal(localFile.removedLines, 1)
  assert.equal(localFile.latestContent, 'x = 1\ny = 2\n')

  const sshFile = res.files.find((f) => f.remoteHost === 'srv1')
  assert.ok(sshFile)
  assert.equal(sshFile.name, 'a.conf')

  assert.equal(res.docs[0].text, '# 架构\n完整内容')
  assert.equal(res.commands[0].exitCode, 0)
  assert.equal(res.snippets[0].language, 'python')
})

test('extractGroupArtifacts gathers outputs from member task threads and group posts', () => {
  const round: Row<'round'> = {
    id: 'round_1',
    kind: 'round',
    scope: 'grp_1',
    version: '1',
    at: 500,
    data: {
      topic: 'Build script',
      started: 500,
      host: '',
      status: 'done',
      mode: 'model',
      people: [],
      posts: [
        {
          member: '',
          phase: 'summary',
          text: '```ts\nconst a = 1\nconst b = 2\nconsole.log(a + b)\n```',
          at: 600,
        },
      ],
      speaker: '',
      phase: 'summary',
      limit: 4,
      tasks: [
        {
          id: 'gt_1',
          member: '',
          title: 'Write module',
          goal: 'Write mod.ts',
          status: 'done',
          threadId: 'th_grp_1',
        },
      ],
    },
  }

  const allRows: Stored[] = [
    {
      id: 'turn_1',
      kind: 'turn',
      scope: '',
      version: '1',
      at: 550,
      data: {
        threadId: 'th_grp_1',
        messages: [
          {
            id: 'gm1',
            role: 'assistant',
            at: 550,
            text: 'Created mod.ts',
            traces: [
              {
                id: 'tr_g1',
                name: 'fs_write',
                status: 'done',
                args: { path: 'D:/repo/mod.ts', content: 'export const x = 1\n' },
                output: JSON.stringify({ ok: true, path: 'D:/repo/mod.ts', created: true, added: 1, removed: 0 }),
              },
            ],
          },
        ],
      },
    },
  ]

  const res = extractGroupArtifacts([round], allRows, [])
  assert.equal(res.counts.files, 1)
  assert.equal(res.counts.snippets, 1)
  assert.equal(res.counts.total, 2)
})


test('preview classifiers, CSV parser, sorting, and backtick deliverable detection', () => {
  assert.equal(classifyPreviewKind('.html'), 'html')
  assert.equal(classifyPreviewKind('demo.SVG'), 'svg')
  assert.equal(classifyPreviewKind('chart.png'), 'image')
  assert.equal(classifyPreviewKind('.pdf'), 'pdf')
  assert.equal(classifyPreviewKind('.docx'), 'docx')
  assert.equal(classifyPreviewKind('.csv'), 'csv')
  assert.equal(classifyPreviewKind('.py'), 'text')
  assert.equal(isRichPreviewKind('html'), true)
  assert.equal(isRichPreviewKind('text'), false)
  assert.equal(prefersPreviewByDefault('html'), true)
  assert.equal(prefersPreviewByDefault('csv'), false)

  const table = parseDelimitedTable('Name,Note\n"Alice, A","Say ""hi"""\nBob,Ok\n', ',')
  assert.deepEqual(table, [
    ['Name', 'Note'],
    ['Alice, A', 'Say "hi"'],
    ['Bob', 'Ok'],
  ])

  const msgs: Message[] = [
    {
      id: 'm_out',
      role: 'assistant',
      at: 900,
      text: '已生成 `C:\\Users\\demo\\Workspace\\snowman.png` 与 `C:\\Users\\demo\\Workspace\\最后一场雪.docx`。',
      traces: [
        {
          id: 'tr_py_gen',
          name: 'fs_write',
          status: 'done',
          args: { path: 'C:\\Users\\demo\\Workspace\\helper.py', content: 'print(1)\n' },
          output: JSON.stringify({ ok: true, path: 'C:\\Users\\demo\\Workspace\\helper.py', created: true }),
        },
        {
          id: 'tr_html_gen',
          name: 'fs_write',
          status: 'done',
          args: { path: 'C:\\Users\\demo\\Workspace\\index.html', content: '<html/>' },
          output: JSON.stringify({ ok: true, path: 'C:\\Users\\demo\\Workspace\\index.html', created: true }),
        },
      ],
    },
  ]

  const res = extractConversationArtifacts(msgs, [])
  const sorted = sortDeliverableFiles(res.files)
  assert.equal(sorted[0].name, 'index.html')
  assert.equal(sorted[1].name, 'snowman.png')
  assert.equal(sorted[2].name, '最后一场雪.docx')
  assert.equal(sorted[3].name, 'helper.py')
  assert.equal(sorted[1].editCount, 0)
  assert.equal(sorted[2].ext, '.docx')
})
