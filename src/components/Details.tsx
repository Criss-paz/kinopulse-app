import { useEffect, useRef, useState } from 'react'
import type { Movie } from '../types'
import { formatDuration } from '../lib/catalog'
import { onBackClose } from '../lib/back'
import { getLibrary, setInList, setSeen } from '../lib/library'
import { getAllProgress, getMovieProgress, formatTimeMMSS } from '../lib/progress'
import { nextInSaga, sagaOf, similarTo } from '../lib/sagas'
import {
  COMMENT_MAX,
  deleteComment,
  fetchMovieInfo,
  NAME_MAX,
  postComment,
  rateMovie,
  savedName,
  STAR_FACES,
  STAR_LABELS,
  timeAgo,
  type MovieInfo,
} from '../lib/social'
import { focusEl, focusFirst } from '../lib/spatial'
import { reportProblem, statsEnabled, type ReportKind } from '../lib/stats'
import { CloseIcon, FilmIcon, StarIcon } from './Icons'
import { cachedProfile, perms } from '../lib/account'
import { avatarUrl } from '../lib/avatars'
import { profileImage } from './Profile'
import { PinPad } from './Welcome'
import { kidsMode } from '../lib/profiles'
import { pinHash } from '../lib/account'
import { MovieCard, Row } from './Row'
import { canParty, createParty, showCode } from '../lib/party'

const PROBLEMS: [kind: ReportKind, label: string][] = [
  ['no_carga', 'No carga o no se reproduce'],
  ['tirones', 'Se ve a tirones o se traba'],
  ['audio', 'Sin sonido o audio mal'],
  ['subtitulos', 'Idioma o subtítulos equivocados'],
  ['otro', 'Otra cosa'],
]

// Comments shown before "Ver más": with a remote, a long list is a long way down to the rows below.
const COMMENTS_SHOWN = 5

interface Props {
  movie: Movie
  onPlay: (fromStart?: boolean) => void
  onOpen: (m: Movie) => void
  onBack: () => void
  /** A room someone invited this viewer to, for this movie. */
  invite?: string | null
  /** Plays the movie in that "Ver juntos" room. */
  onParty: (code: string) => void
}

function Trailer({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    const remove = onBackClose(onClose)
    return () => {
      remove()
      if (before) requestAnimationFrame(() => focusEl(before))
    }
  }, [onClose])

  return (
    <div data-nav-scope className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-black/95 p-4" role="dialog" aria-modal="true" aria-label={`Tráiler de ${title}`}>
      <div className="flex w-full max-w-5xl items-center justify-between gap-4">
        <p className="truncate text-lg font-bold text-white md:text-2xl">Tráiler · {title}</p>
        <button ref={closeRef} data-nav data-nav-autofocus className="kp-btn kp-btn-sm shrink-0" onClick={onClose}>
          <CloseIcon /> Cerrar
        </button>
      </div>
      <div className="aspect-video w-full max-w-5xl overflow-hidden rounded-2xl bg-black shadow-2xl shadow-black">
        <iframe
          className="h-full w-full"
          src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1&hl=es`}
          title={`Tráiler de ${title}`}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
      </div>
    </div>
  )
}

function Stars({ value, size = 'h-4 w-4' }: { value: number; size?: string }) {
  return (
    <span className="inline-flex text-amber-400" aria-label={`${value} de 5 estrellas`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <StarIcon key={n} className={size} filled={n <= Math.round(value)} />
      ))}
    </span>
  )
}

export default function Details({ movie, onPlay, onOpen, onBack, invite, onParty }: Props) {
  const [, setTick] = useState(0)
  // 'ask' muestra las opciones; 'sent' da las gracias.
  const [report, setReport] = useState<'' | 'ask' | 'sent'>('')
  const [trailerOpen, setTrailerOpen] = useState(false)
  const [info, setInfo] = useState<MovieInfo | null>(null)
  const [hoverStars, setHoverStars] = useState(0)
  const [name, setName] = useState(savedName)
  const profile = cachedProfile()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState('')
  const [showAll, setShowAll] = useState(false)
  // A +18 movie with the lock on: the PIN pad, and what to do once it is right.
  const [askPin, setAskPin] = useState<null | (() => void)>(null)
  const [pin, setPin] = useState('')
  const [pinError, setPinError] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const [partyBusy, setPartyBusy] = useState(false)
  const [partyNote, setPartyNote] = useState('')

  useEffect(() => {
    // Abrir otra película desde las filas de abajo reutiliza esta ficha: vuelve arriba.
    scrollRef.current?.scrollTo({ top: 0 })
    setReport('')
    setTrailerOpen(false)
    setInfo(null)
    setText('')
    setNotice('')
    setShowAll(false)
    setPartyNote('')
    focusFirst()
    let alive = true
    fetchMovieInfo(movie.id).then((i) => alive && setInfo(i))
    return () => {
      alive = false
    }
  }, [movie])

  // Al volver del reproductor, el último progreso se guarda justo después de dibujar esta ficha.
  useEffect(() => {
    const refresh = () => setTick((t) => t + 1)
    window.addEventListener('kp-progress-updated', refresh)
    window.addEventListener('kp-library-updated', refresh)
    return () => {
      window.removeEventListener('kp-progress-updated', refresh)
      window.removeEventListener('kp-library-updated', refresh)
    }
  }, [])

  const closeTrailer = useRef(() => setTrailerOpen(false)).current

  const saved = getMovieProgress(movie.id)
  const library = getLibrary()
  const progressMap = getAllProgress()
  const listed = library.list[movie.id] > 0
  const seen = library.seen[movie.id] > 0
  const saga = sagaOf(movie.id)
  const similar = similarTo(movie)
  // "Siguiente de la saga" solo cuando esta ya se vio (o casi): antes, lo que toca es esta.
  const next = seen || (saved && saved.time / saved.duration > 0.9) ? nextInSaga(movie.id) : null
  const social = statsEnabled() && !kidsMode()
  const adultLocked = movie.rating === '+18' && !!profile?.prefs?.adultLock && !!profile.prefs.pin

  const rate = (stars: number) => {
    const mine = info?.mine === stars ? 0 : stars // pulsar la misma la quita
    rateMovie(movie.id, mine).then((ok) => {
      if (ok) fetchMovieInfo(movie.id).then((i) => i && setInfo(i))
    })
    setInfo((cur) => (cur ? { ...cur, mine } : cur))
  }

  const author = profile?.name ?? name.trim()
  const send = () => {
    if (sending || author.length < 2 || text.trim().length < 2) return
    setSending(true)
    setNotice('')
    postComment(movie.id, author, text.trim()).then((r) => {
      setSending(false)
      if (r.ok) {
        setText('')
        setNotice('¡Listo! Tu comentario ya está publicado.')
        fetchMovieInfo(movie.id).then((i) => i && setInfo(i))
      } else if (r.blocked) {
        setNotice(`Tu comentario no se publicó porque tiene palabras no permitidas (${r.blocked.join(', ')}). Cámbialas y vuelve a intentarlo.`)
      } else if (r.limit) {
        setNotice('Ya escribiste muchos comentarios hoy. Vuelve mañana.')
      } else {
        setNotice('No se pudo publicar. Revisa tu conexión e inténtalo de nuevo.')
      }
    })
  }

  // Locked +18: ask for the profile's PIN, then go on with what was pressed.
  const guard = (go: () => void) => {
    if (!adultLocked) return go()
    setPin('')
    setPinError('')
    setAskPin(() => go)
  }
  const checkPin = async () => {
    if (!askPin || !profile || pin.length !== 4) return
    if ((await pinHash(profile.uid, pin)) === profile.prefs.pin) {
      const go = askPin
      setAskPin(null)
      go()
    } else {
      setPin('')
      setPinError('PIN incorrecto.')
    }
  }

  // "Ver juntos": a new room for this movie, and straight into it (the code is shown there to share).
  const startParty = () => {
    if (!canParty()) {
      setPartyNote('Para ver juntos necesitas un perfil con correo. Créalo en Más → Mi perfil.')
      return
    }
    setPartyBusy(true)
    setPartyNote('')
    createParty(movie.id).then((r) => {
      setPartyBusy(false)
      if ('code' in r) onParty(r.code)
      else setPartyNote(r.error === 'auth' ? 'Tu sesión expiró: vuelve a entrar a tu perfil con tu correo.' : 'No se pudo crear la sala. Revisa tu conexión e inténtalo de nuevo.')
    })
  }

  const remove = (cid: number) =>
    deleteComment(cid).then((ok) => {
      if (ok) setInfo((cur) => (cur ? { ...cur, comments: cur.comments.filter((c) => c.cid !== cid) } : cur))
      requestAnimationFrame(focusFirst)
    })

  const card = (m: Movie, note?: string) => (
    <MovieCard key={m.id} movie={m} onOpen={onOpen} progress={progressMap[m.id]} seen={library.seen[m.id] > 0} note={note} current={m.id === movie.id} />
  )

  const comments = info?.comments ?? []
  const shownStars = hoverStars || info?.mine || 0

  return (
    <div ref={scrollRef} data-nav-scope className="fixed inset-0 z-40 overflow-y-auto bg-obsidian-950">
      {trailerOpen && movie.trailer && <Trailer id={movie.trailer} title={movie.title} onClose={closeTrailer} />}
      {askPin && (
        <div data-nav-scope className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-5 bg-black/95 p-6 text-center" role="dialog" aria-modal="true">
          <p className="text-2xl font-bold text-white">🔞 Película para mayores de 18</p>
          <p className="text-white/70">Escribe tu PIN para verla.</p>
          <PinPad value={pin} onChange={(v) => (setPin(v), setPinError(''))} onSubmit={checkPin} />
          {pinError && <p className="font-medium text-pulse-amber">{pinError}</p>}
          <div data-nav-group="pin-cancel">
            <button data-nav className="kp-btn kp-btn-sm" onClick={() => (setAskPin(null), requestAnimationFrame(focusFirst))}>
              Cancelar
            </button>
          </div>
        </div>
      )}
      <img src={movie.backdrop} alt="" className="fixed inset-0 h-full w-full scale-110 object-cover opacity-30 blur-md" />
      <div className="fixed inset-0 bg-gradient-to-t from-obsidian-950 via-obsidian-950/60 to-obsidian-950/30" />
      <div className="relative mx-auto flex min-h-[78vh] max-w-6xl flex-col gap-8 px-4 py-10 md:flex-row md:items-center md:px-12">
        <img src={movie.poster} alt="" className="mx-auto w-48 rounded-2xl shadow-2xl shadow-black md:mx-0 md:w-72" />
        <div className="flex-1 space-y-5">
          <h1 className="text-4xl font-black text-white md:text-6xl">{movie.title}</h1>
          <p className="text-white/70">
            {movie.year} · {formatDuration(movie.duration)} · {movie.rating}
            {info && info.n > 0 && (
              <span className="ml-3 inline-flex items-center gap-1 font-semibold text-amber-400">
                <StarIcon className="h-4 w-4" filled /> {info.avg.toFixed(1)}
                <span className="font-normal text-white/50">({info.n} {info.n === 1 ? 'calificación' : 'calificaciones'})</span>
              </span>
            )}
            {seen && <span className="ml-3 font-semibold text-pulse-cyan">✓ Ya la viste</span>}
          </p>
          <p className="max-w-2xl text-lg leading-relaxed text-white/90">{movie.synopsis}</p>
          {saved && (
            <div className="max-w-md space-y-1.5">
              <p className="text-sm font-medium text-pulse-cyan">
                En progreso: {formatTimeMMSS(saved.time)} / {formatTimeMMSS(saved.duration)}
              </p>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/20">
                <div
                  className="h-full bg-pulse-red"
                  style={{ width: `${Math.min(95, (saved.time / saved.duration) * 100)}%` }}
                />
              </div>
            </div>
          )}
          {invite && (
            <div data-nav-group="details-invite" className="flex max-w-2xl flex-wrap items-center gap-3 rounded-2xl bg-pulse-cyan/15 p-4 ring-1 ring-pulse-cyan/40">
              <span className="text-3xl">👥</span>
              <p className="min-w-0 flex-1 text-white">
                Te invitaron a ver esta película juntos · <span className="font-bold tracking-wider">Sala {showCode(invite)}</span>
              </p>
              <button data-nav data-nav-autofocus className="kp-btn kp-btn-primary" onClick={() => guard(() => onParty(invite))}>
                ▶ Unirme
              </button>
            </div>
          )}
          {/* Teléfono: dos columnas parejas, con Reproducir a todo lo ancho. Desde tablet, en fila. */}
          <div data-nav-group="details-play" className="grid grid-flow-row-dense grid-cols-2 gap-2.5 pt-2 sm:flex sm:flex-wrap sm:gap-3">
            <button data-nav data-nav-autofocus={!invite || undefined} className="kp-btn kp-btn-primary col-span-2" onClick={() => guard(() => onPlay())}>
              ▶ {saved ? `Continuar (${formatTimeMMSS(saved.time)})` : 'Reproducir'}
            </button>
            {saved && (
              <button data-nav className="kp-btn" onClick={() => guard(() => onPlay(true))}>
                ⟲ Desde el principio
              </button>
            )}
            {statsEnabled() && perms().parties && (
              <button data-nav className="kp-btn" onClick={() => guard(startParty)} disabled={partyBusy}>
                👥 {partyBusy ? 'Creando sala…' : 'Ver juntos'}
              </button>
            )}
            {movie.trailer && (
              <button data-nav className="kp-btn" onClick={() => setTrailerOpen(true)}>
                <FilmIcon /> Ver tráiler
              </button>
            )}
            {next && (
              <button data-nav className="kp-btn col-span-2 min-w-0 sm:max-w-md" onClick={() => onOpen(next)}>
                ⏭ <span className="truncate">Sigue: {next.title}</span>
              </button>
            )}
            {/* Si quedaría sola en su fila del teléfono, ocupa todo el ancho. */}
            <button data-nav className={`kp-btn ${[saved, statsEnabled(), movie.trailer].filter(Boolean).length % 2 === 0 ? 'col-span-2' : ''}`} onClick={onBack}>
              ← Volver
            </button>
          </div>
          {partyNote && <p className="text-sm font-medium text-pulse-amber">{partyNote}</p>}
          <div data-nav-group="details-more" className="flex flex-wrap gap-2 sm:gap-3">
            <button data-nav className={`kp-btn kp-btn-sm ${listed ? 'kp-btn-active' : ''}`} onClick={() => setInList(movie.id, !listed)} aria-pressed={listed}>
              {listed ? '★ En mi lista' : '☆ Mi lista'}
            </button>
            <button data-nav className={`kp-btn kp-btn-sm ${seen ? 'kp-btn-active' : ''}`} onClick={() => setSeen(movie.id, !seen)} aria-pressed={seen}>
              {seen ? '✓ Vista (quitar)' : 'Marcar como vista'}
            </button>
            {statsEnabled() && report !== 'sent' && (
              <button data-nav className={`kp-btn kp-btn-sm ${report === 'ask' ? 'kp-btn-active' : ''}`} onClick={() => setReport(report === 'ask' ? '' : 'ask')} aria-expanded={report === 'ask'}>
                ⚠ Reportar un problema
              </button>
            )}
          </div>
          {report === 'ask' && (
            <div data-nav-group="details-report" className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-white/70">¿Qué pasa con esta película?</span>
              {PROBLEMS.map(([kind, label]) => (
                <button
                  key={kind}
                  data-nav
                  className="kp-btn kp-btn-sm"
                  onClick={() => {
                    reportProblem(movie.id, kind)
                    setReport('sent')
                    // El botón pulsado desaparece; sin esto el control remoto se queda sin foco.
                    requestAnimationFrame(focusFirst)
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {report === 'sent' && <p className="text-sm font-medium text-pulse-cyan">Gracias, quedó reportada. La vamos a revisar.</p>}

          {social && info && (
            <div className="space-y-1">
              <div data-nav-group="details-rate" className="flex flex-wrap items-center gap-1" onMouseLeave={() => setHoverStars(0)}>
                <span className="mr-2 text-sm text-white/70">{info.mine ? 'Tu calificación:' : '¿Qué te pareció?'}</span>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    data-nav
                    className={`rounded-full p-1.5 transition focus-visible:scale-125 focus-visible:ring-4 focus-visible:ring-pulse-cyan ${n <= shownStars ? 'text-amber-400' : 'text-white/35'}`}
                    onClick={() => rate(n)}
                    onMouseEnter={() => setHoverStars(n)}
                    onFocus={() => setHoverStars(n)}
                    onBlur={() => setHoverStars(0)}
                    aria-label={`${n} ${n === 1 ? 'estrella' : 'estrellas'}: ${STAR_LABELS[n]}`}
                    aria-pressed={info.mine === n}
                  >
                    <StarIcon className="h-8 w-8 md:h-9 md:w-9" filled={n <= shownStars} />
                  </button>
                ))}
                {shownStars > 0 && (
                  <span className="ml-2 text-base text-white/85">
                    {STAR_FACES[shownStars]} {STAR_LABELS[shownStars]}
                  </span>
                )}
              </div>
              {info.mine > 0 && !hoverStars && <p className="text-xs text-white/40">Pulsa la misma estrella para quitar tu calificación.</p>}
            </div>
          )}
        </div>
      </div>

      <div className="relative space-y-8 pb-16">
        {saga && (
          <section>
            <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">Saga {saga.name}, en orden</h2>
            <Row group="details-saga">{saga.movies.map((m, i) => card(m, `${i + 1} de ${saga.movies.length} · ${m.year}`))}</Row>
          </section>
        )}
        {similar.length > 0 && (
          <section>
            <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">Parecidas a esta</h2>
            <Row group="details-similar">{similar.map((m) => card(m))}</Row>
          </section>
        )}

        {social && info && (
          <section className="mx-auto max-w-4xl space-y-4 px-4 md:px-12">
            <h2 className="text-xl font-bold text-white md:text-2xl">
              Comentarios {comments.length > 0 && <span className="text-white/50">({comments.length})</span>}
            </h2>
            <div data-nav-group="details-comment-form" className="kp-panel !gap-3 !p-4 md:!p-5">
              {profile ? (
                <p className="flex items-center gap-3 font-semibold text-white">
                  <img src={profileImage(profile)} alt="" className="h-9 w-9 rounded-full object-cover" />
                  {profile.name}
                </p>
              ) : (
                <input
                  data-nav
                  value={name}
                  maxLength={NAME_MAX}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Tu nombre"
                  aria-label="Tu nombre"
                  className="w-full rounded-xl bg-white/10 px-4 py-2.5 text-white placeholder-white/40 outline-none focus:ring-4 focus:ring-pulse-cyan md:w-72"
                />
              )}
              <textarea
                data-nav
                value={text}
                maxLength={COMMENT_MAX}
                rows={3}
                onChange={(e) => setText(e.target.value)}
                placeholder={`¿Qué te pareció ${movie.title}? Sin spoilers 😉`}
                aria-label="Tu comentario"
                className="w-full resize-none rounded-xl bg-white/10 px-4 py-3 text-white placeholder-white/40 outline-none focus:ring-4 focus:ring-pulse-cyan"
              />
              <div className="flex w-full flex-wrap items-center gap-3">
                <button data-nav className="kp-btn kp-btn-sm kp-btn-primary" onClick={send} disabled={sending || author.length < 2 || text.trim().length < 2}>
                  {sending ? 'Publicando…' : 'Publicar comentario'}
                </button>
                <span className="text-xs text-white/40">
                  {text.length}/{COMMENT_MAX} · Se publica al instante; los que tengan groserías no aparecen.
                </span>
              </div>
              {notice && <p className="text-sm font-medium text-pulse-cyan">{notice}</p>}
            </div>

            {comments.length === 0 ? (
              <p className="text-white/50">Nadie ha comentado todavía. ¡Sé el primero!</p>
            ) : (
              <ul className="space-y-3">
                {(showAll ? comments : comments.slice(0, COMMENTS_SHOWN)).map((c) => (
                  <li key={c.cid} data-nav-group={`comment-${c.cid}`} className="rounded-2xl bg-white/5 p-4">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {(c.photo || c.avatar) && <img src={c.photo ?? avatarUrl(c.avatar)} alt="" className="h-8 w-8 rounded-full object-cover" />}
                      <span className="font-semibold text-white">{c.name}</span>
                      {c.stars ? <Stars value={c.stars} /> : null}
                      <span className="text-xs text-white/40">
                        {timeAgo(c.created)}
                        {c.edited && ' · editado por el administrador'}
                      </span>
                      {c.mine && (
                        <button data-nav className="ml-auto rounded-full px-3 py-1 text-xs text-white/60 hover:bg-white/10 focus-visible:ring-4 focus-visible:ring-pulse-cyan" onClick={() => remove(c.cid)}>
                          Borrar mi comentario
                        </button>
                      )}
                    </div>
                    <p className="mt-2 whitespace-pre-line break-words text-white/85">{c.text}</p>
                  </li>
                ))}
              </ul>
            )}
            {comments.length > COMMENTS_SHOWN && !showAll && (
              <div data-nav-group="comments-more">
                <button data-nav className="kp-btn kp-btn-sm" onClick={() => setShowAll(true)}>
                  Ver los {comments.length} comentarios
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
