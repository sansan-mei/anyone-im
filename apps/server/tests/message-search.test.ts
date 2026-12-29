import { describe, expect, test } from 'bun:test'
import { agent, fixture, guests, useIsolatedDatabase } from './support'

useIsolatedDatabase()

const HOUR = 3600000
const start = Date.UTC(2026, 10, 17, 8)
const say = async (client: ReturnType<typeof agent>, roomId: string, text: string) => (await client.request(`/api/rooms/${roomId}/messages`, { clientMessageId: crypto.randomUUID(), text })).body.data
const find = (client: ReturnType<typeof agent>, q: string, extra: Record<string, string> = {}) => client.request(`/api/search?${new URLSearchParams({ q, ...extra })}`)
const texts = (response: { body: any }) => response.body.data.results.map((r: any) => r.message.text)

describe('message search', () => {
  test('finds only live messages in open rooms the user belongs to', async () => {
    let now = start
    const app = await fixture({ rateLimits: { JOIN: 100 }, roomLifecycle: { now: () => now, sweep: false } })
    const [owner, bob, carol] = await guests(app.url, 'Owner', 'Bob', 'Carol')
    const long = (await owner!.request('/api/rooms', { name: 'Long', password: 'secret 123' })).body.data
    const short = (await owner!.request('/api/rooms', { name: 'Short', password: 'secret 123', lifetime: 'short' })).body.data
    await bob!.request(`/api/rooms/${long.id}/join`, { password: 'secret 123' })
    await say(owner!, long.id, 'Needle in long')
    await say(owner!, short.id, 'needle in short')
    const gone = await say(owner!, long.id, 'needle deleted')
    await owner!.request(`/api/messages/${gone.id}`, undefined, 'DELETE')

    const all = await find(owner!, 'NEEDLE')
    expect(all.status).toBe(200)
    expect(texts(all).sort()).toEqual(['Needle in long', 'needle in short'])
    expect(all.body.data.results.map((r: any) => r.roomName).sort()).toEqual(['Long', 'Short'])
    expect(texts(await find(owner!, 'needle', { roomId: short.id }))).toEqual(['needle in short'])
    // Non-members see nothing and cannot scope to someone else's room.
    expect(texts(await find(carol!, 'needle'))).toEqual([])
    expect((await find(carol!, 'needle', { roomId: long.id })).status).toBe(403)
    await owner!.request(`/api/rooms/${long.id}/members/${bob!.userId}`, undefined, 'DELETE')
    expect(texts(await find(bob!, 'needle'))).toEqual([])
    // An expired room disappears immediately, before the sweep erases it.
    now += 12 * HOUR
    expect(texts(await find(owner!, 'needle'))).toEqual(['Needle in long'])
    expect((await find(owner!, 'needle', { roomId: short.id })).body.error.code).toBe('ROOM_CLOSED')
  })

  test('treats wildcard characters literally, validates input and pages without gaps', async () => {
    const app = await fixture({ rateLimits: { SEND: 100 } })
    const [owner] = await guests(app.url, 'Owner')
    for (const text of ['100% sure', '100 sure', 'a_b', 'axb', 'c:\\temp', '中文内容搜索']) await say(owner!, 'lobby', text)
    expect(texts(await find(owner!, '%'))).toEqual(['100% sure'])
    expect(texts(await find(owner!, 'a_b'))).toEqual(['a_b'])
    expect(texts(await find(owner!, '\\'))).toEqual(['c:\\temp'])
    expect(texts(await find(owner!, '内容'))).toEqual(['中文内容搜索'])
    for (let i = 0; i < 25; i++) await say(owner!, 'lobby', `page ${i}`)
    const first = (await find(owner!, 'page')).body.data
    const second = (await find(owner!, 'page', { cursor: first.nextCursor })).body.data
    expect(first.results).toHaveLength(20)
    expect(second.nextCursor).toBeNull()
    expect(new Set([...first.results, ...second.results].map((r: any) => r.message.id)).size).toBe(25)
    for (const query of ['q=', 'q=%20', `q=${'x'.repeat(101)}`, 'q=a&cursor=bad', 'q=a&other=1']) expect((await owner!.request(`/api/search?${query}`)).status).toBe(400)
    expect((await agent(app.url).request('/api/search?q=a')).status).toBe(401)
  })
})
