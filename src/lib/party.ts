import { useCallback, useEffect, useRef, useState } from 'react'
import { endpoint, statsEnabled } from './stats'
import { accountToken, authHeader } from './account'
import { activeProfile, deviceProfiles } from './profiles'

// "Ver juntos" (worker/stats/party.js): up to PARTY_MAX people, each on their own device and account,
// watch the same movie in step, with a chat and reactions. The room only carries small messages; the
// video comes from the movie server to each of them as always.

export const PARTY_MAX = 4
export const REACTIONS = ['😂', '😱', '❤️', '🔥', '👏', '😢', '😮', '👍']
export const QUICK_PHRASES = ['Jajaja 😂', '¡Qué miedo! 😱', '¡Qué buena! 🔥', '¿Qué pasó? 🤔', 'Pausa un momento ✋', 'Ya regreso 🏃']
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/
const PING_MS = 25000
const RETRY_MS = [1000, 2000, 4000, 8000, 15000]

export interface PartyMember {
  id: string
  name: string
  avatar: string
  photo: string | null
  kids: boolean
  host: boolean
}

export interface PartySync {
  playing: boolean
  /** Where the movie was at server time `at` (ms); it runs on from there while playing and not held. */
  pos: number
  at: number
  /** Someone is loading: everyone waits, paused. */
  hold: boolean
  waiting: string[]
  /** Who did it and what, when it came from a person. */
  by?: string
  byId?: string
  act?: 'play' | 'pause' | 'seek' | 'go' | null
}

export interface ChatLine {
  key: number
  from?: Pick<PartyMember, 'id' | 'name' | 'avatar' | 'photo'>
  text: string
  ts: number
  /** Someone joined or left: shown in grey, without a name. */
  system?: boolean
}

export interface Reaction {
  key: number
  e: string
  name: string
}

export type PartyEnd = 'full' | 'kicked' | 'ended' | 'auth'

/** "kp-ab3 c7d", a pasted link or "KP-AB3C7D": the 6 characters, or '' if it can't be a code. */
export function normalizeCode(input: string): string {
  const m = input.toUpperCase().match(/SALA=([A-Z0-9]+)/)
  const raw = (m ? m[1] : input.toUpperCase()).replace(/[^A-Z0-9]/g, '').replace(/^KP(?=[A-Z0-9]{6}$)/, '')
  return CODE_RE.test(raw) ? raw : ''
}

export const showCode = (code: string) => `KP-${code}`
export const partyLink = (code: string) => `https://kinopulse.net/#sala=${code}`

/** A code that came in the address (a shared link), taken out so a reload doesn't join again. */
export function codeFromLink(): string {
  const m = window.location.hash.match(/^#sala=([A-Za-z0-9-]+)/)
  if (!m) return ''
  history.replaceState(null, '', window.location.pathname + window.location.search)
  return normalizeCode(m[1])
}

// Who this profile goes in as. A kids profile has no session of its own: it uses the device's grown-up
// account, under its own name and drawing.
function identity(): { token: string; kids?: { name: string; avatar: string } } | null {
  const p = activeProfile()
  if (p?.kind === 'kids') {
    const grownUp = deviceProfiles().find((x) => x.kind === 'account' && x.token)
    return grownUp?.token ? { token: grownUp.token, kids: { name: p.name, avatar: p.avatar } } : null
  }
  const token = accountToken()
  return token ? { token } : null
}

export const canParty = () => statsEnabled() && identity() !== null

export async function createParty(movieId: string): Promise<{ code: string } | { error: 'auth' | 'network' }> {
  const id = identity()
  if (!id) return { error: 'auth' }
  try {
    const res = await fetch(endpoint('/party/create'), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', ...(id.kids ? { Authorization: `Bearer ${id.token}` } : authHeader()) },
      body: JSON.stringify({ movie: movieId }),
      cache: 'no-store',
    })
    if (res.status === 401) return { error: 'auth' }
    if (!res.ok) return { error: 'network' }
    return { code: ((await res.json()) as { code: string }).code }
  } catch {
    return { error: 'network' }
  }
}

export async function partyInfo(code: string): Promise<{ movie: string; count: number; max: number } | 'missing' | 'network'> {
  try {
    const res = await fetch(endpoint(`/party/info?code=${code}`), { cache: 'no-store' })
    if (res.status === 404) return 'missing'
    if (!res.ok) return 'network'
    return (await res.json()) as { movie: string; count: number; max: number }
  } catch {
    return 'network'
  }
}

let lineKey = 0

/** The room's live connection, while `code` is set. Reconnects by itself after a dropped connection. */
export function useParty(code: string | null) {
  const [members, setMembers] = useState<PartyMember[]>([])
  const [me, setMe] = useState('')
  const [sync, setSync] = useState<PartySync | null>(null)
  const [chat, setChat] = useState<ChatLine[]>([])
  const [reactions, setReactions] = useState<Reaction[]>([])
  const [connected, setConnected] = useState(false)
  const [ended, setEnded] = useState<PartyEnd | null>(null)
  const ws = useRef<WebSocket | null>(null)
  // Server clock minus this one (ms): the shared position is worked out in the server's time.
  const offset = useRef(0)
  const syncRef = useRef<PartySync | null>(null)

  useEffect(() => {
    if (!code) return
    const id = identity()
    if (!id) {
      setEnded('auth')
      return
    }
    let stop = false
    let tries = 0
    let retry = 0
    let ping = 0
    const open = () => {
      const q = new URLSearchParams({ code })
      if (id.kids) q.set('kids', '1'), q.set('name', id.kids.name), q.set('avatar', id.kids.avatar)
      // The session token goes as the subprotocol: never in the address, where logs could keep it.
      const socket = new WebSocket(endpoint(`/party/ws?${q}`).replace(/^http/, 'ws'), ['kp', id.token])
      ws.current = socket
      socket.onopen = () => {
        tries = 0
        setConnected(true)
        ping = window.setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('ping'), PING_MS)
      }
      socket.onmessage = (ev) => {
        if (ev.data === 'pong') return
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(ev.data as string)
        } catch {
          return
        }
        if (typeof msg.now === 'number') offset.current = msg.now - Date.now()
        switch (msg.t) {
          case 'welcome':
            setMe(msg.you as string)
            setChat(((msg.chat as Omit<ChatLine, 'key'>[]) ?? []).map((l) => ({ ...l, key: ++lineKey })))
            applySync(msg)
            break
          case 'sync':
            applySync(msg)
            break
          case 'members':
            setMembers(msg.list as PartyMember[])
            break
          case 'chat':
            setChat((c) => [...c, { key: ++lineKey, from: msg.from as ChatLine['from'], text: msg.text as string, ts: msg.ts as number }].slice(-60))
            break
          case 'joined':
          case 'left':
            setChat((c) =>
              [...c, { key: ++lineKey, text: `${msg.name} ${msg.t === 'joined' ? 'entró a la sala' : msg.kicked ? 'salió de la sala (lo sacaron)' : 'salió de la sala'}`, ts: Date.now(), system: true }].slice(-60),
            )
            break
          case 'react': {
            const r = { key: ++lineKey, e: msg.e as string, name: (msg.from as { name: string }).name }
            setReactions((list) => [...list, r].slice(-12))
            window.setTimeout(() => setReactions((list) => list.filter((x) => x.key !== r.key)), 3200)
            break
          }
          case 'refused':
            stop = true
            setEnded(msg.reason as PartyEnd)
            break
        }
      }
      socket.onclose = () => {
        window.clearInterval(ping)
        setConnected(false)
        if (stop) return
        // Turned away before it ever opened (a session the server no longer knows): don't hammer it.
        if (tries >= RETRY_MS.length) {
          setEnded('ended')
          return
        }
        retry = window.setTimeout(open, RETRY_MS[tries++])
      }
    }
    const applySync = (msg: Record<string, unknown>) => {
      const s: PartySync = {
        playing: !!msg.playing,
        pos: Number(msg.pos) || 0,
        at: Number(msg.at) || 0,
        hold: !!msg.hold,
        waiting: (msg.waiting as string[]) ?? [],
        by: msg.by as string | undefined,
        byId: msg.byId as string | undefined,
        act: msg.act as PartySync['act'],
      }
      syncRef.current = s
      setSync(s)
    }
    open()
    return () => {
      stop = true
      window.clearTimeout(retry)
      window.clearInterval(ping)
      ws.current?.close(1000)
      ws.current = null
    }
  }, [code])

  const send = useCallback((msg: object) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(msg))
  }, [])

  /** Where the movie should be right now, in seconds. */
  const expected = useCallback(() => {
    const s = syncRef.current
    if (!s) return null
    return s.pos + (s.playing && !s.hold ? (Date.now() + offset.current - s.at) / 1000 : 0)
  }, [])

  return {
    members,
    me,
    sync,
    syncRef,
    chat,
    reactions,
    connected,
    ended,
    expected,
    isHost: members.some((m) => m.id === me && m.host),
    isKids: activeProfile()?.kind === 'kids',
    /** Play, pause or jump, for everyone. `go`: carry on without waiting for whoever is loading. */
    control: (playing: boolean, pos: number, go = false) => send({ t: 'ctl', playing, pos, go }),
    loading: (on: boolean) => send({ t: 'buf', on }),
    say: (text: string) => send({ t: 'chat', text }),
    react: (e: string) => send({ t: 'react', e }),
    kick: (id: string) => send({ t: 'kick', id }),
  }
}

export type PartyRoomState = ReturnType<typeof useParty>
