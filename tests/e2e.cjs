const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'omnicore-e2e-'))
const dir = process.env.E2E_SHOTS || data
fs.mkdirSync(dir, { recursive: true })
let proc
async function start() {
  const binary = path.resolve(process.env.E2E_BIN || 'release/omnicore')
  // Never connect to the user's data, DeepSeek account, or running service.
  const env = { ...process.env }
  for (const key of ['XIAOJING_TOKEN', 'DEEPSEEK_API_KEY', 'DEEPSEEK_API_KEY_FILE']) delete env[key]
  delete env.XIAOJING_MCP_STDIO
  if (process.env.E2E_CN) {
    const file = path.join(data, 'adapters.json')
    fs.writeFileSync(
      file,
      JSON.stringify({
        dingtalk: {
          executable: process.execPath,
          args: [path.resolve('tests/fixture-mcp.cjs')],
          env: { XJ_FIXTURE_LOG: path.join(data, 'calls') },
        },
      }),
      { mode: 0o600 },
    )
    env.XIAOJING_MCP_STDIO = file
  }
  proc = spawn(binary, ['-addr', '127.0.0.1:0', '-data', data], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 9000)
    proc.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    proc.stderr.on('data', (line) => {
      const address = String(line).match(/127\.0\.0\.1:\d+/)?.[0]
      if (address) {
        clearTimeout(timer)
        resolve('http://' + address)
      }
    })
  })
}
const mobile = process.argv.includes('mobile')
const steps = [],
  errors = []
let browser, page
const key = String(Date.now()).slice(-5)
const log = (s) => {
  steps.push(s)
  console.log('✓', s)
}
const click = (name, root = page) => root.getByRole('button', { name, exact: true }).first().click()
const named = (name, root = page) => root.getByRole('button', { name }).first()
const shot = async (name) => {
  await page.waitForTimeout(120)
  const path = dir + '/' + (mobile ? 'm-' : '') + name + '.png'
  await page.screenshot({ path, animations: 'disabled', timeout: 6000 })
  const bad = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'body,.pane,.dialog-body,.page,.compose-area,.messages,.app,.work-form',
      ),
    ]
      .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 4)
      .map((n) => [n.className, n.scrollWidth, n.clientWidth]),
  )
  assert.deepEqual(bad, [], '页面出现横向溢出 ' + name + ' ' + JSON.stringify(bad))
}
const quick = async (name) => {
  await click('添加附件或使用工具')
  await click(name, page.locator('.plus-pop'))
}
const whale = async () => {
  if (mobile) await click('打开侧边栏')
  await page.locator('aside .brand').click()
}
const nav = async (n) => {
  if (await page.locator('dialog[open].settings-dialog').count()) await click('关闭', dialog())
  if (mobile) await click('打开侧边栏')
  await click(n, page.locator('aside'))
}
const send = async (s) => {
  const field = page.getByRole('textbox', { name: '消息' })
  await field.fill(s)
  await field.press('Enter')
}
const message = async (s) =>
  await page.locator('main:visible').getByText(s, { exact: false }).last().waitFor({ state: 'visible' })
const dialog = () => page.locator('dialog[open]').last()
async function checkTurn() {
  await nav('与Omni对话')
  await send('整理会议资料，生成报告并安排跟进')
  assert.equal(await page.getByLabel('任务类型').inputValue(), 'digest')
  await click('粘贴材料')
  await page
    .getByLabel('材料正文')
    .fill('会议结论：已通过评审。\n待办：明天或后天复核蓝鲸项目 ' + key + '。')
  await click('开始执行')
  await page.locator('.task-receipt').getByRole('button', { name: '前往核对' }).click({ timeout: 16000 })
  await page.getByLabel('待办日期 1').fill('2030-12-17')
  await page.getByLabel('待办时间 1').fill('16:20')
  await shot('deadline')
  await click('确认执行 1 项')
  await page.locator('.next-job').waitFor()
  await nav('与Omni对话')
  await page
    .locator('.task-receipt')
    .getByRole('button', { name: '查看结果' })
    .waitFor({ timeout: 16000 })
  await shot('chat-receipt')
  await click('引用报告')
  await page.locator('.file-tag').first().waitFor()
  await page
    .getByRole('button', { name: /移除 资料整理/ })
    .first()
    .click()
  await page.reload()
  await page.locator('.task-receipt').getByRole('button', { name: '查看结果' }).click()
  await page.locator('.result-body').waitFor()
  await nav('日程与待办')
  await click('全部待办')
  await page
    .getByText('明天或后天复核蓝鲸项目 ' + key, { exact: false })
    .first()
    .waitFor()
  log('single-chat task receipt, deadline correction, report reuse and reopen')
}
async function run() {
  const activity = process.env.E2E_ACTIVITY_URL
  if (activity) assert.match(activity, /^http:\/\/127\.0\.0\.1:\d+$/)
  const base = activity || (await start())
  browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_BIN || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    headless: true,
    args: ['--disable-dev-shm-usage'],
  })
  page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 800 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
    acceptDownloads: true,
  })
  page.setDefaultTimeout(8500)
  page.on('pageerror', (e) => {
    console.log('page error', e.message)
    errors.push(e.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('browser', m.text().slice(0, 180))
  })
  page.on('response', (r) => {
    if (r.status() >= 400) console.log('response', r.status(), r.url())
  })
  await page.goto(base, { waitUntil: 'networkidle' })
  await page
    .getByLabel('配对令牌')
    .fill(
      activity
        ? process.env.E2E_ACTIVITY_TOKEN
        : fs.readFileSync(path.join(data, 'access.token'), 'utf8').trim(),
    )
  await click('进入灵核')
  await page.locator('.personal-note').waitFor()
  log('isolated server and token login')
  await shot('welcome')
  assert.equal(
    await page
      .locator('aside')
      .getByText(/新对话|最近对话|Omni浏览器|记忆与资料/)
      .count(),
    0,
  )
  if (!mobile) {
    await click('展开侧边栏')
    await shot('expanded')
    await click('收起侧边栏')
  }
  await page.locator('.conversation-contact button[title=打开浏览器]').click()
  await page.getByText('从一个网址开始').waitFor()
  await whale()
  await page.locator('.personal-note').waitFor()
  assert.equal(await page.getByText('智能执行', { exact: true }).count(), 0)
  assert.equal(await page.getByText('深度思考', { exact: true }).count(), 0)
  assert.equal(await page.locator('.hero,.quick-grid,.home,.model-top').count(), 0)
  const inputBox = await page.getByLabel('消息', { exact: true }).boundingBox()
  assert(inputBox.y >= page.viewportSize().height - 116, '对话输入不在底部')
  if (activity) {
    await require('./activity.cjs')({ page, log, click, dialog, nav, send, message, shot, mobile })
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.E2E_OFFICE) {
    await require('./office.cjs')({ page, log, nav, click, shot, dialog })
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.E2E_COMPANY) {
    await require('./company.cjs')({ page, log, click, dialog, nav, send, message, quick, shot, mobile })
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.E2E_CN) {
    await nav('设置')
    await click('接入', dialog())
    await named('美团 接入详情').waitFor()
    await shot('connectors')
    assert.equal(await page.locator('.mcp-card').count(), 100)
    await click('美团 接入详情')
    await page.getByLabel('厂商提供的 MCP 服务地址', { exact: false }).waitFor()
    await shot('meituan')
    await click('全部接入')
    await click('滴滴 接入详情')
    assert.equal(await page.getByLabel('运行环境').inputValue(), '0')
    await shot('didi')
    await click('全部接入')
    await page.getByLabel('搜索接入服务').fill('钉钉')
    await click('钉钉 接入详情')
    await click('验证并接入')
    await page.locator('.mcp-tool').first().waitFor({ timeout: 17000 })
    assert(!fs.existsSync(path.join(data, 'calls')))
    await shot('mcp-connected')
    await page.locator('.mcp-tool').filter({ hasText: 'create_order' }).click()
    await page.getByLabel('测试商品', { exact: false }).fill('低糖咖啡')
    await click('下一步，核对调用')
    await page.locator('.mcp-call').waitFor({ timeout: 13000 })
    await shot('mcp-review')
    assert(!fs.existsSync(path.join(data, 'calls')))
    await click('确认调用一次')
    await page.getByText('已取得本地模拟回执', { exact: false }).first().waitFor({ timeout: 15000 })
    assert.equal(fs.readFileSync(path.join(data, 'calls'), 'utf8'), 'create_order\n')
    await shot('mcp-result')
    await nav('设置')
    await click('接入')
    await click('钉钉 接入详情')
    await page.getByRole('switch', { name: '启用此连接' }).click()
    await page.getByText('已暂停所有新调用。').waitFor()
    await click('断开连接')
    await click('确认断开')
    await named('滴滴 接入详情').waitFor()
    await click('关闭', dialog())
    log('MCP directory, service-specific setup, isolated tool, one-shot call, pause, remove')
    await nav('应用接管')
    await page.getByLabel('搜索国内服务').waitFor()
    await shot('domestic')
    await page.locator('.cn-service').filter({ hasText: '多平台简报' }).click()
    await shot('news-config')
    await click('取消', dialog())
    await nav('与Omni对话')
    await send('查明天北京南到上海虹桥的高铁')
    const official = page.getByRole('link', { name: /查看当日车次与余票/ })
    await official.waitFor({ timeout: 13000 })
    assert.equal(new URL(await official.getAttribute('href')).searchParams.get('ts'), '上海虹桥,AOH')
    await shot('train')
    await send('在小红书搜杭州周末徒步')
    assert.equal(await page.getByLabel('站内关键词').inputValue(), '杭州周末徒步')
    await click('完成', dialog())
    await send('生成今日简报')
    await page
      .locator('.task-receipt')
      .last()
      .getByRole('button', { name: '查看结果' })
      .waitFor({ timeout: 13000 })
    await shot('direct')
    await nav('设置')
    await click('个人偏好', dialog())
    await shot('initiative')
    await click('适中', dialog())
    await page.locator('button[aria-pressed=true]').filter({ hasText: '适中' }).waitFor()
    await click('关闭', dialog())
    await send('生成今日简报')
    await page.getByLabel('任务目标').waitFor()
    await click('取消', dialog())
    log('domestic services, station lookup, site search and adjustable proactivity')
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.E2E_CONTACT) {
    await send('小宇')
    await message('好，小宇。以后我就这么叫你。')
    await page.reload()
    await page.locator('.personal-note.stored').waitFor()
    await send('我叫什么？')
    await message('你让我叫你「小宇」')
    await shot('contact')
    await click('对话选项')
    await click('我的称呼')
    assert.equal(await dialog().locator('input').first().inputValue(), '小宇')
    await click('关闭', dialog())
    await send('明天下午四点提醒我把方案交给团队')
    await page.locator('.suggestion').last().waitFor()
    await message('明天 16:00 提醒你')
    await page.locator('.suggestion .reminder-tip').last().waitFor()
    assert.equal(await page.getByText('已添加待办', { exact: true }).count(), 0)
    await shot('contact-plan')
    log('personal greeting, nickname, continuity and docked composer')
    assert.deepEqual(errors, [])
    return
  }
  if (process.env.E2E_TURN_ONLY) {
    await checkTurn()
    assert.deepEqual(errors, [])
    return
  }
  if (!process.env.E2E_EXTRA_ONLY) {
    await quick('整理资料')
    await click('粘贴材料')
    const source =
      '会议记录 ' +
      key +
      '\n结论：新海岸项目进入产品验收。预算控制在 5 万元内。\n待办：核对供应商报价 ' +
      key +
      '。\n行动项：提交新版设计方案 ' +
      key +
      '。'
    await page.getByRole('textbox', { name: '材料正文' }).fill(source)
    await click('加入任务')
    await shot('goal')
    await click('开始执行')
    await page.getByText('已自动处理', { exact: true }).waitFor()
    await shot('receipt')
    assert.equal(await page.locator('.receipt').count(), 3)
    log('agent produced archive and 2 follow-ups')
    await click('预览文件')
    await shot('output')
    const [download] = await Promise.all([page.waitForEvent('download'), click('下载 Word')])
    await download.saveAs(dir + '/sample-output.docx')
    await click('关闭', dialog())
    log('Word export')
    await page.locator('.receipt').first().click()
    await page.locator('.pref-library .doc-main').first().waitFor()
    await shot('docs')
    await page.locator('.pref-library .doc-main').first().click()
    assert((await dialog().innerText()).includes('新海岸项目'))
    await click('关闭', dialog())
    await nav('日程与待办')
    await click('全部待办')
    await page
      .getByText('核对供应商报价 ' + key, { exact: false })
      .first()
      .waitFor()
    await shot('agenda')
    await page
      .getByRole('button', { name: '完成 核对供应商报价 ' + key })
      .first()
      .click()
    await click('已完成', page.locator('.tabs'))
    await page
      .getByText('核对供应商报价 ' + key, { exact: false })
      .first()
      .waitFor()
    log('task archive, completion and filter')
    await nav('与Omni对话')
    await send('记住我喜欢冷萃咖啡 ' + key)
    await message('已记下')
    await send('明天下午三点提醒我开会 ' + key)
    await message('开会 ' + key)
    await page.locator('.suggestion').last().waitFor()
    await shot('chat')
    await send('我的偏好有哪些？')
    await page
      .locator('.assistant')
      .last()
      .getByText(/我记得这些/)
      .waitFor()
    await send('帮我写一封英语求职信')
    await page.locator('.assistant .response-links .soft-blue').last().waitFor()
    await shot('nokey')
    log('Chinese chat, memory recall, task parsing and connection hint')
    await page.locator('.msg-actions .icon-btn[aria-label="收藏消息"]').first().click()
    await nav('我的收藏')
    await page.locator('article.favorite').first().waitFor()
    await shot('favorites')
    await nav('设置')
    await click('记忆与资料', dialog())
    await page.locator('.pref-library .primary-tabs button').first().click()
    await page.locator('.memory-card').first().waitFor()
    await shot('memories')
    await page.locator('.pref-library .primary-tabs button').last().click()
    await page.locator('.pref-library input[type=file]').setInputFiles(dir + '/sample-output.docx')
    await page.getByText('sample-output.docx').first().waitFor()
    await page.getByText('sample-output.docx').first().click()
    assert((await dialog().innerText()).includes('新海岸项目'))
    await click('关闭', dialog())
    log('DOCX readback and library')
    await nav('设置')
    await shot('settings')
    assert.equal(
      await page.getByRole('switch', { name: '智能执行' }).getAttribute('aria-checked'),
      'true',
    )
    assert.equal(await page.getByLabel('思考等级').inputValue(), 'high')
    await page.getByLabel('思考等级').selectOption('max')
    await page
      .locator('select[aria-label="思考等级"] option:checked[value="max"]')
      .waitFor({ state: 'attached' })
    await page.getByLabel('思考等级').selectOption('high')
    await page
      .locator('select[aria-label="思考等级"] option:checked[value="high"]')
      .waitFor({ state: 'attached' })
    await click('用量', dialog())
    await page.locator('.meter-head').waitFor()
    await shot('usage')
    await page.getByLabel('统计周期').selectOption('total')
    await page
      .locator('.meter-lines .spread')
      .filter({ hasText: '完成的内置任务' })
      .getByText('1 次')
      .waitFor()
    await click('刷新用量')
    await click('记忆与灵魂')
    assert.equal(
      await page.getByRole('switch', { name: '自动更新记忆' }).getAttribute('aria-checked'),
      'true',
    )
    assert.equal(
      await page.getByRole('switch', { name: '自动更新灵魂' }).getAttribute('aria-checked'),
      'true',
    )
    await shot('soul')
    await click('个人偏好')
    await shot('profile')
    await click('设备同步')
    await shot('sync')
    await click('数据管理')
    await shot('data')
    const [backup] = await Promise.all([page.waitForEvent('download'), click('导出', dialog())])
    assert(backup.suggestedFilename().endsWith('.json'))
    await click('关闭', dialog())
    log('settings and backup')
    await nav('搜索')
    await page.getByRole('searchbox').fill(key)
    await shot('search')
    await click('关闭', dialog())
    await nav('任务中心')
    await shot('center')
    await page
      .getByRole('button', { name: /定时任务/ })
      .first()
      .click()
    await page.getByRole('button', { name: '新建定时任务' }).first().click()
    await page.getByRole('combobox', { name: '任务类型' }).selectOption('digest')
    await page.getByRole('combobox', { name: '触发方式' }).selectOption('watch')
    await shot('watch')
    await click('保存并开启')
    await page.locator('.routine-row').first().waitFor()
    await shot('routines')
    await page.locator('.routine-row [role=switch]').first().click()
    await page.waitForTimeout(100)
    await page.locator('.routine-row [aria-label="删除定时任务"]').first().click()
    await click('删除', dialog())
    await page.waitForTimeout(200)
    log('watch routine create, toggle and removal')
    await nav('与Omni对话')
    await quick('今日简报')
    await click('开始执行')
    await page.locator('.result-body').waitFor()
    await shot('briefing')
    log('briefing skill and execution details')
    await page.reload()
    await page.waitForLoadState('networkidle')
    await page.locator('main .you').filter({ hasText: '记住我喜欢冷萃咖啡' }).first().waitFor()
    assert.equal(await page.locator('main .you').count(), 4)
    await nav('任务中心')
    assert((await page.locator('.job-line').count()) >= 2)
    log('persisted across page reload')
    await nav('与Omni对话')
    await send('每个工作日早上八点生成今日简报')
    assert.equal(await page.getByLabel('触发方式').inputValue(), 'weekdays')
    assert.equal(await page.getByLabel('执行时间').inputValue(), '08:00')
    await shot('natural-schedule')
    await click('关闭', dialog())
    await send('每周五下午三点提醒我准备周报')
    assert.equal(await page.getByLabel('触发方式').inputValue(), 'weekly')
    assert.equal(await page.getByLabel('执行时间').inputValue(), '15:00')
    assert.equal(await page.getByRole('combobox', { name: '星期', exact: true }).inputValue(), '5')
    assert.equal(await page.getByLabel('提醒内容').inputValue(), '准备周报')
    await shot('recurring-reminder')
    await click('保存并开启')
    await page.locator('.routine-row').first().waitFor()
    log('natural language weekdays and recurring reminders')
    await nav('与Omni对话')
    await send('每次有新资料就自动整理成报告')
    assert.equal(await page.getByLabel('触发方式').inputValue(), 'watch')
    await click('关闭', dialog())
    await send('帮我查资料，结合附件生成报告，归档并安排跟进')
    assert.equal(await page.getByLabel('任务类型').inputValue(), 'research')
    await page.getByLabel('任务目标').fill('调查新海岸产品并核对资料')
    await click('连接模型', dialog())
    await page.getByLabel('模型 API Key').waitFor()
    await click('关闭', dialog())
    assert.equal(await page.getByLabel('任务目标').inputValue(), '调查新海岸产品并核对资料')
    await click('取消', dialog())
    log('web research routing, key setup preserves task')
    await nav('与Omni对话')
    await quick('整理资料')
    await click('示例材料')
    await page.getByLabel('任务目标').fill('整理会议资料，等我确认后加入待办，不要归档')
    assert.equal(
      await page.getByRole('switch', { name: '自主处理' }).getAttribute('aria-checked'),
      'false',
    )
    await click('开始执行')
    await page.locator('.check-changes').waitFor()
    assert.equal(await page.locator('.check-changes input').count(), 2)
    await page.locator('.check-changes input').first().uncheck()
    await shot('approve')
    await click('确认执行 1 项')
    await page.locator('.next-job').waitFor()
    assert.equal(await page.locator('.receipt').count(), 0)
    await nav('日程与待办')
    await click('全部待办')
    assert.equal(await page.getByText('核对供应商报价和运费', { exact: true }).count(), 0)
    await page
      .getByText(/整理样品测试结果/)
      .first()
      .waitFor()
    log('partial approval and explicit restrictions')
    await nav('与Omni对话')
    await quick('整理资料')
    await click('粘贴材料')
    await page.getByLabel('材料正文').fill('待办：归档后撤销 ' + key + '。')
    await click('开始执行')
    await page.locator('.receipt').first().waitFor()
    assert.equal(await page.locator('.receipt').count(), 2)
    await click('撤销', page.locator('.receipts'))
    await click('撤销', dialog())
    await page.locator('.receipts').waitFor({ state: 'hidden' })
    await nav('日程与待办')
    await click('全部待办')
    assert.equal(await page.getByText('归档后撤销 ' + key, { exact: true }).count(), 0)
    log('paste on submission and one-step undo')
    await checkTurn()
  }
  await nav('与Omni对话')
  await send('我喜欢喝冰美式')
  await message('已记下这条偏好')
  await page.locator('.toast').filter({ hasText: '记忆已自动更新' }).waitFor()
  await send('以后请简洁回答')
  await message('已更新我的交流方式')
  await page.locator('.toast').filter({ hasText: '灵魂偏好已自动更新' }).waitFor()
  await send('以后请详细回答')
  await page.locator('.assistant').filter({ hasText: '已更新我的交流方式' }).nth(1).waitFor()
  await nav('设置')
  await click('记忆与灵魂')
  await page.locator('.learned-line').getByText('以后请详细回答', { exact: true }).waitFor()
  await click('恢复上一版')
  await page.locator('.learned-line').getByText('以后请简洁回答', { exact: true }).waitFor()
  await shot('soul-learn')
  await click('关闭', dialog())
  log('automatic preference and soul updates with rollback')
  await nav('应用接管')
  await click('邮箱')
  await click('连接第一个邮箱')
  await shot('mail-connect')
  await click('取消', dialog())
  await shot('inbox')
  await click('Windows 软件')
  await shot('win')
  await page
    .getByPlaceholder('粘贴需要整理的部分', { exact: false })
    .fill('聊天内容记录。\\n待办：明天反馈设计稿。')
  await click('交给Omni整理')
  assert.equal(
    await page.getByRole('switch', { name: '自主处理' }).getAttribute('aria-checked'),
    'false',
  )
  assert.equal(await page.getByLabel('报告归档到资料库').isChecked(), false)
  await click('取消', dialog())
  await nav('与Omni对话')
  await send('用微信给小王发一条消息：上午十点见。')
  await page.getByPlaceholder('准备填入原应用的文字…').waitFor()
  assert.equal(await page.getByPlaceholder('准备填入原应用的文字…').inputValue(), '上午十点见。')
  await shot('app-draft')
  log('mail setup, software scope, review and application draft')
  await whale()
  await page.getByText('从一个网址开始').waitFor()
  await shot('independent-browser')
  await page.getByLabel('网址或搜索词').fill('file:///invalid')
  await click('打开网页')
  await page.getByText('请使用可公开访问的 HTTP 或 HTTPS 网页').waitFor()
  if (process.env.E2E_WEB && !mobile) {
    await page.getByLabel('网址或搜索词').fill('https://api-docs.deepseek.com/zh-cn/')
    await click('打开网页')
    await page.locator('.browser-frame img').waitFor({ timeout: 38000 })
    await page.locator('.view-live').first().waitFor({ timeout: 10500 })
    await shot('public-browser')
    await page.evaluate(() => {
      window.omnicoreHidden = true
      window.dispatchEvent(new Event('omnicore:visibility'))
    })
    await page.locator('.view-live').first().waitFor({ state: 'hidden' })
    await page.evaluate(() => {
      window.omnicoreHidden = false
      window.dispatchEvent(new Event('omnicore:visibility'))
    })
    await page.locator('.view-live').first().waitFor({ timeout: 10500 })
    log('live browser surface disconnects and reattaches on tray events')
    await click('新建标签页')
    await page.getByText('从一个网址开始').waitFor()
    await click('关闭空白标签页')
    await page.locator('.browser-frame img').waitFor()
    await click('页面文字')
    assert((await page.locator('.browser-extract').innerText()).includes('DeepSeek'))
    await click('保存本屏')
    await page.getByText('已保存本屏文字').waitFor()
    await click('交给Omni')
    assert(
      (await page.getByLabel('浏览器起始地址').inputValue()).startsWith(
        'https://api-docs.deepseek.com/',
      ),
    )
    // A warm four-screen read can finish before a round-trip to the test
    // runner. Request control as soon as the visible button becomes enabled.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const el = document.querySelector('.live-browser-head .primary:not(:disabled)')
        if (el?.textContent.trim() === '接管') {
          observer.disconnect()
          el.click()
        }
      })
      observer.observe(document.body, { attributes: true, childList: true, subtree: true })
    })
    await click('开始执行')
    await page.getByText('你已接管 · Omni已暂停').waitFor()
    await shot('takeover')
    await click('下翻')
    await page.locator('.browser-reading button').first().waitFor()
    await click('交给Omni')
    await page.getByRole('button', { name: '接管', exact: true }).waitFor()
    await shot('agent-browsing')
    await page.getByRole('button', { name: '查看结果', exact: true }).click({ timeout: 38000 })
    await page.locator('.page-preview').waitFor({ timeout: 48000 })
    await page.locator('.result-body').waitFor({ timeout: 43000 })
    await shot('browser-result')
    await whale()
    await click('关闭页面')
    await page.getByText('从一个网址开始').waitFor()
    log('independent Chromium browsing, tabs, handoff, autonomous report and close')
  }
  await nav('与Omni对话')
  await send('先确认，用浏览器打开 https://example.org/，逐屏提取内容')
  assert.equal(await page.getByLabel('浏览器起始地址').inputValue(), 'https://example.org/')
  await click('取消', dialog())
  log('browser safety and natural language routing')
  assert.deepEqual(errors, [])
}
run()
  .catch(async (e) => {
    console.error('FAILED', e.message)
    if (page) {
      await shot('failed').catch(() => {})
      console.log((await page.locator('body').innerText()).slice(-1200))
    }
    process.exitCode = 1
  })
  .finally(async () => {
    if (browser) await browser.close()
    if (proc?.pid && proc.exitCode === null) {
      proc.kill('SIGTERM')
      await once(proc, 'exit')
    }
    fs.rmSync(data, { recursive: true, force: true })
  })
