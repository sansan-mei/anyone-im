import { expect, test } from '@playwright/test'

// Runs against both SQLite and MySQL in CI, which covers the raw search query on each.
test('searches message text literally, shows context and returns to the room', async ({ page, baseURL }) => {
  const origin = { Origin: baseURL! }
  const guest = await page.request.post('/api/auth/guest', { headers: origin, data: { displayName: '搜索者' } })
  const headers = { ...origin, 'X-Anyone-User-Id': (await guest.json()).data.user.id as string }
  const created = await page.request.post('/api/rooms', { headers, data: { name: '搜索房间A', visibility: 'public' } })
  const roomId = (await created.json()).data.id as string
  const marker = `检索${Date.now()}`
  const texts = [`${marker} 100% 完成`, `${marker} 100 完成`, ...Array.from({ length: 20 }, (_, i) => `${marker} 第${i}条`)]
  for (const text of texts) expect((await page.request.post(`/api/rooms/${roomId}/messages`, { headers, data: { clientMessageId: crypto.randomUUID(), text } })).ok()).toBe(true)

  const search = async (query: Record<string, string>) => (await (await page.request.get('/api/search', { headers, params: query })).json()).data
  expect((await search({ q: `${marker} 100%` })).results.map((r: any) => r.message.text)).toEqual([texts[0]])
  const first = await search({ q: marker })
  const rest = await search({ q: marker, cursor: first.nextCursor })
  expect([...first.results, ...rest.results].map((r: any) => r.message.text)).toEqual([...texts].reverse())

  await page.goto(`/?room=${roomId}`)
  await page.getByRole('button', { name: '搜索消息' }).click()
  const dialog = page.getByRole('dialog', { name: '搜索消息' })
  await dialog.getByLabel('搜索消息内容').fill(`${marker} 100%`)
  await dialog.getByRole('list', { name: '搜索结果' }).getByRole('button').click()
  await expect(dialog.getByRole('list', { name: '消息上下文' })).toContainText(`${marker} 100 完成`)
  await page.screenshot({ path: test.info().outputPath('message-search-context.png') })
  await dialog.getByRole('button', { name: '进入「搜索房间A」' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name: '搜索房间A', exact: true })).toBeVisible()
})
