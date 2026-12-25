import test from 'node:test'
import assert from 'node:assert/strict'
import { isImageAttachment, isImageFile, supported } from '../src/files.ts'
import { localReply, makePrompt } from '../src/assistant.ts'
import { computeContextUsage } from '../src/contextUsage.ts'
import { attachmentSchema, defaults, type Attachment, type Message } from '../src/types.ts'

const IMG_PNG_1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const IMG_JPG_2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgK'

const baseCtx = {
  profile: { ...defaults, model: 'gpt-4o', memory: false, agenda: false },
  tasks: [],
  memories: [],
  now: new Date('2026-12-24T12:00:00Z'),
  contextLimit: 128000,
}

test('image helpers and supported extensions accept standard image formats', () => {
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']) {
    assert.ok(supported.split(',').includes(ext), `missing ${ext}`)
  }
  assert.equal(isImageFile({ name: 'shot.png', type: '' }), true)
  assert.equal(isImageFile({ name: 'clipboard', type: 'image/webp' }), true)
  assert.equal(isImageFile({ name: 'notes.md', type: 'text/markdown' }), false)

  const imgAtt: Attachment = {
    name: 'shot.png',
    content: '',
    kind: 'image',
    mimeType: 'image/png',
    dataUrl: IMG_PNG_1,
    width: 1,
    height: 1,
  }
  assert.equal(isImageAttachment(imgAtt), true)
  assert.equal(isImageAttachment({ name: 'a.txt', content: 'hello' }), false)
  assert.doesNotThrow(() => attachmentSchema.parse(imgAtt))
})

test('makePrompt forwards per-message and top-level images without text pollution', () => {
  const img1: Attachment = {
    name: 'first.png',
    content: '',
    kind: 'image',
    mimeType: 'image/png',
    dataUrl: IMG_PNG_1,
  }
  const img2: Attachment = {
    name: 'second.jpg',
    content: '',
    kind: 'image',
    mimeType: 'image/jpeg',
    dataUrl: IMG_JPG_2,
  }
  const doc: Attachment = {
    name: 'spec.txt',
    content: 'sample requirement text',
  }
  const messages: Message[] = [
    { id: 'm1', role: 'user', text: '', files: [img1], at: 1 },
    { id: 'm2', role: 'assistant', text: '看到第一张图了。', at: 2 },
    { id: 'm3', role: 'user', text: '对比一下', files: [img2, doc], at: 3 },
  ]

  const payload = makePrompt(messages, [img2, doc], baseCtx)
  assert.equal(payload.messages.length, 3)
  assert.deepEqual(payload.messages[0].images, [IMG_PNG_1])
  assert.equal(payload.messages[0].content, '')
  assert.deepEqual(payload.messages[2].images, [IMG_JPG_2])
  assert.ok(payload.messages[2].content.includes('【参考文件 spec.txt'))
  assert.ok(!payload.messages[2].content.includes('first.png'))
  assert.ok(!payload.messages[2].content.includes('second.jpg'))
  assert.deepEqual(payload.images, [IMG_JPG_2])
})

test('computeContextUsage counts image attachments as 1000 tokens each', () => {
  const imgAtt: Attachment = {
    name: 'big.png',
    content: '',
    kind: 'image',
    mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,' + 'A'.repeat(40000),
  }
  const withoutImg = computeContextUsage({
    model: 'gpt-4o',
    agentEnabled: false,
    messages: [{ id: 'u1', role: 'user', text: 'hi', at: 1 }],
    draft: '',
    files: [],
  })
  const withDraftImg = computeContextUsage({
    model: 'gpt-4o',
    agentEnabled: false,
    messages: [{ id: 'u1', role: 'user', text: 'hi', at: 1 }],
    draft: '',
    files: [imgAtt],
  })
  const withHistImg = computeContextUsage({
    model: 'gpt-4o',
    agentEnabled: false,
    messages: [
      { id: 'u1', role: 'user', text: 'hi', at: 1 },
      { id: 'u2', role: 'user', text: '', files: [imgAtt], at: 2 },
    ],
    draft: '',
    files: [],
  })
  assert.equal(withDraftImg.breakdown.draft - withoutImg.breakdown.draft, 1000)
  assert.equal(withHistImg.breakdown.history - withoutImg.breakdown.history, 1000)
})

test('localReply guides user to connect multimodal model when offline with image', () => {
  const imgAtt: Attachment = {
    name: 'shot.png',
    content: '',
    kind: 'image',
    mimeType: 'image/png',
    dataUrl: IMG_PNG_1,
  }
  const offline = localReply('这是什么', [imgAtt], baseCtx, false)
  assert.ok(offline?.setup)
  assert.ok(offline?.text.includes('多模态'))
  assert.equal(localReply('这是什么', [imgAtt], baseCtx, true), undefined)
})
