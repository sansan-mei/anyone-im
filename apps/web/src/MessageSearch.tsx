import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import type { Message, MessagePage, RoomSummary, SearchPage, SearchResult } from '@anyone-im/contracts'
import { errorText } from './api'
import { useApi } from './SessionContext'
import { Modal } from './Modal'
import './message-search.css'

const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
// Keep the first match inside the three-line preview of a long message.
function highlight(text: string, query: string): ReactNode {
  const at = text.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return text
  return <>{at > 30 && '…'}{text.slice(Math.max(0, at - 30), at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>
}

export function MessageSearch({ room, open, onOpenChange, onOpenRoom }: { room: RoomSummary; open: boolean; onOpenChange: (v: boolean) => void; onOpenRoom: (roomId: string) => void }) {
  const api = useApi()
  const [query, setQuery] = useState(''), [scope, setScope] = useState<'room' | 'all'>('room')
  const [results, setResults] = useState<SearchResult[]>([]), [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [done, setDone] = useState(false)
  const [context, setContext] = useState<{ hit: SearchResult; messages?: Message[]; error?: string } | null>(null)
  const request = useRef<AbortController | null>(null), target = useRef<HTMLLIElement>(null)
  const q = query.trim()
  const load = async (after?: string) => {
    request.current?.abort()
    const controller = request.current = new AbortController()
    setLoading(true); setError('')
    try {
      const params = new URLSearchParams({ q, ...(scope === 'room' ? { roomId: room.id } : {}), ...(after ? { cursor: after } : {}) })
      const page = await api<SearchPage>(`/search?${params}`, 'GET', undefined, controller.signal)
      if (controller.signal.aborted) return
      setResults(old => after ? [...old, ...page.results] : page.results); setCursor(page.nextCursor); setDone(true)
    } catch(e) { if (!controller.signal.aborted) setError(errorText(e)) }
    finally { if (!controller.signal.aborted) setLoading(false) }
  }
  useEffect(() => {
    // Keep the content as it is while the sheet animates out; reopening starts fresh.
    if (!open) { request.current?.abort(); return }
    setResults([]); setCursor(null); setDone(false); setError(''); setContext(null); setLoading(false)
    if (!q) return
    const timer = window.setTimeout(() => void load(), 300)
    return () => { window.clearTimeout(timer); request.current?.abort() }
  }, [open, q, scope, room.id])
  const show = async (hit: SearchResult) => {
    setContext({ hit })
    try {
      // A few newer neighbours and the older ones around the match.
      const page = await api<MessagePage>(`/rooms/${encodeURIComponent(hit.message.roomId)}/messages?beforeSeq=${hit.message.seq + 4}&limit=9`)
      setContext(old => old?.hit === hit ? { hit, messages: page.messages } : old)
    } catch(e) { setContext(old => old?.hit === hit ? { hit, error: errorText(e) } : old) }
  }
  useEffect(() => { target.current?.scrollIntoView({ block: 'center' }) }, [context?.messages])
  return <Modal open={open} onOpenChange={onOpenChange} title="搜索消息" description="查找尚未过期的房间里的文字消息。" sheet><div className="modal-body message-search">
    {context ? <>
      <div className="search-context-bar"><button type="button" className="text-button" onClick={() => setContext(null)}><ArrowLeft size={15}/>返回结果</button><button type="button" className="text-button" onClick={() => { onOpenRoom(context.hit.message.roomId); onOpenChange(false) }}>进入「{context.hit.roomName}」<ArrowUpRight size={15}/></button></div>
      {context.error ? <p role="alert" className="error">{context.error}</p> : !context.messages ? <p role="status" className="form-note">正在读取上下文…</p> : <ol className="search-list" aria-label="消息上下文">{context.messages.map(m => <li key={m.id} ref={m.id === context.hit.message.id ? target : undefined} className={`search-item ${m.id === context.hit.message.id ? 'current' : ''}`}><span><strong>{m.sender.displayName}</strong><time dateTime={m.createdAt}>{when(m.createdAt)}</time></span><p>{m.deletedAt ? '消息已删除' : m.text || (m.attachment ? '[图片]' : '')}</p></li>)}</ol>}
    </> : <>
      <input className="search-field" type="search" aria-label="搜索消息内容" placeholder="输入关键词" maxLength={100} autoFocus value={query} onChange={e => setQuery(e.target.value)}/>
      <div className="search-scope" aria-label="搜索范围">{(['room', 'all'] as const).map(value => <button type="button" key={value} aria-pressed={scope === value} onClick={() => setScope(value)}>{value === 'room' ? '当前房间' : '全部房间'}</button>)}</div>
      <ol className="search-list" aria-label="搜索结果">{results.map(hit => <li key={hit.message.id}><button type="button" className="search-item" onClick={() => void show(hit)}><span><strong>{hit.message.sender.displayName}{scope === 'all' && ` · ${hit.roomName}`}</strong><time dateTime={hit.message.createdAt}>{when(hit.message.createdAt)}</time></span><p>{highlight(hit.message.text, q)}</p></button></li>)}</ol>
      {loading && <p role="status" className="form-note">正在搜索…</p>}
      {done && !loading && !error && !results.length && <p role="status" className="form-note">没有匹配的消息</p>}
      {error && <p role="alert" className="error">{error}<button type="button" className="text-button" onClick={() => void load()}>重试</button></p>}
      {cursor && !loading && <button type="button" className="secondary full" onClick={() => void load(cursor)}>加载更多结果</button>}
    </>}
  </div></Modal>
}
