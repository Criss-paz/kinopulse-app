import { useEffect, useRef, useState } from 'react'
import { avatarUrl } from '../lib/avatars'
import { onBackClose } from '../lib/back'
import { focusEl } from '../lib/spatial'
import { partyLink, PARTY_MAX, QUICK_PHRASES, REACTIONS, showCode, type ChatLine, type PartyMember, type PartyRoomState } from '../lib/party'
import { CloseIcon } from './Icons'

const CHAT_INPUT_MAX = 300
// A message stays on screen this long when the chat panel is closed.
const TOAST_MS = 6000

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

function Line({ line, mine }: { line: ChatLine; mine: boolean }) {
  if (line.system || !line.from) return <p className="py-1 text-center text-xs text-white/45">{line.text}</p>
  return (
    <div className={`flex items-start gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
      <img src={face(line.from)} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
      <div className={`min-w-0 max-w-[80%] rounded-2xl px-3 py-1.5 ${mine ? 'bg-pulse-cyan/25' : 'bg-white/10'}`}>
        {!mine && <p className="text-xs font-bold text-pulse-cyan">{line.from.name}</p>}
        <p className="whitespace-pre-line break-words text-sm text-white">{line.text}</p>
      </div>
    </div>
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
  const [now, setNow] = useState(Date.now())
  const [confirmKick, setConfirmKick] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const kids = room.isKids
  const lastSeen = useRef(0)

  // New lines pop up for a few seconds while the panel is closed.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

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
  const toasts = kids || open ? [] : room.chat.filter((l) => now - l.ts < TOAST_MS && l.key > lastSeen.current).slice(-3)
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

      {/* Chat lines pop up bottom-left for a moment when the panel is closed. */}
      {toasts.length > 0 && (
        <div className="pointer-events-none absolute bottom-40 left-4 z-20 flex w-80 max-w-[75vw] flex-col gap-2 md:left-10">
          {toasts.map((l) => (
            <div key={l.key} className="kp-fade rounded-2xl bg-black/70 p-2 backdrop-blur">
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
        <div
          ref={panelRef}
          data-overlay
          data-nav-scope
          className="absolute inset-x-0 bottom-0 z-30 flex h-[62vh] flex-col gap-3 rounded-t-3xl bg-obsidian-950/95 p-4 shadow-2xl shadow-black backdrop-blur md:inset-y-0 md:left-auto md:right-0 md:h-auto md:w-[26rem] md:rounded-none md:p-6"
          role="dialog"
          aria-label="Sala de Ver juntos"
        >
          <div data-nav-group="party-head" className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.25em] text-white/50">Ver juntos</p>
              <p className="text-2xl font-black tracking-wider text-white">{showCode(code)}</p>
            </div>
            <button data-nav className="kp-btn kp-btn-sm shrink-0" onClick={() => onOpen(false)} aria-label="Cerrar la sala">
              <CloseIcon /> Cerrar
            </button>
          </div>
          <ShareButtons code={code} title={title} />

          <ul className="space-y-1">
            {others.map((m) => (
              <li key={m.id} data-nav-group={`party-m-${m.id}`} className="flex flex-wrap items-center gap-2 text-sm">
                <img src={face(m)} alt="" className="h-8 w-8 rounded-full object-cover" />
                <span className="font-semibold text-white">{m.name}</span>
                {m.host && <span className="rounded-full bg-amber-400/20 px-2 text-xs text-amber-300">Anfitrión</span>}
                {m.kids && <span className="rounded-full bg-pulse-cyan/20 px-2 text-xs text-pulse-cyan">Infantil</span>}
                {m.id === room.me && <span className="text-xs text-white/40">(tú)</span>}
                {room.isHost && m.id !== room.me &&
                  (confirmKick === m.id ? (
                    <span className="ml-auto flex gap-1">
                      <button data-nav className="rounded-full bg-pulse-red px-3 py-1 text-xs font-bold text-white focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => (room.kick(m.id), setConfirmKick(''))}>
                        Sí, sacar
                      </button>
                      <button data-nav className="rounded-full bg-white/10 px-3 py-1 text-xs text-white focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => setConfirmKick('')}>
                        No
                      </button>
                    </span>
                  ) : (
                    <button data-nav className="ml-auto rounded-full px-3 py-1 text-xs text-white/60 hover:bg-white/10 focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => setConfirmKick(m.id)}>
                      Sacar
                    </button>
                  ))}
              </li>
            ))}
          </ul>

          <div data-nav-group="party-react" className="flex flex-wrap gap-1">
            {REACTIONS.map((e, i) => (
              <button
                key={e}
                data-nav
                data-nav-autofocus={i === 0 || undefined}
                className="rounded-full p-1.5 text-2xl transition hover:bg-white/10 focus-visible:scale-125 focus-visible:ring-4 focus-visible:ring-pulse-cyan"
                onClick={() => room.react(e)}
                aria-label={`Reacción ${e}`}
              >
                {e}
              </button>
            ))}
          </div>

          {kids ? (
            <p className="text-sm text-white/50">En el perfil infantil se ven solo las reacciones.</p>
          ) : (
            <>
              <div ref={listRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto rounded-2xl bg-white/5 p-3">
                {room.chat.length === 0 && <p className="text-center text-sm text-white/40">Aquí aparece lo que escriban. ¡Saluda! 👋</p>}
                {room.chat.map((l) => (
                  <Line key={l.key} line={l} mine={l.from?.id === room.me} />
                ))}
              </div>
              <div data-nav-group="party-phrases" className="flex gap-1.5 overflow-x-auto pb-1">
                {QUICK_PHRASES.map((p) => (
                  <button key={p} data-nav className="shrink-0 rounded-full bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/20 focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => send(p)}>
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
                  className="min-w-0 flex-1 rounded-full bg-white/10 px-4 py-2.5 text-white placeholder-white/40 outline-none focus:ring-4 focus:ring-pulse-cyan"
                />
                <button data-nav className="kp-btn kp-btn-sm kp-btn-primary" type="submit" disabled={!text.trim()}>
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
