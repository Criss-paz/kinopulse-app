import { deviceId, endpoint, statsEnabled } from './stats'
import { authHeader } from './account'

// Stars and comments (worker/stats). Anonymous like the rest: a rating belongs to this device's id,
// and a comment carries only the name the viewer typed.

export interface MovieComment {
  cid: number
  name: string
  text: string
  created: number
  edited: boolean
  /** Written from this device: it may delete it. */
  mine: boolean
  /** The stars its author gave the movie, if any. */
  stars: number | null
  /** Its author's profile picture: a drawn avatar's id, or a photo URL. Both null for comments without a profile. */
  avatar: string | null
  photo: string | null
}

export interface MovieInfo {
  avg: number
  n: number
  /** This device's stars, 0 if it hasn't rated it. */
  mine: number
  comments: MovieComment[]
}

export interface AdminComment {
  cid: number
  movie: string
  name: string
  text: string
  original: string | null
  created: number
  edited: number
  removed_by: string | null
  reason: string | null
  removed_at: number | null
  /** The author's profile, when they wrote it signed in. */
  uid: string | null
}

export const COMMENT_MAX = 500
export const NAME_MAX = 30
export const STAR_FACES = ['', '😖', '😕', '😐', '😊', '🤩']
export const STAR_LABELS = ['', 'Mala', 'Regular', 'Buena', 'Muy buena', '¡Excelente!']

const NAME_KEY = 'kp_comment_name'
const RATINGS_KEY = 'kp_ratings_v1'
const RATINGS_MAX_AGE_MS = 30 * 60 * 1000

export function savedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) || ''
  } catch {
    return ''
  }
}

function saveName(name: string) {
  try {
    localStorage.setItem(NAME_KEY, name)
  } catch {
    // no storage: it is asked again next time
  }
}

export async function fetchMovieInfo(movieId: string): Promise<MovieInfo | null> {
  if (!statsEnabled()) return null
  try {
    const res = await fetch(endpoint(`/movie?id=${encodeURIComponent(movieId)}&device=${deviceId()}`), { cache: 'no-store' })
    return res.ok ? ((await res.json()) as MovieInfo) : null
  } catch {
    return null
  }
}

function postJson(path: string, body: object, password?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'text/plain', ...(password ? { Authorization: `Bearer ${password}` } : authHeader()) }
  return fetch(endpoint(path), { method: 'POST', body: JSON.stringify(body), headers })
}

export async function rateMovie(movieId: string, stars: number): Promise<boolean> {
  try {
    const res = await postJson('/rate', { id: deviceId(), movie: movieId, stars })
    if (res.ok) {
      // The averages on the cards are cached for a while: the next look at them asks again.
      localStorage.removeItem(RATINGS_KEY)
      refreshRatings()
    }
    return res.ok
  } catch {
    return false
  }
}

export type CommentResult = { ok: true } | { ok: false; blocked?: string[]; limit?: boolean }

export async function postComment(movieId: string, name: string, text: string): Promise<CommentResult> {
  saveName(name)
  try {
    const res = await postJson('/comment', { id: deviceId(), movie: movieId, name: name.slice(0, NAME_MAX), text: text.slice(0, COMMENT_MAX) })
    if (res.status === 429) return { ok: false, limit: true }
    if (!res.ok) return { ok: false }
    const body = (await res.json()) as { cid?: number; blocked?: string[] }
    return body.blocked ? { ok: false, blocked: body.blocked } : { ok: true }
  } catch {
    return { ok: false }
  }
}

export async function deleteComment(cid: number): Promise<boolean> {
  try {
    return (await postJson('/comment/delete', { id: deviceId(), cid })).ok
  } catch {
    return false
  }
}

export async function moderateComment(
  password: string,
  cid: number,
  action: 'remove' | 'restore' | 'edit',
  extra: { text?: string; reason?: string } = {},
): Promise<boolean> {
  try {
    return (await postJson('/comment/moderate', { cid, action, ...extra }, password)).ok
  } catch {
    return false
  }
}

// Admin: take down the photo of the profile that wrote a comment (it goes back to its drawn avatar).
export async function removeProfilePhoto(password: string, uid: string): Promise<boolean> {
  try {
    return (await postJson('/account/photo/remove', { uid }, password)).ok
  } catch {
    return false
  }
}

// Average stars of every rated movie, from this device's cache; refreshed every half hour.
export function cachedRatings(): Record<string, { avg: number; n: number }> {
  try {
    return (JSON.parse(localStorage.getItem(RATINGS_KEY) || '{}') as { map?: Record<string, { avg: number; n: number }> }).map ?? {}
  } catch {
    return {}
  }
}

export async function refreshRatings(): Promise<void> {
  if (!statsEnabled()) return
  try {
    const cached = JSON.parse(localStorage.getItem(RATINGS_KEY) || '{}') as { at?: number }
    if (cached.at && Date.now() - cached.at < RATINGS_MAX_AGE_MS) return
    const res = await fetch(endpoint('/ratings'))
    if (!res.ok) return
    const rows = (await res.json()) as { movie: string; avg: number; n: number }[]
    if (!Array.isArray(rows)) return
    const map = Object.fromEntries(rows.map((r) => [r.movie, { avg: r.avg, n: r.n }]))
    localStorage.setItem(RATINGS_KEY, JSON.stringify({ at: Date.now(), map }))
    window.dispatchEvent(new Event('kp-ratings-updated'))
  } catch {
    // offline: keep the cached averages
  }
}

// Score for sorting by rating: a movie with a single 5 doesn't beat one with forty 4.8s. Each average
// is pulled toward 3.5 as if it had two extra middling votes.
export const ratingScore = (r?: { avg: number; n: number }) => (r ? (r.avg * r.n + 3.5 * 2) / (r.n + 2) : 0)

export function timeAgo(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts)
  if (s < 60) return 'hace un momento'
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`
  const d = Math.floor(s / 86400)
  if (d < 30) return d === 1 ? 'ayer' : `hace ${d} días`
  return new Date(ts * 1000).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' })
}
