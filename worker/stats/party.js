// "Ver juntos": a room per code, where up to PARTY_MAX people watch the same movie in step, chat and
// send reactions. Each room is a Durable Object (one small, independent process per code), so rooms
// never slow each other down. The video itself never goes through here: every viewer streams it from
// the movie server as usual; the room only passes tiny messages (play at 1:02:15, a line of chat, 😂).
//
// It uses the WebSocket Hibernation API: between messages the room sleeps and costs nothing, even
// with everyone connected. The app's keep-alive pings are answered without waking it.
//
// Shared state: {playing, pos, at}: the movie was at `pos` seconds at server time `at` (ms) and runs
// on from there if playing. Each viewer works out where it should be and corrects itself.
// `hold`: someone is loading, so everyone waits paused until they catch up (or someone says go on).

import { DurableObject } from 'cloudflare:workers'

export const PARTY_MAX = 4
export const ROOM_CODE = /^[A-HJ-NP-Z2-9]{6}$/
const REACTIONS = ['😂', '😱', '❤️', '🔥', '👏', '😢', '😮', '👍']
const CHAT_MAX = 300
const HISTORY = 40
const EMPTY_TTL_MS = 10 * 60 * 1000 // a room nobody is in is closed after this
const MAX_LIFE_MS = 12 * 60 * 60 * 1000
const NO_HOLD_MS = 60 * 1000 // after "seguir sin esperar", nobody's loading pauses the room for this long
const MIN_GAP_MS = 250 // chat and reactions, per connection

const clean = (s, max) =>
  String(s ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

const expectedPos = (r, now) => r.pos + (r.playing && !r.hold ? (now - r.at) / 1000 : 0)

export class PartyRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    // Keep-alive pings are answered by Cloudflare itself: the room keeps sleeping.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  room() {
    return this.ctx.storage.get('room')
  }

  // For the admin panel (the parties table in D1). Never in the way of the room itself.
  log(sql, ...args) {
    const code = this.ctx.storage.get('code')
    return code
      .then((c) => c && this.env.DB?.prepare(sql).bind(c, ...args).run())
      .catch((e) => console.error(e))
  }

  logMembers(except) {
    const n = this.sockets(except).length
    return this.log(`UPDATE parties SET members = ?2, peak = MAX(peak, ?2), last = ?3 WHERE code = ?1`, n, Math.floor(Date.now() / 1000))
  }

  sockets(except) {
    return this.ctx.getWebSockets().filter((w) => w !== except && w.readyState === WebSocket.OPEN)
  }

  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/init') {
      if (await this.room()) return new Response(null, { status: 409 })
      const { movie, uid, code } = await request.json()
      const now = Date.now()
      await this.ctx.storage.put({ code, room: { movie, host: uid, created: now, playing: false, pos: 0, at: now, hold: false, noHoldUntil: 0, banned: [] }, chat: [] })
      await this.ctx.storage.setAlarm(now + EMPTY_TTL_MS)
      return new Response(null, { status: 204 })
    }
    const room = await this.room()
    if (pathname === '/info') {
      if (!room) return new Response(null, { status: 404 })
      return Response.json({ movie: room.movie, count: this.sockets().length, max: PARTY_MAX })
    }
    if (pathname !== '/ws') return new Response(null, { status: 404 })

    const user = JSON.parse(request.headers.get('X-Party-User') || 'null')
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    const headers = { 'Sec-WebSocket-Protocol': 'kp' }
    // Turned away: the socket opens just long enough to say why, so the app can tell the viewer.
    const refuse = (reason) => {
      server.accept()
      server.send(JSON.stringify({ t: 'refused', reason }))
      server.close(4000, reason)
      return new Response(null, { status: 101, webSocket: client, headers })
    }
    if (!room || !user) return refuse('ended')
    if (room.banned.includes(user.uid)) return refuse('kicked')
    if (this.sockets().length >= PARTY_MAX) return refuse('full')

    const me = { ...user, id: crypto.randomUUID().slice(0, 8), joined: Date.now(), buf: false, last: 0 }
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment(me)
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.setAlarm(room.created + MAX_LIFE_MS)
    const chat = me.kids ? [] : (await this.ctx.storage.get('chat')) ?? []
    server.send(JSON.stringify({ ...this.syncOf(room), t: 'welcome', you: me.id, movie: room.movie, max: PARTY_MAX, chat }))
    this.broadcastMembers(room)
    this.broadcast({ t: 'joined', name: me.name }, server)
    await this.logMembers()
    return new Response(null, { status: 101, webSocket: client, headers })
  }

  members(room, except) {
    const list = this.sockets(except).map((w) => w.deserializeAttachment())
    // The host is whoever made the room; if they left, the one who has been here longest.
    const hostUid = list.some((m) => m.uid === room.host) ? room.host : list.sort((a, b) => a.joined - b.joined)[0]?.uid
    return list.map((m) => ({ id: m.id, name: m.name, avatar: m.avatar, photo: m.photo, kids: !!m.kids, host: m.uid === hostUid }))
  }

  broadcast(msg, except, onlyGrownUps = false) {
    const text = JSON.stringify(msg)
    for (const w of this.sockets(except)) {
      if (onlyGrownUps && w.deserializeAttachment().kids) continue
      try {
        w.send(text)
      } catch {
        // gone: its close handler tidies up
      }
    }
  }

  broadcastMembers(room, except) {
    this.broadcast({ t: 'members', list: this.members(room, except) }, except)
  }

  syncOf(room, who, act) {
    const waiting = room.hold ? this.sockets().map((w) => w.deserializeAttachment()).filter((m) => m.buf).map((m) => m.name) : []
    return { t: 'sync', playing: room.playing, pos: room.pos, at: room.at, hold: room.hold, waiting, now: Date.now(), by: who?.name, byId: who?.id, act }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 2000) return
    let msg
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    const room = await this.room()
    if (!room) return
    const me = ws.deserializeAttachment()
    const now = Date.now()

    if (msg.t === 'ctl') {
      const pos = Number(msg.pos)
      if (typeof msg.playing !== 'boolean' || !Number.isFinite(pos) || pos < 0 || pos > 86400) return
      const act = msg.playing !== room.playing ? (msg.playing ? 'play' : 'pause') : Math.abs(pos - expectedPos(room, now)) > 3 ? 'seek' : msg.go ? 'go' : null
      Object.assign(room, { playing: msg.playing, pos, at: now, hold: false })
      if (msg.go) room.noHoldUntil = now + NO_HOLD_MS
      await this.ctx.storage.put('room', room)
      this.broadcast(this.syncOf(room, me, act))
      return
    }

    if (msg.t === 'buf') {
      me.buf = !!msg.on
      ws.serializeAttachment(me)
      const anyLoading = this.sockets().some((w) => w.deserializeAttachment().buf)
      if (me.buf && room.playing && !room.hold && now > room.noHoldUntil) {
        Object.assign(room, { pos: expectedPos(room, now), at: now, hold: true })
      } else if (room.hold && !anyLoading) {
        Object.assign(room, { at: now, hold: false })
      } else if (!room.hold) return
      await this.ctx.storage.put('room', room)
      this.broadcast(this.syncOf(room))
      return
    }

    if (msg.t === 'chat' || msg.t === 'react') {
      if (now - me.last < MIN_GAP_MS) return
      me.last = now
      ws.serializeAttachment(me)
      const from = { id: me.id, name: me.name, avatar: me.avatar, photo: me.photo }
      if (msg.t === 'react') {
        if (REACTIONS.includes(msg.e)) this.broadcast({ t: 'react', from, e: msg.e })
        return
      }
      // Kids profiles have no chat: they neither write nor see it.
      const text = clean(msg.text, CHAT_MAX)
      if (me.kids || !text) return
      const line = { from, text, ts: now }
      const chat = ((await this.ctx.storage.get('chat')) ?? []).concat(line).slice(-HISTORY)
      await this.ctx.storage.put('chat', chat)
      this.broadcast({ t: 'chat', ...line }, undefined, true)
      return
    }

    if (msg.t === 'kick') {
      const host = this.members(room).find((m) => m.host)
      if (host?.id !== me.id) return
      const target = this.sockets().find((w) => w.deserializeAttachment().id === msg.id)
      if (!target || target === ws) return
      const { uid, name } = target.deserializeAttachment()
      room.banned.push(uid)
      await this.ctx.storage.put('room', room)
      for (const w of this.sockets().filter((w) => w.deserializeAttachment().uid === uid)) {
        try {
          w.send(JSON.stringify({ t: 'refused', reason: 'kicked' }))
          w.close(4000, 'kicked')
        } catch {
          // already gone
        }
      }
      this.broadcast({ t: 'left', name, kicked: true })
    }
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye')
    } catch {
      // already closed
    }
    await this.gone(ws)
  }

  async webSocketError(ws) {
    await this.gone(ws)
  }

  async gone(ws) {
    const room = await this.room()
    if (!room) return
    const me = ws.deserializeAttachment()
    const left = this.sockets(ws)
    await this.logMembers(ws)
    if (!left.length) {
      // Empty: the code stays valid a little while, in case they were only reconnecting.
      await this.ctx.storage.setAlarm(Date.now() + EMPTY_TTL_MS)
      return
    }
    this.broadcastMembers(room, ws)
    if (me?.name && !room.banned.includes(me.uid)) this.broadcast({ t: 'left', name: me.name }, ws)
    // They might have been the one everyone was waiting for.
    if (room.hold && !left.some((w) => w.deserializeAttachment().buf)) {
      Object.assign(room, { at: Date.now(), hold: false })
      await this.ctx.storage.put('room', room)
      this.broadcast(this.syncOf(room), ws)
    }
  }

  async alarm() {
    const room = await this.room()
    if (!room) return
    const open = this.sockets()
    if (open.length && Date.now() < room.created + MAX_LIFE_MS) {
      await this.ctx.storage.setAlarm(room.created + MAX_LIFE_MS)
      return
    }
    for (const w of open) {
      try {
        w.send(JSON.stringify({ t: 'refused', reason: 'ended' }))
        w.close(4000, 'ended')
      } catch {
        // gone
      }
    }
    await this.log(`UPDATE parties SET members = 0, ended = ?2 WHERE code = ?1`, Math.floor(Date.now() / 1000))
    await this.ctx.storage.deleteAll()
  }
}
