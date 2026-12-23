import type { Episode, Movie, Season, Series } from '../types'
import { series } from './catalog'
import { cachedProfile } from './account'
import { getAllProgress, type WatchProgress } from './progress'

// Series are watched in the same player as movies: each episode becomes a Movie whose id says
// which one it is (kps_001_s01e03), so progress, "Continuar viendo" and stats work as they are.

const pad = (n: number) => String(n).padStart(2, '0')
export const episodeId = (s: Series, season: number, ep: number) => `${s.id}_s${pad(season)}e${pad(ep)}`
const EPISODE = /^(kps_\d+)_s(\d+)e(\d+)$/

export const isEpisodeId = (id: string) => EPISODE.test(id)
export const epLabel = (season: number, ep: number) => (season === 0 ? 'Especial' : `T${season}:E${ep}`)

// Season 0 holds the specials (as in TMDB): shown as "Especiales" and after the last season, so
// "siguiente episodio" goes on to them once the series is over.
export const seasonName = (n: number) => (n === 0 ? 'Especiales' : `Temporada ${n}`)
const seasonKey = (n: number) => (n === 0 ? Infinity : n)
export const bySeason = (a: Season, b: Season) => seasonKey(a.n) - seasonKey(b.n)

/** Series are for profiles signed in with an email. */
export const canWatchSeries = () => !!cachedProfile()

export function episodeMovie(s: Series, season: Season, ep: Episode): Movie {
  return {
    id: episodeId(s, season.n, ep.n),
    title: `${s.title} · ${epLabel(season.n, ep.n)} ${ep.title}`,
    year: s.year,
    duration: ep.duration,
    category: s.category,
    rating: s.rating,
    synopsis: ep.synopsis || s.synopsis,
    poster: s.poster,
    backdrop: s.backdrop,
    stream: ep.stream,
    type: ep.type,
    license: 'Private Stream',
    source: 'HuggingFace CDN',
    subtitles: ep.subtitles,
  }
}

/** The series and episode an id points to (ids from progress, rooms, stats). */
export function findEpisode(id: string): { series: Series; season: Season; ep: Episode } | null {
  const m = EPISODE.exec(id)
  if (!m) return null
  const s = series.find((x) => x.id === m[1])
  const season = s?.seasons.find((t) => t.n === Number(m[2]))
  const ep = season?.episodes.find((e) => e.n === Number(m[3]))
  return s && season && ep ? { series: s, season, ep } : null
}

/** Every episode in order: season by season. */
export const allEpisodes = (s: Series) =>
  [...s.seasons].sort(bySeason).flatMap((t) => [...t.episodes].sort((a, b) => a.n - b.n).map((ep) => ({ season: t, ep })))

export function nextEpisode(id: string): Movie | null {
  const at = findEpisode(id)
  if (!at) return null
  const list = allEpisodes(at.series)
  const i = list.findIndex((x) => x.season.n === at.season.n && x.ep.n === at.ep.n)
  const nx = list[i + 1]
  return nx ? episodeMovie(at.series, nx.season, nx.ep) : null
}

const started = (p?: WatchProgress) => !!p && p.time >= 15 && p.duration > 0
const finished = (p?: WatchProgress) => !!p && p.duration > 0 && (p.time === 0 || p.time / p.duration >= 0.95) && p.updatedAt > 0

/** Where to pick the series up: the last episode touched (or the one after it, if it was finished). */
export function resumePoint(s: Series): { season: Season; ep: Episode; progress?: WatchProgress; updatedAt: number } | null {
  const all = getAllProgress()
  const list = allEpisodes(s)
  let last: { i: number; p: WatchProgress } | null = null
  list.forEach((x, i) => {
    const p = all[episodeId(s, x.season.n, x.ep.n)]
    if (p && (!last || p.updatedAt > last.p.updatedAt)) last = { i, p }
  })
  if (!last) return null
  const { i, p } = last as { i: number; p: WatchProgress }
  if (started(p) && !finished(p)) return { ...list[i], progress: p, updatedAt: p.updatedAt }
  const nx = list[i + 1]
  return nx ? { ...nx, updatedAt: p.updatedAt } : null
}
