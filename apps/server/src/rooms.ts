import type { SearchPage, Message as MessageDTO, RoomSummary, Attachment as AttachmentDTO, SendMessageInput, MessagePage } from '@anyone-im/contracts'
import { DEFAULT_MESSAGE_PAGE_SIZE, MAX_MESSAGE_PAGE_SIZE, SEARCH_PAGE_SIZE, SHORT_ROOM_TTL_MS, LONG_ROOM_IDLE_MS, type RoomLifetime } from '@anyone-im/contracts'
import { randomInt } from 'node:crypto'
import { PrismaClient, Prisma } from '../generated/client'
import { fail, hashToken, randomToken, userDto } from './security'
import { attachmentExpired, ATTACHMENT_TTL_MS } from './attachment-retention'
import { ChangeJournal } from './change-journal'

type Database = Prisma.TransactionClient
export const LOBBY_ROOM_ID = 'lobby'
const lifecycleSelect = { id: true, lifetime: true, expiresAt: true, activeAt: true } as const
export const randomRoomCode = () => randomInt(0, 1000000).toString().padStart(6, '0')
/** The instant a room closes: fixed for short rooms, sliding with activity for long rooms. */
export function roomClosesAt(room: { id: string; lifetime: string; expiresAt: Date | null; activeAt: Date }): Date | null {
  if (room.id === LOBBY_ROOM_ID) return null
  if (room.lifetime === 'short') return room.expiresAt ?? new Date(room.activeAt.getTime() + SHORT_ROOM_TTL_MS)
  return new Date(room.activeAt.getTime() + LONG_ROOM_IDLE_MS)
}
// Never load image bytes for history, summaries, backfill or send acknowledgements.
export const attachmentMetadataSelect = { id: true, roomId: true, filename: true, mimeType: true, size: true, createdAt: true, expiredAt: true } as const
export const messageInclude = { sender: true, attachment: { select: attachmentMetadataSelect } } as const
type StoredMessage = Prisma.MessageGetPayload<{ include: typeof messageInclude }>
export function attachmentDto(a: { id: string; roomId: string; filename: string; mimeType: string; size: number; createdAt: Date; expiredAt: Date | null }, now = Date.now()): AttachmentDTO {
  return { id: a.id, roomId: a.roomId, filename: a.filename, mimeType: a.mimeType, size: a.size, url: `/api/attachments/${a.id}`, expiresAt: new Date(a.createdAt.getTime() + ATTACHMENT_TTL_MS).toISOString(), expired: attachmentExpired(a, new Date(now)) }
}
export function messageDto(m: StoredMessage, now = Date.now()): MessageDTO {
  return { id: m.id, roomId: m.roomId, seq: m.seq, clientMessageId: m.clientMessageId, text: m.deletedAt ? '' : m.text, attachment: !m.deletedAt && m.attachment ? attachmentDto(m.attachment, now) : null, sender: userDto(m.sender), createdAt: m.createdAt.toISOString(), deletedAt: m.deletedAt?.toISOString() ?? null }
}
export class Rooms {
  readonly changes = new ChangeJournal()
  online = (_roomId: string, _userId?: string): number => 0
  readonly db: PrismaClient
  readonly now: () => number
  /** Room lifecycle clock, separate from the attachment clock so each can be tested alone. */
  readonly roomNow: () => number
  readonly codes: () => string
  // Plain assignments (no parameter properties) keep this file strip-only compatible.
  constructor(db: PrismaClient, now = () => Date.now(), roomNow = () => Date.now(), codes = randomRoomCode) {
    this.db = db; this.now = now; this.roomNow = roomNow; this.codes = codes
  }
  async member(roomId: string, userId: string, tx: Database = this.db, owner = false) {
    const m = await tx.membership.findUnique({ where: { roomId_userId: { roomId, userId } }, include: { room: { select: lifecycleSelect } } })
    if (!m?.active || m.banned || (owner && m.role !== 'owner')) return fail(403, 'FORBIDDEN', '无权访问此聊天室')
    // A closed room is unusable immediately, before the sweep erases it.
    if (this.closed(m.room)) return fail(404, 'ROOM_CLOSED', '房间已关闭')
    return m
  }
  closed(room: { id: string; lifetime: string; expiresAt: Date | null; activeAt: Date }) {
    const at = roomClosesAt(room)
    return at !== null && at.getTime() <= this.roomNow()
  }
  /** Assign codes to legacy rooms, then erase closed rooms with all their history. */
  async closeExpired(batch = 100) {
    const legacy = await this.db.room.findMany({ where: { code: null }, select: { id: true }, take: batch })
    for (const { id } of legacy) await this.withUniqueCode(code => this.db.room.updateMany({ where: { id, code: null }, data: { code } }))
    const now = this.roomNow()
    const candidates = await this.db.room.findMany({
      where: { id: { not: LOBBY_ROOM_ID }, OR: [{ lifetime: 'short', expiresAt: { lte: new Date(now) } }, { lifetime: { not: 'short' }, activeAt: { lte: new Date(now - LONG_ROOM_IDLE_MS) } }] },
      select: { ...lifecycleSelect, memberships: { select: { userId: true } } }, take: batch
    })
    const closed: Array<{ roomId: string; userIds: string[] }> = []
    for (const room of candidates) {
      if (!this.closed(room)) continue
      if (await this.destroy(room.id)) closed.push({ roomId: room.id, userIds: room.memberships.map(m => m.userId) })
    }
    return closed
  }
  /** Delete a room row; cascades erase memberships, messages, invites and image bytes. */
  async destroy(roomId: string) {
    if (roomId === LOBBY_ROOM_ID) return false
    return this.db.$transaction(async tx => {
      await tx.message.deleteMany({ where: { roomId } })
      await tx.attachment.deleteMany({ where: { roomId } })
      return (await tx.room.deleteMany({ where: { id: roomId } })).count > 0
    })
  }
  async summary(roomId: string, userId: string): Promise<RoomSummary> {
    const room = await this.db.room.findUnique({ where: { id: roomId }, include: { memberships: { where: { active: true, banned: false } }, messages: { orderBy: { seq: 'desc' }, take: 1, include: messageInclude } } })
    if (!room) return fail(404, 'NOT_FOUND', '聊天室不存在')
    const m = room.memberships.find(m => m.userId === userId)
    if (!m && room.visibility !== 'public') return fail(403, 'FORBIDDEN', '无权访问此聊天室')
    return { id: room.id, name: room.name, description: room.description, visibility: room.visibility as 'private' | 'public', code: room.code, lifetime: room.lifetime as RoomLifetime, expiresAt: roomClosesAt(room)?.toISOString() ?? null, role: m?.role === 'owner' ? 'owner' : 'member', memberCount: room.memberships.length, onlineCount: this.online(roomId), lastSeq: room.lastSeq, lastReadSeq: m?.lastReadSeq ?? 0, lastMessage: m && room.messages[0] ? messageDto(room.messages[0], this.now()) : null, updatedAt: room.updatedAt.toISOString() }
  }
  async create(userId: string, input: { name: string; description: string; visibility: string; lifetime: RoomLifetime; passwordHash?: string }) {
    const now = this.roomNow()
    const data = { ...input, activeAt: new Date(now), expiresAt: input.lifetime === 'short' ? new Date(now + SHORT_ROOM_TTL_MS) : null, memberships: { create: { userId, role: 'owner' } } }
    const room = await this.withUniqueCode(code => this.db.room.create({ data: { ...data, code } }))
    return this.summary(room.id, userId)
  }
  /** Retry random codes on unique-index collisions; a full code space fails closed. */
  async withUniqueCode<T>(write: (code: string) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 20; attempt++) {
      try { return await write(this.codes()) } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error
      }
    }
    return fail(503, 'ROOM_CODES_EXHAUSTED', '暂时无法分配房间码，请稍后重试')
  }
  async join(roomId: string, userId: string, inviteCode?: string, verifiedPasswordHash?: string) {
    await this.db.$transaction(async tx => {
      const room = await tx.room.findUnique({ where: { id: roomId } })
      // Recheck the exact hash verified outside the write gate. A concurrent
      // password rotation must not authorize entry with the previous password.
      if (!room || this.closed(room) || (!inviteCode && room.visibility !== 'public' && (!verifiedPasswordHash || room.passwordHash !== verifiedPasswordHash))) return fail(404, 'NOT_FOUND', '聊天室不存在')
      // A write lock serializes joins and room ACL mutations on MySQL.
      await tx.room.update({ where: { id: roomId }, data: { updatedAt: room.updatedAt } })
      if (inviteCode && (await this.invite(inviteCode, tx)).roomId !== roomId) return fail(404, 'NOT_FOUND', '聊天室不存在')
      const previous = await tx.membership.findUnique({ where: { roomId_userId: { roomId, userId } } })
      if (previous?.banned) return fail(403, 'BANNED', '已被移出此聊天室')
      await tx.membership.upsert({ where: { roomId_userId: { roomId, userId } }, create: { roomId, userId }, update: { active: true } })
    })
    return this.summary(roomId, userId)
  }
  async remove(roomId: string, actorId: string, targetId: string, kick: boolean) {
    await this.db.$transaction(async tx => {
      const room = await tx.room.findUnique({ where: { id: roomId } })
      if (!room) return fail(403, 'FORBIDDEN', '无权访问此聊天室')
      await tx.room.update({ where: { id: roomId }, data: { updatedAt: new Date() } })
      await this.member(roomId, actorId, tx, kick)
      const target = await this.member(roomId, targetId, tx)
      if (target.role === 'owner') return fail(400, 'OWNER_CANNOT_LEAVE', '不能移除聊天室所有者')
      await tx.membership.update({ where: { roomId_userId: { roomId, userId: targetId } }, data: { active: false, banned: kick } })
    })
  }
  async page(roomId: string, userId: string, query: { beforeSeq?: string | number; afterSeq?: string | number; limit?: string | number } = {}): Promise<MessagePage> {
    await this.member(roomId, userId)
    const number = (v: string | number | undefined, fallback?: number) => {
      if (v === undefined) return fallback
      if (typeof v === 'string' && !/^\d+$/.test(v)) return fail(400, 'INVALID_INPUT', '分页参数无效')
      const n = Number(v)
      if (!Number.isSafeInteger(n) || n < 0) return fail(400, 'INVALID_INPUT', '分页参数无效')
      return n
    }
    const before = number(query.beforeSeq), after = number(query.afterSeq), limit = number(query.limit, DEFAULT_MESSAGE_PAGE_SIZE)!
    if ((before !== undefined && after !== undefined) || limit < 1 || limit > MAX_MESSAGE_PAGE_SIZE) return fail(400, 'INVALID_INPUT', '分页参数无效')
    const forward = after !== undefined
    const results = await this.db.message.findMany({ where: { roomId, ...(before !== undefined ? { seq: { lt: before } } : after !== undefined ? { seq: { gt: after } } : {}) }, orderBy: { seq: forward ? 'asc' : 'desc' }, take: limit + 1, include: messageInclude })
    const messages = results.slice(0, limit)
    if (!forward) messages.reverse()
    // Caller holds the application gate: rows and cursor describe one authoritative point.
    return { messages: messages.map(message => messageDto(message, this.now())), hasMore: results.length > limit, changeCursor: this.changes.cursor() }
  }
  /** Text search over the rooms the user still belongs to; closed rooms are excluded even before the sweep. */
  async search(userId: string, { q, roomId, cursor }: { q: string; roomId?: string; cursor?: string }): Promise<SearchPage> {
    if (roomId) await this.member(roomId, userId)
    const memberships = await this.db.membership.findMany({ where: { userId, active: true, banned: false, ...(roomId ? { roomId } : {}) }, select: { room: { select: { ...lifecycleSelect, name: true } } } })
    const names = new Map(memberships.filter(m => !this.closed(m.room)).map(m => [m.room.id, m.room.name]))
    const [time, id] = cursor?.split('_') ?? []
    const before = time ? new Date(Number(time)) : undefined
    if (before && Number.isNaN(before.getTime())) return fail(400, 'INVALID_INPUT', '分页参数无效')
    if (!names.size) return { results: [], nextCursor: null }
    // Raw LIKE: Prisma `contains` leaves % and _ as wildcards. An explicit ESCAPE behaves the same on MySQL and SQLite.
    const pattern = `%${q.replace(/[!%_]/g, '!$&')}%`
    const older = before ? Prisma.sql`AND (createdAt < ${before} OR (createdAt = ${before} AND id < ${id}))` : Prisma.empty
    const ids = await this.db.$queryRaw<Array<{ id: string }>>`SELECT id FROM Message WHERE roomId IN (${Prisma.join([...names.keys()])}) AND deletedAt IS NULL AND text LIKE ${pattern} ESCAPE '!' ${older} ORDER BY createdAt DESC, id DESC LIMIT ${SEARCH_PAGE_SIZE + 1}`
    const found = await this.db.message.findMany({ where: { id: { in: ids.map(row => row.id) } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: messageInclude })
    const page = found.slice(0, SEARCH_PAGE_SIZE), last = page.at(-1)
    return { results: page.map(m => ({ message: messageDto(m, this.now()), roomName: names.get(m.roomId)! })), nextCursor: found.length > SEARCH_PAGE_SIZE && last ? `${last.createdAt.getTime()}_${last.id}` : null }
  }
  async send(roomId: string, userId: string, sessionId: string, input: SendMessageInput) {
    return this.db.$transaction(async tx => {
      const room = await tx.room.findUnique({ where: { id: roomId } })
      if (!room) return fail(403, 'FORBIDDEN', '无权访问此聊天室')
      await tx.room.update({ where: { id: roomId }, data: { updatedAt: room.updatedAt } })
      const session = await tx.session.findUnique({ where: { id: sessionId } })
      if (!session || session.userId !== userId || session.expiresAt <= new Date()) return fail(401, 'UNAUTHENTICATED', '请先登录')
      await this.member(roomId, userId, tx)
      const previous = await tx.message.findUnique({ where: { roomId_userId_clientMessageId: { roomId, userId, clientMessageId: input.clientMessageId } }, include: messageInclude })
      if (previous) {
        if (previous.text !== input.text || previous.attachmentId !== (input.attachmentId ?? null)) return fail(409, 'IDEMPOTENCY_CONFLICT', '消息ID已用于不同内容')
        return { message: messageDto(previous, this.now()), created: false }
      }
      if (input.attachmentId) {
        const attachment = await tx.attachment.findUnique({ where: { id: input.attachmentId }, select: { roomId: true, userId: true, createdAt: true, expiredAt: true, message: { select: { id: true } } } })
        if (!attachment || attachment.roomId !== roomId || attachment.userId !== userId || attachment.message) return fail(403, 'INVALID_ATTACHMENT', '附件不可用')
        if (attachmentExpired(attachment, new Date(this.now()))) return fail(410, 'ATTACHMENT_EXPIRED', '图片已过期')
      }
      const updated = await tx.room.update({ where: { id: roomId }, data: { lastSeq: { increment: 1 }, updatedAt: new Date(), activeAt: new Date(this.roomNow()) } })
      const message = await tx.message.create({ data: { roomId, userId, seq: updated.lastSeq, clientMessageId: input.clientMessageId, text: input.text, attachmentId: input.attachmentId }, include: messageInclude })
      return { message: messageDto(message, this.now()), created: true }
    })
  }
  async read(roomId: string, userId: string, seq: number) {
    await this.db.$transaction(async tx => {
      const m = await this.member(roomId, userId, tx)
      const room = await tx.room.findUniqueOrThrow({ where: { id: roomId } })
      if (seq > room.lastSeq) return fail(400, 'INVALID_INPUT', '读取位置超出消息范围')
      if (seq > m.lastReadSeq) await tx.membership.updateMany({ where: { roomId, userId, lastReadSeq: { lt: seq } }, data: { lastReadSeq: seq } })
    })
  }
  async deleteMessage(messageId: string, userId: string) {
    const deletion = await this.db.$transaction(async tx => {
      const message = await tx.message.findUnique({ where: { id: messageId } })
      if (!message) return fail(404, 'NOT_FOUND', '消息不存在')
      const m = await this.member(message.roomId, userId, tx)
      if (m.role !== 'owner' && message.userId !== userId) return fail(403, 'FORBIDDEN', '无权删除消息')
      if (!message.deletedAt) await tx.message.update({ where: { id: messageId }, data: { deletedAt: new Date() } })
      return { roomId: message.roomId, messageId: message.id, seq: message.seq }
    })
    // A rollback must never publish a tombstone. Still inside the caller's gate.
    this.changes.record(deletion)
    return deletion
  }
  async createInvite(roomId: string, userId: string) {
    await this.member(roomId, userId, this.db, true)
    const code = randomToken(), expiresAt = new Date(Date.now() + 86400000)
    await this.db.invite.create({ data: { id: hashToken(code), roomId, expiresAt } })
    return { code, urlPath: `/invite/${code}`, expiresAt: expiresAt.toISOString() }
  }
  async invite(code: string, tx: Database = this.db) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return fail(404, 'NOT_FOUND', '邀请不存在或已失效')
    const invite = await tx.invite.findUnique({ where: { id: hashToken(code) }, include: { room: true } })
    if (!invite || invite.revoked || invite.expiresAt <= new Date()) return fail(404, 'NOT_FOUND', '邀请不存在或已失效')
    return invite
  }
}
