import { unzipSync } from 'fflate'

// Extract visible text from OOXML in this tab. Only expected XML parts are
// unpacked. Macros, embedded workbooks, notes and external links are ignored.
const MiB = 1024 * 1024
type Kind = 'docx' | 'xlsx' | 'pptx'
const allow: Record<Kind, RegExp> = {
  docx: /^word\/document\.xml$/,
  xlsx: /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/sheet[0-9]+\.xml)$/,
  pptx: /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide[0-9]+\.xml)$/,
}
function readParts(data: Uint8Array, format: Kind) {
  let budget = 24 * MiB,
    entries = 0
  const seen = new Set<string>()
  const zip = unzipSync(data, {
    filter: (f) => {
      if (++entries > 8192) throw Error('文件中的组件过多')
      if (!allow[format].test(f.name)) return false
      if (
        seen.has(f.name) ||
        f.originalSize > 12 * MiB ||
        (f.compression === 0 && f.size !== f.originalSize) ||
        seen.size >= 220 ||
        (budget -= f.originalSize) < 0
      )
        throw Error('文档内容过大或损坏')
      seen.add(f.name)
      return true
    },
  })
  return (name: string, optional = false) => {
    const part = zip[name]
    if (!part) {
      if (optional) return undefined
      throw Error('文档内容不完整')
    }
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(part)
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('不支持自定义实体')
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw Error('文档内容损坏')
    return doc
  }
}
type Parts = ReturnType<typeof readParts>
const tags = (node: Document | Element | undefined, name: string) =>
  node?.getElementsByTagNameNS('*', name) ?? []
const truth = (value: string | null | undefined) => !!value && /^(1|true|on)$/i.test(value)
const relId = (e: Element) =>
  e.getAttribute('r:id') ||
  Array.from(e.attributes).find(
    (a) => a.localName === 'id' && a.namespaceURI?.endsWith('/relationships'),
  )?.value
function targets(doc: Document | undefined, root: string) {
  const out = new Map<string, string>()
  for (const link of tags(doc, 'Relationship')) {
    const target = link.getAttribute('Target') ?? ''
    const key = link.getAttribute('Id')
    if (!key || !target || link.getAttribute('TargetMode') === 'External') continue
    const name = target.startsWith('/') ? target.slice(1) : root + '/' + target.replace(/^\.\//, '')
    if (
      root === 'ppt'
        ? allow.pptx.test(name) && name.startsWith('ppt/slides/')
        : allow.xlsx.test(name) && name.startsWith('xl/worksheets/')
    ) {
      out.set(key, name)
    }
  }
  return out
}
class TextSink {
  lines: string[] = []
  length = 0
  clipped = false
  constructor(private max: number) {}
  write(text: string) {
    if (!text.trim()) return true
    const space = this.max - this.length
    if (text.length > space) {
      if (space > 0) this.lines.push(text.slice(0, space))
      this.clipped = true
      return false
    }
    this.length += text.length + 1
    this.lines.push(text)
    return true
  }
}
function visibleText(element: Element) {
  let value = ''
  for (const piece of tags(element, 't')) {
    if (piece.closest('rPh')) continue
    value += piece.textContent ?? ''
  }
  return value
}
function paragraphs(doc: Document, out: TextSink, word = false) {
  for (const p of tags(doc, 'p')) {
    let line = ''
    for (const t of tags(p, 't')) {
      if (word) {
        let hidden = false
        for (let el = t.parentElement; el; el = el.parentElement) {
          if (
            el.localName === 'del' ||
            el.localName === 'moveFrom' ||
            (el.localName === 'r' && tags(el, 'vanish').length)
          ) {
            hidden = true
            break
          }
        }
        if (hidden) continue
      }
      line += t.textContent ?? ''
    }
    if (!out.write(line)) return
  }
}
function slides(parts: Parts, out: TextSink) {
  const pres = parts('ppt/presentation.xml')
  const links = targets(parts('ppt/_rels/presentation.xml.rels'), 'ppt')
  let n = 0
  for (const slide of tags(pres, 'sldId')) {
    n++
    const name = links.get(relId(slide) ?? '')
    if (!name) {
      out.clipped = true
      continue
    }
    const doc = parts(name)!
    if (/^(?:false|0|off)$/i.test(doc.documentElement.getAttribute('show') ?? '')) continue
    const part = new TextSink(100000)
    paragraphs(doc, part)
    if (part.lines.length && (!out.write('【第 ' + n + ' 页】') || !out.write(part.lines.join('\n'))))
      return
    if (part.clipped) out.clipped = true
  }
}
function numberStyles(doc?: Document) {
  const custom = new Map<string, string>()
  for (const fmt of tags(doc, 'numFmt'))
    custom.set(fmt.getAttribute('numFmtId') ?? '', fmt.getAttribute('formatCode') ?? '')
  const result: string[] = []
  const formats = tags(doc, 'cellXfs')[0]
  if (formats)
    for (const style of formats.children) {
      const id = style.getAttribute('numFmtId') ?? ''
      const num = Number(id)
      const pattern = (custom.get(id) ?? '').replace(/"[^"]*"|\\.|(\[[^\]]+\])/g, '')
      const date =
        (num >= 14 && num <= 17) ||
        num === 22 ||
        (num >= 27 && num <= 31) ||
        (num >= 34 && num <= 36) ||
        (num >= 50 && num <= 58) ||
        /[yd]/i.test(pattern)
      const clock =
        (num >= 18 && num <= 22) ||
        (num >= 32 && num <= 33) ||
        (num >= 45 && num <= 47) ||
        /[hs]/i.test(pattern)
      result.push(
        date
          ? clock
            ? 'datetime'
            : 'date'
          : clock
            ? 'time'
            : [9, 10].includes(num) || pattern.includes('%')
              ? 'percent'
              : '',
      )
    }
  return result
}
function formatNumber(raw: string, style: string, date1904: boolean) {
  if (!style || !raw) return raw
  const n = Number(raw)
  if (!Number.isFinite(n)) return raw
  if (style === 'percent') return String(Number((100 * n).toPrecision(12))) + '%'
  if (n < 0 || n > 2958465) return raw
  // Account for Excel's fictitious 1900 leap day without changing timezones.
  const start = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, n < 60 ? 31 : 30)
  const iso = new Date(start + Math.round(n * 86400) * 1000).toISOString()
  const date = !date1904 && Math.floor(n) === 60 ? '1900-02-29' : iso.slice(0, 10)
  const time = iso.slice(11, 19)
  return style === 'time' ? time : style === 'date' ? date : date + ' ' + time
}
function column(ref: string) {
  const letters = /^([A-Z]{1,3})\d+$/.exec(ref)?.[1]
  if (!letters) return 0
  let n = 0
  for (const letter of letters) n = n * 26 + letter.charCodeAt(0) - 64
  return n > 16384 ? 0 : n
}
function sheetText(doc: Document, out: TextSink, values: string[], styles: string[], date1904: boolean) {
  const hidden = new Uint8Array(16385)
  for (const col of tags(doc, 'col')) {
    if (truth(col.getAttribute('hidden'))) {
      const min = Number(col.getAttribute('min')),
        max = Number(col.getAttribute('max'))
      if (min >= 1 && max >= min && max <= 16384) hidden.fill(1, min, max + 1)
    }
  }
  for (const row of tags(doc, 'row')) {
    if (truth(row.getAttribute('hidden'))) continue
    let previous = 0,
      line = ''
    for (const cell of row.children) {
      if (cell.localName !== 'c') continue
      const ref = cell.getAttribute('r') ?? ''
      const ix = column(ref) || previous + 1
      if (hidden[ix]) continue
      const t = cell.getAttribute('t')
      const raw = tags(cell, 'v')[0]?.textContent ?? ''
      let v = raw
      if (t === 's') v = /^\d+$/.test(raw) ? (values[Number(raw)] ?? '') : ''
      else if (t === 'inlineStr') v = visibleText(cell)
      else if (t === 'b') v = raw === '1' ? 'TRUE' : 'FALSE'
      else if (t === 'n' || !t) v = formatNumber(raw, styles[Number(cell.getAttribute('s'))], date1904)
      if (!v) {
        if (tags(cell, 'f').length) out.clipped = true
        continue
      }
      const gap = ix - previous
      const entry = v.replace(/[\t\n\r]+/g, ' ')
      line +=
        (gap > 32 ? '\t[' + ref + '] ' : '\t'.repeat(Math.max(0, gap - (previous ? 0 : 1)))) + entry
      previous = ix
      if (line.length > 100000) break
    }
    if (!out.write(line)) return
  }
}
function sheets(parts: Parts, out: TextSink) {
  const book = parts('xl/workbook.xml')
  const links = targets(parts('xl/_rels/workbook.xml.rels'), 'xl')
  const date1904 = truth(tags(book, 'workbookPr')[0]?.getAttribute('date1904'))
  const styles = numberStyles(parts('xl/styles.xml', true))
  const values: string[] = []
  for (const si of tags(parts('xl/sharedStrings.xml', true), 'si')) values.push(visibleText(si))
  for (const sheet of tags(book, 'sheet')) {
    if (['hidden', 'veryHidden'].includes(sheet.getAttribute('state') ?? '')) continue
    const name = links.get(relId(sheet) ?? '')
    if (!name) {
      out.clipped = true
      continue
    }
    const part = new TextSink(100000)
    sheetText(parts(name)!, part, values, styles, date1904)
    if (
      part.lines.length &&
      (!out.write('【工作表 · ' + (sheet.getAttribute('name') || '未命名') + '】') ||
        !out.write(part.lines.join('\n')))
    )
      return
    if (part.clipped) out.clipped = true
  }
}
export function readOffice(data: Uint8Array, format: Kind, capacity: number) {
  const parts = readParts(data, format)
  const out = new TextSink(capacity)
  if (format === 'docx') paragraphs(parts('word/document.xml')!, out, true)
  if (format === 'pptx') slides(parts, out)
  if (format === 'xlsx') sheets(parts, out)
  return { content: out.lines.join('\n'), clipped: out.clipped }
}
