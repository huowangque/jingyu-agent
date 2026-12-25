// Normalize LaTeX math delimiters outside fenced/inline code for remark-math.

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && src[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function splitBlockquotePrefix(line: string): { prefix: string; body: string } {
  const m = /^((?:[ \t]*>[ \t]?)*[ \t]*)(.*)$/.exec(line)
  return m ? { prefix: m[1], body: m[2] } : { prefix: '', body: line }
}

function formatDisplayBlock(rawBody: string, prefix: string): string {
  const trimmed = rawBody.trim()
  if (!trimmed) return `${prefix}$$\n${prefix}$$`
  const innerLines = trimmed.split('\n').map((line) => (prefix ? prefix + line : line))
  return `${prefix}$$\n${innerLines.join('\n')}\n${prefix}$$`
}

function normalizeInlineSegments(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '`') {
      let tickEnd = i
      while (tickEnd < text.length && text[tickEnd] === '`') tickEnd++
      const ticks = text.slice(i, tickEnd)
      const closeIdx = text.indexOf(ticks, tickEnd)
      if (closeIdx >= 0) {
        out += text.slice(i, closeIdx + ticks.length)
        i = closeIdx + ticks.length
        continue
      }
      out += ticks
      i = tickEnd
      continue
    }

    if (text[i] === '\\' && !isEscaped(text, i) && i + 1 < text.length) {
      const next = text[i + 1]
      if (next === '[') {
        const closeIdx = findClosingDelimiter(text, i + 2, '\\]')
        if (closeIdx >= 0) {
          const inner = text.slice(i + 2, closeIdx).trim()
          const lineStart = out.lastIndexOf('\n') + 1
          const linePrefix = out.slice(lineStart)
          const { prefix, body } = splitBlockquotePrefix(linePrefix)
          const blockPrefix = prefix.includes('>') ? prefix : ''
          const needsLeadingNl = body.trim().length > 0
          let nextPos = closeIdx + 2
          const needsTrailingNl = nextPos < text.length && text[nextPos] !== '\n'
          if (needsLeadingNl) out = out.replace(/[ \t]+$/, '')
          if (needsTrailingNl) {
            while (nextPos < text.length && (text[nextPos] === ' ' || text[nextPos] === '\t')) nextPos++
          }
          out +=
            (needsLeadingNl ? '\n' : '') +
            formatDisplayBlock(inner, blockPrefix) +
            (needsTrailingNl ? '\n' + blockPrefix : '')
          i = nextPos
          continue
        }
      } else if (next === '(') {
        const closeIdx = findClosingDelimiter(text, i + 2, '\\)')
        if (closeIdx >= 0) {
          const inner = text.slice(i + 2, closeIdx).trim()
          out += inner ? `$${inner}$` : text.slice(i, closeIdx + 2)
          i = closeIdx + 2
          continue
        }
      }
    }

    out += text[i]
    i++
  }
  return out
}

function findClosingDelimiter(text: string, from: number, close: string): number {
  let pos = from
  while (pos < text.length) {
    const idx = text.indexOf(close, pos)
    if (idx < 0) return -1
    if (!isEscaped(text, idx)) return idx
    pos = idx + 2
  }
  return -1
}

function normalizeDisplayLines(block: string): string {
  const lines = block.split('\n')
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const rawLine = lines[i]
    const { prefix, body } = splitBlockquotePrefix(rawLine)
    if (body.startsWith('$$') && !body.startsWith('$$$')) {
      const rest = body.slice(2)
      // Single-line standalone $$expr$$
      const closeInLine = findClosingDelimiter(rest, 0, '$$')
      if (closeInLine >= 0 && rest.slice(closeInLine + 2).trim() === '') {
        out.push(formatDisplayBlock(rest.slice(0, closeInLine), prefix))
        i++
        continue
      }
      // Multi-line $$expr\n...\n...$$ block
      if (closeInLine < 0) {
        const acc: string[] = []
        if (rest.trim()) acc.push(rest)
        let j = i + 1
        let closed = false
        while (j < lines.length) {
          const { body: nextBody } = splitBlockquotePrefix(lines[j])
          const endIdx = findClosingDelimiter(nextBody, 0, '$$')
          if (endIdx >= 0 && nextBody.slice(endIdx + 2).trim() === '') {
            if (nextBody.slice(0, endIdx).trim()) acc.push(nextBody.slice(0, endIdx))
            closed = true
            break
          }
          acc.push(nextBody)
          j++
        }
        if (closed) {
          out.push(formatDisplayBlock(acc.join('\n'), prefix))
          i = j + 1
          continue
        }
      }
    }
    out.push(rawLine)
    i++
  }
  return out.join('\n')
}

export function normalizeMathDelimiters(input: string): string {
  if (!input || (!input.includes('$') && !input.includes('\\[') && !input.includes('\\('))) {
    return input
  }
  const normalized = input.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const out: string[] = []
  let plainBuf: string[] = []
  let fenceChar = ''
  let fenceLen = 0

  const flushPlain = () => {
    if (!plainBuf.length) return
    // First convert multi-line \[...\] blocks across plain text while keeping inline backticks safe.
    const chunk = plainBuf.join('\n')
    plainBuf = []
    out.push(normalizeDisplayLines(normalizeInlineSegments(chunk)))
  }

  for (const line of lines) {
    const trimmed = line.replace(/^[ \t]*(?:>[ \t]*)*/, '')
    if (!fenceChar) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed)
      if (open) {
        flushPlain()
        fenceChar = open[1][0]
        fenceLen = open[1].length
        out.push(line)
        continue
      }
      plainBuf.push(line)
    } else {
      out.push(line)
      const close = new RegExp(`^${fenceChar}{${fenceLen},}[ \\t]*$`)
      if (close.test(trimmed)) {
        fenceChar = ''
        fenceLen = 0
      }
    }
  }
  flushPlain()
  return out.join('\n')
}
