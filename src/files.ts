import type { Attachment } from './types.ts'

export const imageExtensions = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'] as const
export const imageAccept =
  'image/png,image/jpeg,image/webp,image/gif,image/bmp,.png,.jpg,.jpeg,.webp,.gif,.bmp'
export const supported =
  '.png,.jpg,.jpeg,.webp,.gif,.bmp,.txt,.md,.markdown,.pdf,.docx,.xlsx,.pptx,.csv,.tsv,.json,.log,.xml,.yaml,.yml,.ts,.js,.py,.css,.html,.rtf'

const capacity = 100000
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_IMAGE_EDGE = 1568
const TARGET_DATA_URL_CHARS = 320_000
const HARD_DATA_URL_CHARS = 500_000

function fileExt(name: string): string {
  const idx = name.toLowerCase().lastIndexOf('.')
  return idx >= 0 ? name.toLowerCase().slice(idx) : ''
}

function inferImageMime(file: Pick<File, 'name' | 'type'>): string {
  if (file.type && file.type.startsWith('image/')) return file.type.toLowerCase()
  const ext = fileExt(file.name)
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.bmp') return 'image/bmp'
  return 'image/png'
}

export function isImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type && file.type.toLowerCase().startsWith('image/')) return true
  return (imageExtensions as readonly string[]).includes(fileExt(file.name))
}

export function isImageAttachment(att: Attachment): boolean {
  return att.kind === 'image' || Boolean(att.dataUrl?.startsWith('data:image/'))
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

async function fileToDataUrl(file: File): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('无法读取图片文件'))
      reader.readAsDataURL(file)
    })
  }
  const mime = inferImageMime(file)
  const b64 = arrayBufferToBase64(await file.arrayBuffer())
  return `data:${mime};base64,${b64}`
}

async function readImageAttachment(file: File): Promise<Attachment> {
  if (file.size > MAX_IMAGE_BYTES) throw new Error('单张图片不能超过 20 MB')
  const name = file.name || 'image.png'
  const origMime = inferImageMime(file)

  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
    const rawUrl = await fileToDataUrl(file)
    if (rawUrl.length > HARD_DATA_URL_CHARS) {
      throw new Error('图片体积过大，请压缩后再上传')
    }
    return { name, content: '', kind: 'image', mimeType: origMime, dataUrl: rawUrl }
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('无法解析该图片，请确认文件未损坏'))
      el.src = objectUrl
    })
    const natW = img.naturalWidth || img.width || 1
    const natH = img.naturalHeight || img.height || 1
    const maxDim = Math.max(natW, natH)

    // Keep small PNG/JPEG images lossless to preserve crisp UI text and diagrams.
    if ((origMime === 'image/png' || origMime === 'image/jpeg') && maxDim <= MAX_IMAGE_EDGE) {
      const rawUrl = await fileToDataUrl(file)
      if (rawUrl.length <= TARGET_DATA_URL_CHARS) {
        return {
          name,
          content: '',
          kind: 'image',
          mimeType: origMime,
          dataUrl: rawUrl,
          width: natW,
          height: natH,
        }
      }
    }

    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      const rawUrl = await fileToDataUrl(file)
      if (rawUrl.length > HARD_DATA_URL_CHARS) throw new Error('图片体积过大，请压缩后再上传')
      return {
        name,
        content: '',
        kind: 'image',
        mimeType: origMime,
        dataUrl: rawUrl,
        width: natW,
        height: natH,
      }
    }

    const edgeSteps = [MAX_IMAGE_EDGE, 1024, 768]
    const qualitySteps = [0.86, 0.74, 0.62, 0.48]
    let bestUrl = ''
    let bestW = natW
    let bestH = natH
    for (const edge of edgeSteps) {
      const scale = Math.min(1, edge / maxDim)
      const w = Math.max(1, Math.round(natW * scale))
      const h = Math.max(1, Math.round(natH * scale))
      canvas.width = w
      canvas.height = h
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, w, h)
      ctx.drawImage(img, 0, 0, w, h)
      for (const q of qualitySteps) {
        const candidate = canvas.toDataURL('image/jpeg', q)
        bestUrl = candidate
        bestW = w
        bestH = h
        if (candidate.length <= TARGET_DATA_URL_CHARS) {
          return {
            name,
            content: '',
            kind: 'image',
            mimeType: 'image/jpeg',
            dataUrl: candidate,
            width: w,
            height: h,
          }
        }
      }
    }
    if (bestUrl.length > HARD_DATA_URL_CHARS) {
      throw new Error('图片压缩后仍超过限制，请裁剪或降低分辨率后重试')
    }
    return {
      name,
      content: '',
      kind: 'image',
      mimeType: 'image/jpeg',
      dataUrl: bestUrl,
      width: bestW,
      height: bestH,
    }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function readAttachment(file: File): Promise<Attachment> {
  if (isImageFile(file)) return await readImageAttachment(file)
  if (file.size > 12 * 1024 * 1024) throw new Error('单个文件不能超过 12 MB')
  const ext = fileExt(file.name)
  if (!supported.split(',').includes(ext))
    throw new Error('请使用图片（PNG/JPG/WebP/GIF）、PDF、DOCX、XLSX、PPTX、CSV 或纯文本文件')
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
