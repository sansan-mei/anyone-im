import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, MessageSquare, RotateCcw, ImagePlus, ImageIcon, X, Trash2, Copy, Check } from 'lucide-react'
import type { Message, RoomSummary, User } from '@anyone-im/contracts'
import type { useMessages } from './useMessages'
import { errorText } from './api'
import { useApi } from './SessionContext'
import { Modal, rememberFocus } from './Modal'
import { useAttachment } from './useAttachment'
import { AttachedImage } from './AttachedImage'
import { MAX_CACHED_ROOMS } from './history-cache'

// Clipboard API needs a secure context; LAN/HTTP deployments fall back to execCommand.
async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true } catch {}
  const area = document.createElement('textarea')
  area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0'
  document.body.appendChild(area); area.select()
  try { return document.execCommand('copy') } catch { return false } finally { area.remove() }
}
export type MessageState = ReturnType<typeof useMessages>
// A message and where it sits: `offset` from the viewport top, `at` within the scrolled content.
type Anchor = { id: string; offset: number; at: number }
type Position = { top: number; bottom: boolean; anchor: Anchor | null }
const positions = new Map<string, Position>()
function offsetIn(list: HTMLElement, item: Element) { return item.getBoundingClientRect().top - list.getBoundingClientRect().top }
function findMessage(list: HTMLElement, id: string) { return list.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`) }
// Prefer the first message starting inside the viewport: growth above its top can then be compensated.
function captureAnchor(list: HTMLElement): Anchor | null {
  const viewport = list.getBoundingClientRect()
  let straddling: HTMLElement | undefined
  for (const item of list.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const box = item.getBoundingClientRect()
    if (box.bottom <= viewport.top) continue
    if (box.top >= viewport.top && box.top < viewport.bottom) { straddling = item; break }
    straddling ??= item
    if (box.top >= viewport.bottom) break
  }
  if (!straddling) return null
  const offset = offsetIn(list, straddling)
  return { id: straddling.dataset.messageId!, offset, at: offset + list.scrollTop }
}
function rememberPosition(key: string, position: Position) {
  positions.delete(key); positions.set(key, position)
  while (positions.size > MAX_CACHED_ROOMS) positions.delete(positions.keys().next().value!)
}
export function Chat({ user, room, state, visible = true, lock, onRetry, onRead }: { user: User; room: RoomSummary; state: MessageState; visible?: boolean; lock?: 'checking' | 'uncertain'; onRetry: () => void; onRead: (seq: number) => void }) {
  const api = useApi()
  const [draft, setDraft] = useState(''), [atBottom, setAtBottom] = useState(true), [readError, setReadError] = useState('')
  const upload = useAttachment(room.id), fileInput = useRef<HTMLInputElement>(null)
  const [deleting, setDeleting] = useState<Message | null>(null), [deleteBusy, setDeleteBusy] = useState(false), [deleteError, setDeleteError] = useState('')
  const [copied, setCopied] = useState<string | null>(null), copiedTimer = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(copiedTimer.current), [])
  const copyMessage = async (m: Message) => { if (!m.text || !await copyText(m.text)) return; setCopied(m.id); window.clearTimeout(copiedTimer.current); copiedTimer.current = window.setTimeout(() => setCopied(null), 1500) }
  const list = useRef<HTMLDivElement>(null), textarea = useRef<HTMLTextAreaElement>(null), stick = useRef(true), initial = useRef(true)
  const anchor = useRef<Anchor | null>(null), newer = useRef(state.hasNewer)
  newer.current = state.hasNewer
  const key = `${user.id}:${room.id}`, lastRead = useRef(room.lastReadSeq), reading = useRef(0), onReadRef = useRef(onRead)
  onReadRef.current = onRead; lastRead.current = Math.max(lastRead.current, room.lastReadSeq)
  const [foreground, setForeground] = useState(document.visibilityState === 'visible')
  useEffect(() => { const change = () => setForeground(document.visibilityState === 'visible'); document.addEventListener('visibilitychange', change); return () => document.removeEventListener('visibilitychange', change) }, [])
  const measure = () => {
    const el = list.current; if (!el) return
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop < 48
    // The bottom of a history window is not the bottom of the conversation: never follow it.
    stick.current = bottom && !newer.current; setAtBottom(bottom)
    anchor.current = captureAnchor(el)
    rememberPosition(key, { top: el.scrollTop, bottom: stick.current, anchor: anchor.current })
  }
  // Content changed size: follow the bottom, or keep the message being read where it was.
  // Only the content's own shift is applied, so scrolling done meanwhile is kept.
  const settle = () => {
    const el = list.current; if (!el) return
    if (stick.current) { el.scrollTop = el.scrollHeight; measure(); return }
    const saved = anchor.current, item = saved && findMessage(el, saved.id)
    if (!saved || !item) return
    const shift = offsetIn(el, item) + el.scrollTop - saved.at
    if (Math.abs(shift) < 0.5) return
    el.scrollTop += shift; measure()
  }
  const settleRef = useRef(settle)
  settleRef.current = settle
  const jump = () => {
    const el = list.current; if (!el) return
    stick.current = true; setAtBottom(true); setReadError('')
    if (state.hasNewer) { initial.current = true; positions.delete(key); void state.loadLatest() }
    else { el.scrollTop = el.scrollHeight; measure() }
  }
  // Images and off-screen messages (content-visibility) change height without any React commit.
  const resize = useRef<ResizeObserver | null>(null)
  useEffect(() => () => { resize.current?.disconnect(); resize.current = null }, [])
  useLayoutEffect(() => {
    const el = list.current; if (!el || state.loading) return
    if (initial.current && state.messages.length) {
      initial.current = false; const position = positions.get(key)
      stick.current = position?.bottom ?? true
      if (position && !position.bottom) {
        el.scrollTop = position.top
        const item = position.anchor && findMessage(el, position.anchor.id)
        if (item) el.scrollTop += offsetIn(el, item) - position.anchor!.offset
      } else el.scrollTop = el.scrollHeight
      measure()
    } else settle()
    if (typeof ResizeObserver === 'undefined') return
    resize.current ??= new ResizeObserver(() => settleRef.current())
    resize.current.observe(el)
    for (const child of el.children) resize.current.observe(child)
  })
  const latestSeq = state.messages.at(-1)?.seq || 0
  useEffect(() => {
    if (!visible || !foreground || !atBottom || state.loading || !latestSeq || latestSeq <= lastRead.current || latestSeq <= reading.current) return
    reading.current = latestSeq
    void api(`/rooms/${encodeURIComponent(room.id)}/read`, 'PATCH', { seq: latestSeq }).then(() => { lastRead.current = Math.max(lastRead.current, latestSeq); onReadRef.current(latestSeq); setReadError('') }).catch(e => setReadError(errorText(e))).finally(() => { reading.current = 0 })
  }, [latestSeq, atBottom, foreground, visible, state.loading, room.id])
  const pageHistory = (direction: 'older' | 'newer') => {
    const el = list.current; if (!el) return
    stick.current = false; setAtBottom(false)
    anchor.current = captureAnchor(el)
    void (direction === 'older' ? state.loadOlder() : state.loadNewer())
  }
  const send = () => { if (lock || (!draft.trim() && !upload.attachment) || upload.uploading) return; state.send(draft, upload.attachment); setDraft(''); upload.clear(); if (textarea.current) textarea.current.style.height = ''; /* Do not steal the viewport from a history reader. */ }
  return <>
    <div className="timeline" ref={list} onScroll={measure} data-testid="message-list" role="log" aria-label="消息记录" aria-live="polite" aria-relevant="additions">
      {state.hasMore && <div className="history-control"><button className="text-button" disabled={state.olderLoading} onClick={() => pageHistory('older')}>{state.olderLoading ? '正在加载…' : '加载更早消息'}</button></div>}
      {state.loading && <p className="timeline-notice" role="status">正在加载消息…</p>}
      {state.error && <p role="alert" className="error">{state.error}<button className="text-button" onClick={() => state.loadInitial(room.id, true)}>重新加载消息</button></p>}
      {!lock && !state.loading && !state.error && !state.messages.length && !state.outbox.length && <div className="conversation-empty"><MessageSquare size={28}/><h3>从第一句开始</h3><p>这里还很安静。发一条消息，开启对话吧。</p><span className="room-tag">{room.name}</span></div>}
      {state.messages.map((m,i) => <Fragment key={m.id}>
        {(!i || new Date(state.messages[i-1].createdAt).toDateString() !== new Date(m.createdAt).toDateString()) && <div className="date-divider"><span>{new Date(m.createdAt).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', year: 'numeric' })}</span></div>}
        {/* Layout/paint containment, not DOM virtualization; the history window bounds nodes. */}
        <article data-message-id={m.id} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 120px' }} className={`message ${m.sender.id === user.id ? 'own' : ''}`}>
          <span className="avatar" aria-hidden="true">{m.sender.displayName.slice(0,1)}</span><div className="message-content"><div className="message-meta"><strong>{m.sender.displayName}</strong><time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time></div><div className="bubble">{m.deletedAt || state.deleted.has(m.id) ? <span className="tombstone">消息已删除</span> : <>{m.attachment && <AttachedImage attachment={m.attachment} />}{m.text && <div className="message-text">{m.text}</div>}</>}</div>{!m.deletedAt && !state.deleted.has(m.id) && (m.text || m.sender.id === user.id || room.role === 'owner') && <div className="message-actions">{m.text && <button type="button" aria-label={copied === m.id ? '已复制' : '复制消息'} onClick={() => copyMessage(m)}>{copied === m.id ? <Check size={13}/> : <Copy size={13}/>}<span>{copied === m.id ? '已复制' : '复制'}</span></button>}{(m.sender.id === user.id || room.role === 'owner') && <button type="button" className="danger-action" aria-label="删除消息" onClick={e => { rememberFocus(e); setDeleteError(''); setDeleting(m) }}><Trash2 size={13}/><span>删除</span></button>}</div>}</div>
        </article>
      </Fragment>)}
      {state.outbox.map(o => <article key={o.input.clientMessageId} className="message own pending"><div className="message-content"><div className="message-meta"><span>待发送</span></div><div className="bubble">{o.attachment && <AttachedImage attachment={o.attachment} />}{o.input.text && <div className="message-text">{o.input.text}</div>}</div><div className={`send-status ${o.state === 'failed' ? 'failed' : ''}`}>{o.state === 'sending' ? <span role="status">发送中…</span> : <><span>{o.error || '发送失败'}</span><button aria-label="重试发送" onClick={() => state.retry(o)}><RotateCcw size={13}/>重试</button></>}</div></div></article>)}
    </div>
    {state.hasNewer && <div className="history-control" aria-label="历史窗口导航"><button className="text-button" disabled={state.olderLoading} onClick={() => pageHistory('newer')}>{state.olderLoading ? '正在加载…' : '加载更新消息'}</button><button className="text-button" aria-label="回到最新消息" onClick={jump}>回到最新</button></div>}
    {!state.hasNewer && !atBottom && <button className="jump-latest" aria-label="回到最新消息" onClick={jump}><ArrowDown size={15}/>回到最新</button>}
    {readError && <p className="read-error">已读位置尚未同步：{readError}</p>}
    {upload.file && <div className="attachment-preview">{upload.attachment ? <AttachedImage attachment={upload.attachment}/> : <ImageIcon size={24}/>}<div><strong>{upload.file.name}</strong><span role="status">{upload.uploading ? '正在上传图片…' : upload.attachment ? '图片已就绪' : '图片上传失败'}</span></div>{!upload.uploading && !upload.attachment && <button className="text-button" onClick={() => upload.file && upload.upload(upload.file)}>重试上传</button>}<button className="icon" aria-label="移除待发送图片" onClick={upload.clear}><X size={17}/></button></div>}
    {upload.error && <p role="alert" className="upload-error">{upload.error}</p>}
    <div id="composer-hint" className="composer-note" data-testid={lock ? 'session-lock' : undefined} role={lock ? 'status' : undefined}>{lock === 'checking' ? '正在确认会话身份…' : lock ? <>暂时无法确认会话身份，发送已锁定，草稿保留。<button type="button" className="text-button" onClick={onRetry}>重新验证会话</button></> : 'Enter 发送 · Shift + Enter 换行'}</div>
    <form className="composer" aria-busy={lock === 'checking'} onSubmit={e => { e.preventDefault(); send() }}>
      <input className="sr-only" type="file" aria-label="选择图片" accept="image/png,image/jpeg,image/webp" ref={fileInput} onChange={e => { const file = e.target.files?.[0]; if (file) void upload.upload(file); e.target.value = '' }}/>
      <button type="button" className="icon attach-button" aria-label="添加图片" title="PNG、JPEG、WebP，最大 10 MiB" disabled={!!lock || upload.uploading} onClick={() => fileInput.current?.click()}><ImagePlus size={20}/></button>
      <textarea ref={textarea} data-testid="message-input" aria-label="输入消息" aria-describedby="composer-hint" rows={1} maxLength={4000} readOnly={!!lock} value={draft} onPaste={e => { const file = [...e.clipboardData.files].find(f => f.type.startsWith('image/')); if (file) { e.preventDefault(); if (!lock) void upload.upload(file) } }} onChange={e => { setDraft(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 150)}px` }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); send() } }} placeholder={`发送消息到 ${room.name}`}/>
      <button data-testid="send-message" className="send" aria-label="发送消息" disabled={!!lock || upload.uploading || (!draft.trim() && !upload.attachment)}><ArrowUp size={21}/></button>
    </form>

    <Modal open={visible && !!deleting} onOpenChange={v => { if (!v && !deleteBusy) setDeleting(null) }} title="删除这条消息？" description="删除后所有成员都将看到消息已删除的提示，此操作无法撤销。"><div className="modal-body stack">{deleteError && <p role="alert" className="error">{deleteError}</p>}<button className="danger" disabled={deleteBusy} onClick={async () => { if (!deleting) return; setDeleteBusy(true); try { await api(`/messages/${encodeURIComponent(deleting.id)}`, 'DELETE'); state.tombstone(deleting.id); setDeleting(null) } catch(e) { setDeleteError(errorText(e)) } finally { setDeleteBusy(false) } }}>确认删除</button><button className="secondary" disabled={deleteBusy} onClick={() => setDeleting(null)}>取消</button></div></Modal>
  </>
}
