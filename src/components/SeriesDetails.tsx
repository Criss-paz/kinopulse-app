import { useEffect, useRef, useState } from 'react'
import type { Movie, Series } from '../types'
import { formatDuration } from '../lib/catalog'
import { getAllProgress, formatTimeMMSS } from '../lib/progress'
import { focusFirst } from '../lib/spatial'
import { bySeason, canWatchSeries, epLabel, episodeId, episodeMovie, resumePoint, seasonName } from '../lib/series'
import { refreshProfile } from '../lib/account'

interface Props {
  series: Series
  onBack: () => void
  onPlay: (episode: Movie) => void
  /** Más → Mi perfil, to sign in with an email. */
  onSignIn: () => void
}

export default function SeriesDetails({ series: s, onBack, onPlay, onSignIn }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const seasons = [...s.seasons].filter((t) => t.episodes.length).sort(bySeason)
  const resume = resumePoint(s)
  const [seasonN, setSeasonN] = useState(resume?.season.n ?? seasons[0]?.n ?? 1)
  const season = seasons.find((t) => t.n === seasonN) ?? seasons[0]
  const progress = getAllProgress()
  const allowed = canWatchSeries()
  const total = seasons.reduce((n, t) => n + t.episodes.length, 0)
  const numbered = seasons.filter((t) => t.n > 0).length

  useEffect(() => {
    scrollRef.current?.scrollTo(0, 0)
    focusFirst()
  }, [s.id])

  // The session is checked with the server, not just read from this device: a profile only counts
  // if it signed in with the code sent to its email (a token the server doesn't know signs it out).
  const [, setChecked] = useState(0)
  useEffect(() => {
    const again = () => setChecked((n) => n + 1)
    window.addEventListener('kp-account-updated', again)
    refreshProfile()
    return () => window.removeEventListener('kp-account-updated', again)
  }, [])

  const first = seasons[0] && [...seasons[0].episodes].sort((a, b) => a.n - b.n)[0]
  const start = resume ?? (first ? { season: seasons[0], ep: first, progress: undefined } : null)

  return (
    <div ref={scrollRef} data-nav-scope className="fixed inset-0 z-40 overflow-y-auto bg-obsidian-950">
      <img src={s.backdrop} alt="" className="fixed inset-0 h-full w-full scale-110 object-cover opacity-30 blur-md" />
      <div className="fixed inset-0 bg-gradient-to-t from-obsidian-950 via-obsidian-950/60 to-obsidian-950/30" />
      <div className="relative mx-auto max-w-6xl px-4 py-8 md:px-12">
        <div data-nav-group="series-back">
          <button data-nav className="kp-btn" onClick={onBack}>
            ← Volver
          </button>
        </div>
        <div className="mt-6 flex flex-col gap-8 md:flex-row md:items-center">
          <img src={s.poster} alt="" className="mx-auto w-44 rounded-2xl shadow-2xl shadow-black md:mx-0 md:w-64" />
          <div className="flex-1 space-y-4">
            <p className="text-xs font-semibold uppercase tracking-[0.3em] text-pulse-cyan">📺 Serie</p>
            <h1 className="text-4xl font-black text-white md:text-6xl">{s.title}</h1>
            <p className="text-white/70">
              {s.year} · {numbered} {numbered === 1 ? 'temporada' : 'temporadas'} · {total} episodios · {s.rating}
            </p>
            <p className="max-w-2xl text-lg leading-relaxed text-white/90">{s.synopsis}</p>
            {allowed ? (
              start && (
                <div data-nav-group="series-play" className="flex flex-wrap gap-3 pt-2">
                  <button data-nav data-nav-autofocus className="kp-btn kp-btn-primary" onClick={() => onPlay(episodeMovie(s, start.season, start.ep))}>
                    ▶ {resume ? 'Continuar' : 'Ver'} {epLabel(start.season.n, start.ep.n)}
                    {start.progress ? ` · ${formatTimeMMSS(start.progress.time)}` : ''}
                  </button>
                </div>
              )
            ) : (
              <div data-nav-group="series-lock" className="max-w-xl space-y-3 rounded-2xl bg-pulse-cyan/10 p-5 ring-1 ring-pulse-cyan/40">
                <p className="text-lg font-bold text-white">🔒 Las series son para perfiles con correo</p>
                <p className="text-white/75">Crea tu perfil gratis con tu correo (toma un minuto) y desbloquea todas las series de KinoPulse. Además se guarda en todos tus dispositivos lo que vas viendo.</p>
                <button data-nav data-nav-autofocus className="kp-btn kp-btn-primary" onClick={onSignIn}>
                  ✉ Entrar con mi correo
                </button>
              </div>
            )}
          </div>
        </div>

        {seasons.length > 1 && (
          <div data-nav-group="series-seasons" className="mt-10 flex flex-wrap gap-2">
            {seasons.map((t) => (
              <button key={t.n} data-nav className={`kp-btn kp-btn-sm ${t.n === season?.n ? 'kp-btn-primary' : ''}`} onClick={() => setSeasonN(t.n)} aria-pressed={t.n === season?.n}>
                {seasonName(t.n)}
              </button>
            ))}
          </div>
        )}

        {season && (
          <section className="mt-6">
            <h2 className="mb-3 text-xl font-bold text-white md:text-2xl">{seasonName(season.n)}</h2>
            <div data-nav-group="series-episodes" className="flex flex-col gap-3">
              {[...season.episodes]
                .sort((a, b) => a.n - b.n)
                .map((ep) => {
                  const p = progress[episodeId(s, season.n, ep.n)]
                  const pct = p && p.duration > 0 ? (p.time === 0 && p.updatedAt ? 100 : Math.min(100, (p.time / p.duration) * 100)) : 0
                  return (
                    <button
                      key={ep.n}
                      data-nav
                      disabled={!allowed}
                      className={`kp-card flex items-center gap-4 rounded-xl bg-white/5 p-3 text-left ring-1 ring-white/10 transition hover:bg-white/10 ${allowed ? '' : 'opacity-60'}`}
                      onClick={() => allowed && onPlay(episodeMovie(s, season, ep))}
                      aria-label={`${epLabel(season.n, ep.n)} ${ep.title}`}
                    >
                      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-black/50 text-lg font-black text-pulse-cyan">{allowed ? ep.n : '🔒'}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-white">
                          {ep.n}. {ep.title}
                        </span>
                        <span className="block text-sm text-white/60">
                          {formatDuration(ep.duration)}
                          {pct >= 95 ? ' · ✓ Visto' : p && p.time >= 15 ? ` · Quedaste en ${formatTimeMMSS(p.time)}` : ''}
                        </span>
                        {ep.synopsis && <span className="mt-1 line-clamp-2 block text-sm text-white/50">{ep.synopsis}</span>}
                        {pct > 0 && pct < 95 && (
                          <span className="mt-2 block h-1 w-full overflow-hidden rounded-full bg-white/20">
                            <span className="block h-full bg-pulse-red" style={{ width: `${pct}%` }} />
                          </span>
                        )}
                      </span>
                      {allowed && <span className="text-2xl text-white/70">▶</span>}
                    </button>
                  )
                })}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
