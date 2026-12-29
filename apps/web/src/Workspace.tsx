import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { User, RoomSummary } from '@anyone-im/contracts'
import { LayoutGroup, motion } from 'motion/react'
import { X, ArrowUpRight, Hash, LockKeyhole, MessageSquare, Plus, Search, Settings2, Ellipsis, ArrowLeft, Compass } from 'lucide-react'
import { errorText } from './api'
import { useApi } from './SessionContext'
import { Brand } from './App'
import { useMessages } from './useMessages'
import { Chat } from './Chat'
import { Profile } from './Profile'
import { rememberFocus } from './Modal'
import { CreateRoom } from './CreateRoom'
import { RoomDetails } from './RoomDetails'
import { MessageSearch } from './MessageSearch'
import { Discover, InviteJoin } from './JoinRooms'
import { useRealtime } from './useRealtime'
import { useMessageNotifications } from './useMessageNotifications'
import { createRoomRequest } from './roomRequests'
import type { usePwaInstall } from './PwaSettings'
export function Workspace({ install, user, setUser, lock, onRetry }: { install: ReturnType<typeof usePwaInstall>; user: User; setUser: (u: User | null) => void; lock?: 'checking' | 'uncertain'; onRetry: () => void }) {
  const api = useApi(), paused = !!lock
  // A hold/resume boundary starts a new pending-work generation. Never join a
  // pre-hold response that the session API must reject, even after resuming.
  const requestRooms = useMemo(() => createRoomRequest(() => api<{ rooms: RoomSummary[] }>('/rooms')), [api, paused])
  const [rooms, setRooms] = useState<RoomSummary[]>([]), [active, setActive] = useState(''), [error, setError] = useState('')
  const [roomsLoading, setRoomsLoading] = useState(true)
  const [profileOpen, setProfileOpen] = useState(false), [createOpen, setCreateOpen] = useState(false), [detailsOpen, setDetailsOpen] = useState(false)
  const [discoverOpen, setDiscoverOpen] = useState(false), [search, setSearch] = useState('')
  const [joinRoomId, setJoinRoomId] = useState('')
  const [messageSearchOpen, setMessageSearchOpen] = useState(false)
  // Reopening both levels of animated Radix portals after a lock can leave
  // competing focus/aria-hidden stacks. Close transient dialogs, not the chat.
  useEffect(() => { if (paused) { setProfileOpen(false); setCreateOpen(false); setDetailsOpen(false); setDiscoverOpen(false); setMessageSearchOpen(false) } }, [paused])
  const [inviteCode, setInviteCode] = useState(() => location.pathname.match(/^\/invite\/([^/]+)\/?$/)?.[1] || '')
  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const searchInput = useRef<HTMLInputElement>(null)
  const removedIds = useRef(new Set<string>())
  const initialized = useRef(false)
  const consumeRoomLink = () => { const url = new URL(location.href); url.searchParams.delete('room'); history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`); setJoinRoomId('') }
  const onJoined = (r: RoomSummary) => { removedIds.current.delete(r.id); state.allow(r.id); setRooms(old => [...old.filter(x => x.id !== r.id), r]); setActive(r.id); if (new URLSearchParams(location.search).get('room') === r.id) consumeRoomLink() }
  const closeInvite = useCallback(() => { setInviteCode(''); history.replaceState(null, '', '/') }, [])
  const state = useMessages(user, active)
  const notifications = useMessageNotifications(rooms)
  const { baseline } = notifications
  const refresh = useCallback(async (historyBaseline = false, isCurrent: () => boolean = () => true) => { try { const r = await requestRooms(); if (!isCurrent() || !api.isCurrent()) return false; const joined = r.rooms.filter(x => !removedIds.current.has(x.id)); if (historyBaseline) baseline(joined); setRooms(old => joined.map(x => { const cached = old.find(y => y.id === x.id); return cached ? { ...x, lastReadSeq: Math.max(cached.lastReadSeq, x.lastReadSeq), lastSeq: Math.max(cached.lastSeq, x.lastSeq), lastMessage: cached.lastSeq > x.lastSeq ? cached.lastMessage : x.lastMessage } : x })); setError(''); return true } catch(e) { if (isCurrent() && api.isCurrent()) setError(errorText(e)); return false } }, [api, baseline, requestRooms])
  const realtime = useRealtime({ active, state, refresh, paused,
    onMessage: m => { notifications.notify(m); setRooms(old => old.map(r => r.id === m.roomId && m.seq >= r.lastSeq ? { ...r, lastSeq: m.seq, lastMessage: m, updatedAt: m.createdAt } : r)) },
    onDeleted: e => setRooms(old => old.map(r => r.id === e.roomId && r.lastMessage?.id === e.messageId ? { ...r, lastMessage: null } : r)),
    onPresence: e => setRooms(old => old.map(r => r.id === e.roomId ? { ...r, onlineCount: e.count } : r)),
    onRemoved: e => { removedIds.current.add(e.roomId); setRooms(old => old.filter(r => r.id !== e.roomId)); setActive(id => id === e.roomId ? '' : id); setDetailsOpen(false); setError(e.reason === 'kicked' ? '你已被移出房间' : e.reason === 'closed' ? '房间已关闭，消息已清空' : '你已离开房间') }
  })
  useEffect(() => {
    let current = true
    // Retry interrupted startup using this resume generation's shared room flight.
    // Successful initialization is one-shot: never reset an existing room/draft.
    if (paused || initialized.current) return
    setRoomsLoading(true)
    requestRooms().then(r => {
      if (!current || !api.isCurrent()) return
      initialized.current = true
      setRooms(r.rooms)
      const requested = new URLSearchParams(location.search).get('room')
      const isMember = r.rooms.some(room => room.id === requested)
      setActive(isMember ? requested! : matchMedia('(max-width:700px)').matches ? '' : r.rooms[0]?.id ?? '')
      if (requested && isMember) consumeRoomLink()
      else if (requested) { setJoinRoomId(requested); setDiscoverOpen(true) }
    }).catch(e => { if (current && api.isCurrent()) setError(errorText(e)) }).finally(() => { if (current) setRoomsLoading(false) })
    return () => { current = false }
  }, [api, paused, requestRooms])
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const clicked = (event: MessageEvent) => {
      const data = event.data
      if (event.source !== navigator.serviceWorker.controller || event.origin !== location.origin || !api.isCurrent() || data?.type !== 'notification-room' || data.ownerId !== user.id || !rooms.some(room => room.id === data.roomId)) return
      setActive(data.roomId); setDetailsOpen(false); setProfileOpen(false); setCreateOpen(false); setDiscoverOpen(false); setMessageSearchOpen(false)
      if (inviteCode) closeInvite()
    }
    navigator.serviceWorker.addEventListener('message', clicked)
    return () => navigator.serviceWorker.removeEventListener('message', clicked)
  }, [api, user.id, rooms, inviteCode, closeInvite])
  useEffect(() => {
    const resize = () => { document.documentElement.style.setProperty('--app-height', `${window.visualViewport?.height ?? innerHeight}px`); document.documentElement.style.setProperty('--viewport-top', `${window.visualViewport?.offsetTop ?? 0}px`) }
    resize(); window.visualViewport?.addEventListener('resize', resize); window.visualViewport?.addEventListener('scroll', resize); window.addEventListener('resize', resize)
    return () => { window.visualViewport?.removeEventListener('resize', resize); window.visualViewport?.removeEventListener('scroll', resize); window.removeEventListener('resize', resize) }
  }, [])
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !profileOpen && !createOpen && !detailsOpen && !discoverOpen && !messageSearchOpen && !inviteCode) {
        event.preventDefault(); setActive(current => matchMedia('(max-width:700px)').matches ? '' : current); requestAnimationFrame(() => searchInput.current?.focus())
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [profileOpen, createOpen, detailsOpen, discoverOpen, messageSearchOpen, inviteCode])
  const unreadCount = rooms.filter(r => r.lastSeq > r.lastReadSeq).length
  const filteredRooms = rooms.filter(r => r.name.toLowerCase().includes(search.trim().toLowerCase()) && (filter === 'all' || r.lastSeq > r.lastReadSeq))
  const room = rooms.find(r => r.id === active)
  return <main data-testid="app-shell" className={`workspace ${active ? 'chat-open' : ''}`}>
    <aside className="sidebar">
      <header className="sidebar-brand"><Brand/><button className="icon" aria-label="新建房间" onClick={e => { rememberFocus(e); setCreateOpen(true) }}><Plus size={21}/></button></header>
      <div className="sidebar-intro"><h1>会话</h1><span className="room-count">{rooms.length} 个房间</span></div>
      <div className="search"><Search size={17}/><input ref={searchInput} onKeyDown={e => { if (e.key === 'Escape') { setSearch(''); searchInput.current?.blur() } }} aria-label="搜索房间" placeholder="搜索房间" value={search} onChange={e => setSearch(e.target.value)}/>{search ? <button className="search-clear" aria-label="清除搜索" onClick={() => { setSearch(''); searchInput.current?.focus() }}><X size={14}/></button> : <kbd aria-hidden="true">⌘ K</kbd>}</div>
      <button className="discover-button" onClick={e => { rememberFocus(e); setDiscoverOpen(true) }}><Compass size={17}/>加入房间<ArrowLeft className="discover-arrow" size={14}/></button>
      <LayoutGroup id="room-filter"><div className="room-filters" aria-label="筛选会话">{(['all', 'unread'] as const).map(value => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{filter === value && <motion.span className="tab-indicator" layoutId="room-filter" transition={{ type: 'spring', stiffness: 420, damping: 34 }}/>}<span>{value === 'all' ? '全部会话' : '未读'}{value === 'unread' && unreadCount > 0 && <b>{unreadCount}</b>}</span></button>)}</div></LayoutGroup>
      {error && <div role="alert" className="sidebar-error">{error}<button className="text-button" onClick={() => { setRoomsLoading(true); void refresh().finally(() => setRoomsLoading(false)) }}>重新加载房间</button></div>}
      {roomsLoading && !rooms.length && <p role="status" className="timeline-notice">正在读取房间…</p>}
      <nav data-testid="room-list" className="room-list" aria-label="房间列表">{filteredRooms.map(r => <button data-testid={`room-${r.id}`} key={r.id} aria-current={r.id === active ? 'true' : undefined} className={`room-row ${r.id === active ? 'selected' : ''}`} onClick={() => { setActive(r.id); setDetailsOpen(false) }}>
        <span className="room-icon">{r.visibility === 'private' ? <LockKeyhole size={20}/> : <Hash size={22}/>}</span><span className="room-copy"><strong>{r.name}</strong><span>{r.lastMessage?.deletedAt ? '消息已删除' : r.lastMessage?.text ? `${r.lastMessage.sender.id === user.id ? '你' : r.lastMessage.sender.displayName}：${r.lastMessage.text}` : (r.lastMessage?.attachment ? '[图片]' : r.description || '还没有消息')}</span></span>{r.lastSeq > r.lastReadSeq && <span className="unread" aria-label={`${r.lastSeq - r.lastReadSeq} 条未读`}>{r.lastSeq - r.lastReadSeq > 99 ? '99+' : r.lastSeq - r.lastReadSeq}</span>}
      </button>)}{!roomsLoading && !error && !filteredRooms.length && <div className="compact-empty"><MessageSquare size={24}/><h3>{search ? '没有匹配的会话' : filter === 'unread' ? '未读消息都看完了' : '还没有加入房间'}</h3><p>{search ? '试试其他关键词。' : filter === 'unread' ? '新的消息到来时，会出现在这里。' : '发现公开房间，或创建你的第一个空间。'}</p></div>}</nav>
      <div className={`connection ${lock ? 'connecting' : realtime.connection}`} role="status"><i/>{lock === 'checking' ? '正在确认身份…' : lock ? '身份未确认 · 发送已锁定' : realtime.connection === 'connected' ? '实时连接已建立' : realtime.connection === 'connecting' ? '正在连接…' : '连接中断 · 消息将保留'}{lock === 'uncertain' && !room && <button aria-label="重新验证会话" onClick={onRetry}>重试</button>}{!lock && realtime.connection === 'offline' && <button onClick={realtime.reconnect}>重连</button>}</div>
      <div className="sidebar-footer"><span className="avatar">{user.displayName.slice(0,1)}</span><span><strong>{user.displayName}</strong><small>{user.isGuest ? '访客' : `@${user.username}`}</small></span><button className="icon" aria-label="个人设置" onClick={e => { rememberFocus(e); setProfileOpen(true) }}><Settings2 size={19}/></button></div>
    </aside>
    <section data-testid="chat-panel" className="conversation" aria-label="会话">{room ? <>
      <header className="chat-header"><button data-testid="mobile-back" className="icon mobile-back" aria-label="返回会话列表" onClick={() => { setActive(''); setDetailsOpen(false) }}><ArrowLeft size={21}/></button><span className="room-icon small">{room.visibility === 'private' ? <LockKeyhole size={19}/> : <Hash size={21}/>}</span><div className="chat-heading"><h2>{room.name}</h2><p><span className={`presence-dot ${realtime.connection}`}/><span className="chat-meta">{room.code && <span className="chat-meta-code"><span>房间码</span> <b className="room-code" data-testid="room-code">{room.code}</b></span>}<span className="chat-meta-rest">{room.code && ' · '}{room.memberCount} 位成员 · {room.visibility === 'private' ? '私密房间' : '公开房间'}</span></span></p></div><button className="icon" aria-label="搜索消息" title="搜索消息" onClick={e => { rememberFocus(e); setMessageSearchOpen(true) }}><Search size={20}/></button><button data-testid="room-actions" className="icon" aria-label="房间详情" onClick={e => { rememberFocus(e); setDetailsOpen(true) }}><Ellipsis size={22}/></button></header>
      {!lock && realtime.connection !== 'connected' && <div className="offline-banner" role="status"><span>{realtime.connection === 'connecting' ? '正在建立实时连接…' : '连接中断，未发送消息会保留在本机'}</span><button onClick={realtime.reconnect}>重连</button></div>}
      <Chat key={room.id} user={user} room={room} state={state} lock={lock} onRetry={onRetry} visible={!paused && !profileOpen && !detailsOpen && !createOpen && !discoverOpen && !messageSearchOpen && !inviteCode} onRead={seq => setRooms(old => old.map(r => r.id === room.id ? { ...r, lastReadSeq: Math.max(r.lastReadSeq, seq) } : r))}/>
    </> : <div className="conversation-empty"><MessageSquare size={30}/><h2>选择一处，开始对话</h2><p>每一场好对话，都从一句你好开始。</p><div className="empty-actions"><button className="primary" onClick={e => { rememberFocus(e); setDiscoverOpen(true) }}>探索房间<ArrowUpRight size={16}/></button><button className="secondary" onClick={e => { rememberFocus(e); setCreateOpen(true) }}><Plus size={16}/>创建房间</button></div></div>}</section>
    <Profile install={install} notifications={notifications} user={user} setUser={setUser} open={!paused && profileOpen} onOpenChange={setProfileOpen}/>
    <CreateRoom open={!paused && createOpen} onOpenChange={setCreateOpen} onCreated={onJoined}/>
    <Discover open={!paused && discoverOpen} onOpenChange={setDiscoverOpen} initialRoomId={joinRoomId} joinedIds={rooms.map(r => r.id)} onJoined={onJoined}/>
    {!paused && inviteCode && <InviteJoin code={inviteCode} onClose={closeInvite} onJoined={onJoined}/>}
    {room && <MessageSearch key={`search:${room.id}`} room={room} open={!paused && messageSearchOpen} onOpenChange={setMessageSearchOpen} onOpenRoom={id => { setActive(id); setDetailsOpen(false) }}/>}
    {room && <RoomDetails key={room.id} room={room} user={user} open={!paused && detailsOpen} onOpenChange={setDetailsOpen} onChanged={refresh} onLeft={() => { removedIds.current.add(room.id); state.purge(room.id); setRooms(old => old.filter(x => x.id !== room.id)); setActive('') }}/>}
  </main>
}
