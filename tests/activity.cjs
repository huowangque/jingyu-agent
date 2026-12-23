const assert = require('node:assert/strict')

module.exports = async ({ page, log, click, dialog, nav, send, message, shot, mobile }) => {
  const gate = process.env.E2E_ACTIVITY_GATE
  assert.match(gate, /^http:\/\/127\.0\.0\.1:\d+\/advance$/)
  const advance = async (n = 1, chat = false) => {
    for (let i = 0; i < n; i++) {
      const response = await fetch(chat ? gate + '?chat=1' : gate, {
        method: 'POST',
        headers: { 'X-Fixture': process.env.E2E_ACTIVITY_TOKEN },
        redirect: 'error',
      })
      assert.equal(response.status, 204)
    }
  }
  const status = page.locator('.conversation-contact [role=status]')
  const expectCaption = async (label) => {
    await page.waitForFunction(
      (label) => document.querySelector('.contact-activity')?.textContent === label,
      label,
    )
    const { top, bottom, height, size } = await status.evaluate((n) => {
      const status = n.getBoundingClientRect()
      const name = document.querySelector('.contact-switch').getBoundingClientRect()
      return {
        top: status.top,
        bottom: name.bottom,
        height: status.height,
        size: parseFloat(getComputedStyle(n).fontSize),
      }
    })
    assert(
      top >= bottom - 1 && height <= 27,
      'single caption below name ' + JSON.stringify({ top, bottom, height }),
    )
    assert(size >= 12 && size < 16, 'small clear type')
  }
  const done = async () => {
    await page.locator('.conversation-contact .contact-activity:empty').waitFor({ state: 'attached' })
    assert.equal(await page.locator('.topline.with-activity').count(), 0)
  }
  const hub = async () => {
    await click('切换个人助理')
    await dialog().getByText('添加助理', { exact: true }).waitFor()
  }
  const pinned = async () => {
    await page.waitForFunction(() => {
      const el = document.querySelector('main.messages')
      return el && Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) <= 2
    })
  }
  await done()
  await send('叫我阿棠')
  await message('以后我就这么叫你')
  await send('周末想去杭州放放空。你觉得哪儿适合一个人慢慢走？')
  await expectCaption('正在思考')
  await advance(1, true)
  await expectCaption('正在回复')
  await shot('reply-active')
  await advance(1, true)
  await message('累了就找张长椅')
  await done()
  log('chat waits, streams and folds back into a compact contact')
  await send('帮我查找资料，整理一条杭州西湖边的散步路线，标出来源。')
  await expectCaption('正在制定计划')
  await advance()
  await expectCaption('正在思考下一步')
  await advance()
  await expectCaption('正在搜索资料')
  await page.locator('.toast').waitFor({ state: 'hidden' })
  await pinned()
  await shot('activity')
  const viewport = page.viewportSize()
  for (const [width, height] of mobile
    ? [
        [320, 650],
        [375, 740],
        [750, 375],
      ]
    : [
        [950, 630],
        [1180, 720],
      ]) {
    await page.setViewportSize({ width, height })
    await expectCaption('正在搜索资料')
    await shot('activity-' + width)
    await pinned()
  }
  await page.setViewportSize(viewport)
  await advance()
  await expectCaption('正在核对来源')
  await advance()
  await expectCaption('正在读取网页')
  await pinned()
  await shot('activity-page')
  const more = await page.locator('main.messages').evaluate((el) => el.scrollHeight - el.clientHeight)
  await page.setViewportSize({ ...viewport, height: viewport.height + Math.max(0, more) + 12 })
  await shot('activity-full')
  await page.setViewportSize(viewport)
  // Keep the research call in flight while working with another assistant.
  const colleague = mobile ? '知夏和她的旅行生活研究工作室' : '知夏'
  await hub()
  await click('添加助理', dialog())
  await page.getByLabel('助理名字').fill(colleague)
  await click('赤狐', dialog())
  await click('研究助理', dialog())
  await click('创建助理', dialog())
  await page.locator('.contact-switch').getByText(colleague, { exact: true }).waitFor()
  await done()
  await send('山里的空气为什么闻起来那么清新？')
  await expectCaption('正在思考')
  await shot('activity-colleague')
  await advance(1, true)
  await expectCaption('正在回复')
  await advance(1, true)
  await done()
  await hub()
  await click('切换到Omni', dialog())
  await expectCaption('正在读取网页')
  log('a different assistant sees its own work, switching back recovers live progress')
  await advance()
  await expectCaption('正在梳理网页')
  await advance()
  await expectCaption('正在核对结果')
  await advance(2)
  await expectCaption('等你补充信息')
  await shot('activity-ask')
  await status.getByRole('button').click()
  await page.getByLabel('补充信息').fill('半天')
  await click('发送并继续')
  await nav('与Omni对话')
  await expectCaption('正在思考下一步')
  await advance()
  await page.locator('.task-receipt').getByText('查看结果').waitFor()
  await done()
  await shot('activity-idle')
  log('live plan, search, fetch, synthesis, question, resume, completion and responsive layout')
  await send('我还想聊聊旅行的意义。')
  await expectCaption('正在思考')
  await click('停止生成')
  await message('已停止生成')
  await done()
  log('stopping a reply clears the contact immediately')

  await hub()
  await click('创建讨论群', dialog())
  await dialog().getByLabel('群名').fill('周末出行')
  await click('充分', dialog())
  await click('创建讨论群', dialog())
  await page.getByLabel('讨论议题').fill('周末去杭州散步，如何安排休息时间？')
  await click('开始讨论')
  await expectCaption('Omni 正在思考')
  await advance()
  await expectCaption(colleague + ' 正在思考')
  await shot('activity-group')
  await advance()
  await expectCaption('Omni 正在回应')
  await advance()
  await expectCaption('Omni 正在总结')
  await shot('activity-summary')
  await advance()
  await page.getByText('保存到共享空间', { exact: true }).waitFor()
  await done()
  log('group contact follows the current speaker, response, summary and idle')
}
