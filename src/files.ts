import type { Attachment } from './types.ts'

export const supported =
  '.txt,.md,.markdown,.pdf,.docx,.xlsx,.pptx,.csv,.tsv,.json,.log,.xml,.yaml,.yml,.ts,.js,.py,.css,.html,.rtf'
const capacity = 100000
export async function readAttachment(file: File): Promise<Attachment> {
  if (file.size > 12 * 1024 * 1024) throw new Error('单个文件不能超过 12 MB')
  const ext = '.' + file.name.toLowerCase().split('.').pop()
  if (!supported.split(',').includes(ext))
    throw new Error('请使用 PDF、DOCX、XLSX、PPTX、CSV 或纯文本文件')
  let content = ''
  let clipped = false
  if (ext === '.pdf') {
    const [pdf, worker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
    pdf.GlobalWorkerOptions.workerSrc = worker.default
    const loader = pdf.getDocument({
      data: await file.arrayBuffer(),
      disableFontFace: true,
      useSystemFonts: false,
    })
    try {
      const doc = await loader.promise
      for (let n = 1; n <= doc.numPages; n++) {
        if (content.length > capacity || n > 180) {
          clipped = true
          break
        }
        const page = await doc.getPage(n)
        const body = await page.getTextContent()
        content +=
          body.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join('') + '\n'
        page.cleanup()
      }
    } catch (e) {
      if (e instanceof Error && e.name === 'PasswordException') throw new Error('请先解密 PDF 文件')
      throw new Error('无法打开此 PDF，请确认文件完整')
    } finally {
      await loader.destroy()
    }
  } else if (ext === '.docx' || ext === '.xlsx' || ext === '.pptx') {
    try {
      const { readOffice } = await import('./office')
      const data = readOffice(
        new Uint8Array(await file.arrayBuffer()),
        ext === '.xlsx' ? 'xlsx' : ext === '.pptx' ? 'pptx' : 'docx',
        capacity,
      )
      content = data.content
      clipped = data.clipped
    } catch {
      throw new Error(
        '无法解析 ' + ext.slice(1).toUpperCase() + ' 文档，请使用未加密、内容完整且大小适中的文件。',
      )
    }
  } else {
    const buffer = await file.slice(0, 500000).arrayBuffer()
    if (file.size > buffer.byteLength) clipped = true
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    } catch {
      content = new TextDecoder('gb18030').decode(buffer)
    }
  }
  content = content.replace(/\u0000/g, '').trim()
  if (!content) throw new Error('没有提取到文字，暂不支持扫描件或空文件')
  return {
    name: file.name,
    content: content.slice(0, capacity),
    clipped: clipped || content.length > capacity,
  }
}
