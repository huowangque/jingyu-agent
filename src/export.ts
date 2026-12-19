import { zipSync, strToU8 } from 'fflate'
import type { Output } from './engine'
import type { Row } from './types'
import { download } from './api'

const escapeXML = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
function paragraph(text: string, bold = false, heading = 0) {
  const rule =
    heading === 1
      ? '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="7" w:color="B5D3FF"/></w:pBdr>'
      : ''
  const pProps =
    '<w:pPr>' +
    rule +
    '<w:spacing w:before="' +
    (heading ? 185 : 0) +
    '" w:after="' +
    (heading ? 200 : 110) +
    '" w:line="350" w:lineRule="auto"/>' +
    (heading ? '<w:outlineLvl w:val="' + (heading - 1) + '"/>' : '') +
    '</w:pPr>'
  const runs = text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)')
    .split('**')
    .map((t, i) => {
      const emphasis = bold || i % 2 === 1
      const size = heading === 1 ? 36 : heading ? 27 : 22
      const props =
        '<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>' +
        (emphasis ? '<w:b/>' : '') +
        '<w:color w:val="' +
        (heading ? '1854AC' : '263751') +
        '"/><w:sz w:val="' +
        size +
        '"/></w:rPr>'
      return '<w:r>' + props + '<w:t xml:space="preserve">' + escapeXML(t) + '</w:t></w:r>'
    })
    .join('')
  return '<w:p>' + pProps + runs + '</w:p>'
}
export function buildDocx(o: Output) {
  const lines = o.content.replace(/\r\n/g, '\n').split('\n')
  const body: string[] = []
  if (!lines[0].startsWith('# ')) body.push(paragraph(o.name, true, 1))
  for (const line of lines) {
    if (!line.trim()) continue
    const header = line.match(/^(#{1,5})\s+(.+)/)
    if (header) body.push(paragraph(header[2], true, header[1].length))
    else if (!/^[-: |\t]+$/.test(line)) body.push(paragraph(line.replace(/^[-*]\s+/, '•  ')))
  }
  const document =
    xml +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    body.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1320" w:right="1380" w:bottom="1320" w:left="1380"/></w:sectPr></w:body></w:document>'
  const types =
    xml +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  const rels =
    xml +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  return zipSync({
    '[Content_Types].xml': strToU8(types),
    '_rels/.rels': strToU8(rels),
    'word/document.xml': strToU8(document),
  })
}
export const cleanFilename = (name: string) =>
  name
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .replace(/(^\.+|\.+$)/g, '')
    .slice(0, 92) || '鲸屿交付'
export function safeCSV(raw: string) {
  const rows: string[][] = []
  let row: string[] = [],
    cell = '',
    quoted = false
  function store() {
    row.push(/^[\s"']*[=+\-@＝＋－＠\t\r]/.test(cell) ? "'" + cell : cell)
    cell = ''
  }
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '"') {
      if (quoted && raw[i + 1] === '"') {
        cell += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && c === ',') {
      store()
    } else if (!quoted && (c === '\n' || c === '\r')) {
      store()
      rows.push(row)
      row = []
      if (c === '\r' && raw[i + 1] === '\n') i++
    } else cell += c
  }
  if (cell || row.length) {
    store()
    rows.push(row)
  }
  return rows.map((r) => r.map((c) => '"' + c.replaceAll('"', '""') + '"').join(',')).join('\r\n')
}
export function deliver(o: Output, word = false) {
  const name = cleanFilename(o.name).replace(/\.(md|txt|docx|csv)$/i, '')
  if (word) {
    const buf = buildDocx(o)
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(buf)], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = name + '.docx'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 15000)
  } else if (o.format === 'csv')
    download(name + '.csv', '\ufeff' + safeCSV(o.content), 'text/csv;charset=utf-8')
  else download(name + (o.format === 'markdown' ? '.md' : '.txt'), o.content)
}
export function buildICS(tasks: Row<'task'>[]) {
  const escape = (s: string) =>
    s.replaceAll('\\', '\\\\').replaceAll(',', '\\,').replaceAll(';', '\\;').replace(/\r?\n/g, '\\n')
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//XiaoJing//Personal Agent//ZH',
    'CALSCALE:GREGORIAN',
  ]
  const stamp = new Date().toISOString().split('.')[0].replace(/[-:]/g, '') + 'Z'
  for (const r of tasks) {
    const t = r.data
    if (!t.date || t.done) continue
    const d = t.date.replace(/-/g, '')
    lines.push(
      'BEGIN:VEVENT',
      'UID:' + r.id + '@xiaojing.local',
      'DTSTAMP:' + stamp,
      'SUMMARY:' + escape(t.text),
    )
    if (t.time)
      lines.push(
        'DTSTART:' + d + 'T' + t.time.replace(':', '') + '00',
        'DURATION:PT30M',
        'BEGIN:VALARM',
        'TRIGGER:PT0S',
        'ACTION:DISPLAY',
        'DESCRIPTION:' + escape(t.text),
        'END:VALARM',
      )
    else lines.push('DTSTART;VALUE=DATE:' + d)
    if (t.note) lines.push('DESCRIPTION:' + escape(t.note))
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return (
    lines
      .map((s) => {
        let out = '',
          len = 0
        for (const ch of s) {
          const b = new TextEncoder().encode(ch).length
          if (len + b > 73) {
            out += '\r\n '
            len = 1
          }
          out += ch
          len += b
        }
        return out
      })
      .join('\r\n') + '\r\n'
  )
}
