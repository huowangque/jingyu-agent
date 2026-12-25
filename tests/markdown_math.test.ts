import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { normalizeMathDelimiters } from '../src/markdownMath.ts'

function renderMarkdown(text: string): string {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkMath, remarkGfm],
        rehypePlugins: [[rehypeKatex, { throwOnError: false, strict: 'ignore' }]],
        skipHtml: true,
      },
      normalizeMathDelimiters(text),
    ),
  )
}

test('normalizeMathDelimiters converts display/inline delimiters and protects code spans', () => {
  const single = '$$p_n(x)=x^n-\\sum_{k=0}^{n-1}\\frac{\\langle x^n,p_k\\rangle}{\\langle p_k,p_k\\rangle}p_k(x)$$'
  assert.equal(normalizeMathDelimiters(single), '$$\np_n(x)=x^n-\\sum_{k=0}^{n-1}\\frac{\\langle x^n,p_k\\rangle}{\\langle p_k,p_k\\rangle}p_k(x)\n$$')

  const multi = '$$p_{n+1}(x)=(x-\\alpha_n)p_n(x)-\\beta_n p_{n-1}(x),\\quad \\beta_n=\\frac{\\langle p_n,p_n\\rangle}{\\langle p_{n-\n1},p_{n-1}\\rangle}$$'
  assert.equal(
    normalizeMathDelimiters(multi),
    '$$\np_{n+1}(x)=(x-\\alpha_n)p_n(x)-\\beta_n p_{n-1}(x),\\quad \\beta_n=\\frac{\\langle p_n,p_n\\rangle}{\\langle p_{n-\n1},p_{n-1}\\rangle}\n$$',
  )

  assert.equal(normalizeMathDelimiters('前文 \\[x^2 + 1\\] 后文'), '前文\n$$\nx^2 + 1\n$$\n后文')
  assert.equal(normalizeMathDelimiters('内联 \\(a+b\\) 结束'), '内联 $a+b$ 结束')
  assert.equal(normalizeMathDelimiters('> $$x=1$$'), '> $$\n> x=1\n> $$')

  // Escaped delimiters must remain untouched.
  assert.equal(normalizeMathDelimiters('\\\\[x\\\\] \\\\(y\\\\)'), '\\\\[x\\\\] \\\\(y\\\\)')

  // CJK-adjacent inline math stays intact for remark-math.
  const cjk = '得到的 $p_n$ 是首一的 $n$ 次多项式。'
  assert.equal(normalizeMathDelimiters(cjk), cjk)

  // Fenced code blocks and inline backtick code spans are never modified.
  const code = '行内 `$$a$$` 与 `\\[b\\]` 与 `\\(c\\)`\n\n```tex\n$$x=1$$\n\\[y=2\\]\n\\(z=3\\)\n```'
  assert.equal(normalizeMathDelimiters(code), code)
})

test('ReactMarkdown + remark-math + rehype-katex renders display, inline, headings, and streaming math', () => {
  const sample = [
    '$$p_n(x)=x^n-\\sum_{k=0}^{n-1}\\frac{\\langle x^n,p_k\\rangle}{\\langle p_k,p_k\\rangle}p_k(x)$$',
    '',
    '得到的 $p_n$ 是首一的 $n$ 次多项式，区间 $(a,b)$，内积 \\(\\langle p_n,p_k\\rangle=0\\)。',
    '',
    '### $[-1,1]$ 上权为 1：勒让德多项式',
    '',
    '\\[P_2(x)=\\tfrac{1}{2}(3x^2-1)\\]',
    '',
    '```tex',
    '$$raw_code_only$$',
    '```',
  ].join('\n')

  const html = renderMarkdown(sample)
  assert.ok(html.includes('class="katex-display"'), 'expected katex-display span')
  assert.equal((html.match(/class="katex-display"/g) || []).length, 2)
  assert.ok(html.includes('class="katex"'), 'expected katex inline span')
  assert.ok(html.includes('<h3') && html.includes('勒让德多项式'), 'expected heading preserved')
  assert.ok(html.includes('$$raw_code_only$$'), 'expected code block literal preserved')

  // Incomplete streaming LaTeX must never throw.
  const partial = renderMarkdown('$$\\frac{1')
  assert.ok(typeof partial === 'string')
})
