import { useEffect, useRef, useState } from 'react'
import { avatarUrl } from '../lib/avatars'
import { onBackClose } from '../lib/back'
import { focusEl } from '../lib/spatial'
import { partyLink, PARTY_MAX, QUICK_PHRASES, REACTIONS, showCode, type ChatLine, type PartyMember, type PartyRoomState } from '../lib/party'
import { CloseIcon } from './Icons'

const CHAT_INPUT_MAX = 300
// With the chat closed, a new message pops up over the movie and fades away within this long.
const TOAST_MS = 7000
const TOAST_MAX = 5
// History sent on (re)joining the room is not news: only lines this recent pop up.
const TOAST_FRESH_MS = 20000

const face = (m: { photo: string | null; avatar: string }) => m.photo ?? avatarUrl(m.avatar)

const ACT_LABEL: Record<string, string> = { play: '▶ reanudó', pause: '❚❚ pausó', seek: '⇆ movió la película', go: '▶ siguió sin esperar' }

/** Shares the room's link (WhatsApp, the share sheet, or copied), so a friend only has to tap it. */
export function ShareButtons({ code, title }: { code: string; title: string }) {
  const [copied, setCopied] = useState(false)
  const text = `¡Veamos «${title}» juntos en KinoPulse! Entra con el código ${showCode(code)} o toca: ${partyLink(code)}`
  const copy = () =>
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 2000)
      })
      .catch(() => undefined)
  return (
    <div data-nav-group="party-share" className="flex flex-wrap gap-2">
      <a data-nav className="kp-btn kp-btn-sm !bg-[#25D366] !text-black" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">
        WhatsApp ↗
      </a>
      {'share' in navigator && (
        <button data-nav className="kp-btn kp-btn-sm" onClick={() => navigator.share({ title: 'KinoPulse', text }).catch(() => undefined)}>
          Compartir…
        </button>
      )}
      <button data-nav className="kp-btn kp-btn-sm" onClick={copy}>
        {copied ? '✓ Copiado' : 'Copiar invitación'}
      </button>
    </div>
  )
}

// Each person's name keeps one color, as in a Twitch chat; yours is the app's accent.
const NAME_COLORS = ['#ff6b6b', '#ffd166', '#06d6a0', '#4cc9f0', '#f78cff', '#a3e635', '#fb923c', '#c4b5fd']
const nameColor = (id: string) => NAME_COLORS[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % NAME_COLORS.length]

/** One chat line, Twitch style: face, name in its color and the text right after, over the movie. */
function Line({ line, mine }: { line: ChatLine; mine: boolean }) {
  if (line.system || !line.from) return <p className="py-0.5 text-xs italic text-white/60">{line.text}</p>
  return (
    <p className="break-words text-sm leading-snug text-white md:text-[0.95rem]">
      <img src={face(line.from)} alt="" className="mr-1.5 inline-block h-5 w-5 rounded-full object-cover align-[-0.3rem]" />
      <span className={`font-bold ${mine ? 'text-pulse-cyan' : ''}`} style={mine ? undefined : { color: nameColor(line.from.id) }}>
        {mine ? 'Tú' : line.from.name}
      </span>
      <span className="text-white/50">: </span>
      <span className="whitespace-pre-line">{line.text}</span>
    </p>
  )
}

interface Props {
  room: PartyRoomState
  code: string
  title: string
  /** The player's controls are showing (the member strip follows them). */
  controls: boolean
  open: boolean
  onOpen: (open: boolean) => void
  /** Carry on without waiting for whoever is loading. */
  onGo: () => void
  onExit: () => void
}

export default function PartyOverlay({ room, code, title, controls, open, onOpen, onGo, onExit }: Props) {
  const [text, setText] = useState('')
  const [confirmKick, setConfirmKick] = useState('')
  const [inviting, setInviting] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const kids = room.isKids
  const lastSeen = useRef(0)
  // Lines popping up now, with when they arrived on this device (the server's clock may differ).
  const [toasts, setToasts] = useState<ChatLine[]>([])
  const lastToasted = useRef<number | null>(null)

  useEffect(() => {
    const chat = room.chat
    const prev = lastToasted.current
    lastToasted.current = chat[chat.length - 1]?.key ?? prev
    if (open || kids) return
    // Appended after the last line seen; a whole new list (joining, reconnecting) only counts its fresh lines.
    const at = prev === null ? -1 : chat.findIndex((l) => l.key === prev)
    const fresh = chat.slice(at + 1).filter((l) => l.system || Math.abs(Date.now() - l.ts) < TOAST_FRESH_MS)
    if (!fresh.length) return
    setToasts((t) => [...t, ...fresh].slice(-TOAST_MAX))
    const keys = new Set(fresh.map((l) => l.key))
    window.setTimeout(() => setToasts((t) => t.filter((l) => !keys.has(l.key))), TOAST_MS)
  }, [room.chat, open, kids])

  useEffect(() => {
    if (open) setToasts([])
  }, [open])

  useEffect(() => {
    if (open) lastSeen.current = room.chat[room.chat.length - 1]?.key ?? 0
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [room.chat, open])

  useEffect(() => {
    if (!open) return
    const first = panelRef.current?.querySelector<HTMLElement>('[data-nav-autofocus]') ?? panelRef.current?.querySelector<HTMLElement>('[data-nav]')
    if (first) focusEl(first)
    return onBackClose(() => onOpen(false))
  }, [open, onOpen])

  const send = (t: string) => {
    const clean = t.trim()
    if (!clean) return
    room.say(clean.slice(0, CHAT_INPUT_MAX))
    setText('')
  }

  const unread = room.chat.filter((l) => !l.system && l.key > lastSeen.current && l.from?.id !== room.me).length
  const s = room.sync
  const others: PartyMember[] = room.members

  if (room.ended) {
    const why = {
      full: `La sala ${showCode(code)} está llena (${PARTY_MAX} de ${PARTY_MAX}).`,
      kicked: 'El anfitrión te sacó de la sala.',
      ended: 'La sala terminó o se perdió la conexión.',
      auth: 'Para ver juntos necesitas un perfil con correo (Más → Mi perfil).',
    }[room.ended]
    return (
      <div data-overlay data-nav-scope className="absolute inset-0 z-20 grid place-items-center bg-black/85 p-6 text-center">
        <div className="flex max-w-xl flex-col items-center gap-5">
          <p className="text-4xl">👥</p>
          <p className="text-xl text-white">{why}</p>
          <button data-nav data-nav-autofocus className="kp-btn kp-btn-primary" onClick={onExit}>
            ← Volver
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      {/* Reactions float up the right edge, with who sent them. */}
      <div className="pointer-events-none absolute bottom-32 right-4 z-20 h-72 w-24 md:right-10">
        {room.reactions.map((r, i) => (
          <div key={r.key} className="kp-react-float absolute bottom-0 flex flex-col items-center" style={{ right: `${(i * 23) % 60}px` }}>
            <span className="text-4xl md:text-5xl">{r.e}</span>
            <span className="max-w-[6rem] truncate rounded-full bg-black/60 px-2 text-[10px] text-white">{r.name}</span>
          </div>
        ))}
      </div>

      {/* Who is here, always in a corner. */}
      <button
        className={`absolute right-4 top-4 z-20 flex items-center gap-2 rounded-full bg-black/60 py-1.5 pl-2 pr-3 text-sm text-white backdrop-blur transition-opacity md:right-10 md:top-6 ${controls || open ? 'opacity-100' : 'opacity-60'}`}
        onClick={() => onOpen(!open)}
        aria-label="Abrir la sala"
      >
        <span className="flex -space-x-2">
          {others.map((m) => (
            <img key={m.id} src={face(m)} alt="" title={m.name} className="h-7 w-7 rounded-full object-cover ring-2 ring-black" />
          ))}
        </span>
        <span className="font-semibold">
          {others.length}/{PARTY_MAX}
        </span>
        {!room.connected && <span className="text-pulse-amber">· reconectando…</span>}
        {unread > 0 && !open && <span className="rounded-full bg-pulse-red px-1.5 text-xs font-bold">{unread}</span>}
      </button>

      {/* Chat closed: new messages pop up bottom-left over the movie and fade out a few seconds later. */}
      {toasts.length > 0 && (
        <div
          className={`pointer-events-none absolute left-3 z-20 flex w-[min(24rem,78vw)] flex-col items-start gap-1.5 transition-[bottom] duration-500 sm:left-4 md:left-10 ${controls ? 'bottom-44 md:bottom-52' : 'bottom-6 md:bottom-10'}`}
          aria-live="polite"
        >
          {toasts.map((l) => (
            <div key={l.key} className="kp-chat-toast max-w-full rounded-xl bg-black/55 px-3 py-1.5" style={{ animationDuration: `${TOAST_MS}ms` }}>
              <Line line={l} mine={l.from?.id === room.me} />
            </div>
          ))}
        </div>
      )}

      {/* Someone is loading: everyone waits. */}
      {s?.hold && (
        <div data-nav-group="party-hold" className="absolute inset-x-4 top-20 z-20 mx-auto flex max-w-lg flex-wrap items-center justify-center gap-3 rounded-2xl bg-black/80 p-3 text-center text-white backdrop-blur md:top-24">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-pulse-cyan" />
          <span>Esperando a {s.waiting.join(', ') || 'que cargue'}…</span>
          <button data-nav className="kp-btn kp-btn-sm" onClick={onGo}>
            Seguir sin esperar
          </button>
        </div>
      )}

      {open && (
        // See-through, so the movie keeps showing behind the chat (on a phone it is most of the screen).
        <div
          ref={panelRef}
          data-overlay
          data-nav-scope
          className="kp-party-panel absolute inset-x-0 bottom-0 z-30 flex max-h-[60%] min-h-[45%] flex-col gap-2.5 px-3 pb-3 pt-8 sm:px-4 md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[24rem] md:p-5 lg:w-[26rem]"
          role="dialog"
          aria-label="Sala de Ver juntos"
        >
          <div data-nav-group="party-head" className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-[0.65rem] font-semibold uppercase tracking-[0.25em] text-white/60">Ver juntos · sala</p>
              <p className="text-xl font-black tracking-wider text-white md:text-2xl">{showCode(code)}</p>
            </div>
            <button data-nav className={`kp-btn kp-btn-sm shrink-0 ${inviting ? 'kp-btn-active' : ''}`} onClick={() => setInviting(!inviting)} aria-expanded={inviting}>
              ＋ Invitar
            </button>
            <button data-nav className="kp-btn kp-btn-sm shrink-0" onClick={() => onOpen(false)} aria-label="Cerrar el chat">
              <CloseIcon />
            </button>
          </div>
          {inviting && <ShareButtons code={code} title={title} />}

          <ul className="flex flex-wrap gap-1.5">
            {others.map((m) => (
              <li key={m.id} data-nav-group={`party-m-${m.id}`} className="flex items-center gap-1.5 rounded-full bg-black/40 py-1 pl-1 pr-2.5 text-xs text-white">
                <img src={face(m)} alt="" className="h-6 w-6 rounded-full object-cover" />
                <span className="max-w-[8rem] truncate font-semibold" style={m.id === room.me ? undefined : { color: nameColor(m.id) }}>
                  {m.id === room.me ? 'Tú' : m.name}
                </span>
                {m.host && <span title="Anfitrión">👑</span>}
                {m.kids && <span title="Perfil infantil">🧸</span>}
                {room.isHost && m.id !== room.me &&
                  (confirmKick === m.id ? (
                    <>
                      <button data-nav className="rounded-full bg-pulse-red px-2 py-0.5 font-bold text-white focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => (room.kick(m.id), setConfirmKick(''))}>
                        Sacar
                      </button>
                      <button data-nav className="rounded-full bg-white/15 px-2 py-0.5 focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => setConfirmKick('')}>
                        No
                      </button>
                    </>
                  ) : (
                    <button data-nav className="rounded-full px-1 text-white/60 hover:text-white focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => setConfirmKick(m.id)} aria-label={`Sacar a ${m.name} de la sala`}>
                      ✕
                    </button>
                  ))}
              </li>
            ))}
          </ul>

          {kids ? (
            <p className="text-sm text-white/70">En el perfil infantil se ven solo las reacciones.</p>
          ) : (
            <div ref={listRef} className="kp-chat-list min-h-[5rem] flex-1 space-y-1.5 overflow-y-auto pr-1">
              {room.chat.length === 0 && <p className="pt-6 text-sm text-white/60">Aquí aparece lo que escriban. ¡Saluda! 👋</p>}
              {room.chat.map((l) => (
                <Line key={l.key} line={l} mine={l.from?.id === room.me} />
              ))}
            </div>
          )}

          <div data-nav-group="party-react" className="kp-row flex gap-0.5 overflow-x-auto">
            {REACTIONS.map((e, i) => (
              <button
                key={e}
                data-nav
                data-nav-autofocus={i === 0 || undefined}
                className="shrink-0 rounded-full p-1 text-xl transition hover:bg-white/15 focus-visible:scale-125 focus-visible:ring-4 focus-visible:ring-pulse-cyan md:text-2xl"
                onClick={() => room.react(e)}
                aria-label={`Reacción ${e}`}
              >
                {e}
              </button>
            ))}
          </div>

          {!kids && (
            <>
              <div data-nav-group="party-phrases" className="kp-row flex gap-1.5 overflow-x-auto">
                {QUICK_PHRASES.map((p) => (
                  <button key={p} data-nav className="shrink-0 rounded-full bg-black/45 px-3 py-1 text-xs text-white ring-1 ring-white/15 hover:bg-white/20 focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => send(p)}>
                    {p}
                  </button>
                ))}
              </div>
              <form
                data-nav-group="party-input"
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  send(text)
                }}
              >
                <input
                  data-nav
                  value={text}
                  maxLength={CHAT_INPUT_MAX}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Escribe algo…"
                  aria-label="Mensaje para la sala"
                  enterKeyHint="send"
                  className="min-w-0 flex-1 rounded-full bg-black/50 px-4 py-2 text-white ring-1 ring-white/20 placeholder:text-white/50 focus:outline-none focus:ring-4 focus:ring-pulse-cyan"
                />
                <button data-nav className="kp-btn kp-btn-sm kp-btn-primary shrink-0" type="submit" disabled={!text.trim()}>
                  Enviar
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </>
  )
}

/** "Ana pausó": a short note when someone else moves the movie. */
export function actNote(by: string | undefined, act: string | null | undefined): string {
  return by && act ? `${by} ${ACT_LABEL[act] ?? ''}` : ''
}
