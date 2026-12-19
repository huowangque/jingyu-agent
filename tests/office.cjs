const assert = require('node:assert/strict')
const path = require('node:path')
const { zipSync, strToU8 } = require('fflate')
module.exports = async ({ page, log, nav, click, shot, dialog }) => {
  const dir = process.env.E2E_OFFICE
  await nav('工作空间')
  const input = page.locator('.space-page input[type=file]')
  const files = ['预算.xlsx', '汇报.pptx', '交付.docx']
  await input.setInputFiles(files.map((file) => path.join(dir, file)))
  for (const f of files) await page.locator('.space-page').getByText(f, { exact: true }).waitFor()
  await shot('office-files')
  const results = []
  for (const name of files) {
    await page.locator('.doc-row .doc-main').filter({ hasText: name }).click()
    const text = await dialog().locator('.space-preview').innerText()
    results.push(text)
    await shot('office-' + name.split('.')[1])
    await click('关闭', dialog())
  }
  assert.match(results[0], /季度预算[\s\S]*第一批\s+2027-03-01\s+5300\s+37.5%/)
  assert.match(results[1], /第 1 页[\s\S]*初步调研[\s\S]*第 3 页[\s\S]*产品结论/)
  assert.match(results[2], /交付要点[\s\S]*可见任务/)
  assert.doesNotMatch(results.join(''), /隐藏|草稿|演讲者|5100/)
  let unexpected = false
  page.on('request', (r) => {
    if (r.url().includes('office-check.invalid')) unexpected = true
  })
  const unsafe =
    '<!DOCTYPE word [<!ENTITY xxe SYSTEM "https://office-check.invalid/">]><word><p><t>&xxe;</t></p></word>'
  await input.setInputFiles({
    name: '错误.docx',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync({ 'word/document.xml': strToU8(unsafe) })),
  })
  await page.getByText('无法解析 DOCX', { exact: false }).waitFor()
  assert.equal(unexpected, false)
  assert.equal(await page.locator('.doc-row').count(), 3)
  log('actual Excel dates, hidden ranges, slide order and speaker notes, DOCX and local XML type checks')
}
