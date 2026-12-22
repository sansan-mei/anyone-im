import { expect, test, type Page } from '@playwright/test'

// Where a message sits inside the timeline viewport, after layout has settled.
const offset = async (page: Page, text: string) => {
  await page.waitForTimeout(400)
  return page.getByTestId('message-list').evaluate((el, value) => {
    const item = [...el.querySelectorAll<HTMLElement>('[data-message-id]')].find(node => node.querySelector('.message-text')?.textContent?.startsWith(value))!
    return item.getBoundingClientRect().top - el.getBoundingClientRect().top
  }, `${text}\n`)
}

test('loading history keeps the reader in place', async ({ page }) => {
  const enter = await page.request.post('/api/auth/guest', { data: { displayName: '滚动读者' } })
  const headers = { 'X-Anyone-User-Id': (await enter.json()).data.user.id as string }
  const roomId = (await (await page.request.post('/api/rooms', { headers, data: { name: '滚动验证', visibility: 'public' } })).json()).data.id
  // Uneven heights: the off-screen size estimate is then wrong for most rows.
  for (let seq = 1; seq <= 46; seq++) await page.request.post(`/api/rooms/${roomId}/messages`, { headers, data: { clientMessageId: crypto.randomUUID(), text: `消息 ${seq}\n${'很长的一行内容\n'.repeat(seq % 7 * 3)}尾` } })
  let release = () => {}
  await page.route(/beforeSeq=/, async route => { await new Promise<void>(done => { release = done }); await route.continue() })
  await page.goto(`/?room=${roomId}`)
  const list = page.getByTestId('message-list')
  await expect(list.locator('.message')).toHaveCount(15)
  for (const [first, count] of [[32, 30], [17, 45]]) {
    await list.evaluate(el => { el.scrollTop = 0 })
    const before = await offset(page, `消息 ${first}`)
    await page.getByRole('button', { name: '加载更早消息' }).click()
    release()
    await expect(list.locator('.message')).toHaveCount(count)
    expect(Math.abs(await offset(page, `消息 ${first}`) - before)).toBeLessThan(3)
  }
  // Scrolling while the request is pending must not be undone when it lands.
  await list.evaluate(el => { el.scrollTop = 0 })
  await page.getByRole('button', { name: '加载更早消息' }).click()
  await list.evaluate(el => { el.scrollTop = 300 })
  const moved = await offset(page, '消息 3')
  release()
  await expect(list.locator('.message')).toHaveCount(46)
  expect(Math.abs(await offset(page, '消息 3') - moved)).toBeLessThan(3)
})
