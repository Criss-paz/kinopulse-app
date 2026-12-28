import { App } from '@capacitor/app'
import { STATS_URL, isNative } from './config'
import type { CommentsData } from '../components/AdminComments'
import { authHeader } from './account'

// Anonymous usage stats (worker/stats/stats-worker.js). The id is a random UUID made up on first
// launch: it tells installs apart, nothing else. With STATS_URL empty, none of this does anything.

const ID_KEY = 'kp_device_id'
const PING_MS = 60 * 1000
// A movie counts as played once it has been on screen this long, not when the player merely opens.
export const PLAY_AFTER_MS = 60 * 1000

export type Platform = 'tv' | 'android' | 'pwa' | 'web'

export interface Stats {
  at: number
  devices: number
  online: number
  watching: number
  new_today: number
  active_today: number
  active_7d: number
  active_30d: number
  plays_today: number
  plays_total: number
  platforms: { platform: Platform; devices: number; online: number }[]
  versions: { version: string; devices: number }[]
  watchingNow: { movie: string; devices: number }[]
  days: { day: string; devices: number }[]
  topWeek: { movie: string; plays: number }[]
  topAll: { movie: string; plays: number }[]
  /** Missing until the worker is redeployed with the reports table. */
  problems?: { movie: string; kind: ReportKind; platform: Platform; n: number }[]
  /** The fields below are missing until the worker is redeployed with date ranges. */
  from?: string
  to?: string
  today?: string
  /** Oldest day with any data, and the first one with device and browser detail. */
  firstDay?: string | null
  detailSince?: string | null
  live?: { online: number; watching: number; byKind: { kind: DeviceKind; n: number }[]; watchingNow: { movie: string; devices: number }[] }
  installs?: { total: number; active: number; byKind: { kind: DeviceKind; total: number; active: number }[] }
  range?: {
    users: number
    new_devices: number
    plays: number
    devices_total: number
    plays_total: number
    days: { day: string; users: number; new: number; plays: number }[]
    byKind: { kind: DeviceKind; users: number }[]
    byBrowser: { browser: string; users: number }[]
    top: { movie: string; plays: number }[]
    problems: { movie: string; kind: ReportKind; platform: Platform; n: number }[]
  }
  /** Movies viewers asked for, newest first, still not marked as handled. */
  /** email and name only when it was sent from a signed-in profile. */
  suggestions?: { sid: number; text: string; created: number; notify?: number; email?: string | null; name?: string | null }[]
  /** Ver juntos: rooms in use now, per day of the range, and the latest ones. Missing on older workers. */
  parties?: {
    live: { code: string; movie: string; members: number; peak: number; created: number; host: string | null }[]
    perDay: { day: string; rooms: number; together: number; people: number }[]
    recent: { code: string; movie: string; peak: number; created: number; seconds: number; live: number; host: string | null }[]
  } | null
  /** Comment moderation; missing until the worker is redeployed with comments. */
  comments?: CommentsData
  /** Emails that asked for a code: verified_at is null for the ones never confirmed; name is null once the profile was deleted. */
  emails?: {
    email: string
    first_requested: number
    verified_at: number | null
    name: string | null
    created: number | null
    n_requests: number | null
    n_weekly: number | null
    n_new: number | null
    sessions: number | null
  }[]
}

export type DeviceKind = 'tv' | 'phone' | 'tablet' | 'pc'

// err_* are sent by the player on its own when a movie fails; the rest are picked by the viewer.
export type ReportKind = 'err_network' | 'err_decode' | 'err_format' | 'no_carga' | 'tirones' | 'audio' | 'subtitulos' | 'otro'

export const statsEnabled = () => STATS_URL !== ''

export const endpoint = (path: string) => `${STATS_URL.replace(/\/$/, '')}${path}`

function uuid(): string {
  if (crypto.randomUUID) return crypto.randomUUID()
  // Old TV WebViews lack randomUUID.
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export function deviceId(): string {
  try {
    let id = localStorage.getItem(ID_KEY)
    if (!id) {
      id = uuid()
      localStorage.setItem(ID_KEY, id)
    }
    return id
  } catch {
    // No storage: still counted as online, just as a new device each launch.
    return (sessionId ??= uuid())
  }
}
let sessionId: string | undefined

export function platform(): Platform {
  // Many TV WebViews don't say "TV" in the user agent, but no TV has a touch screen and every phone does.
  if (isNative()) return /\bTV\b|AFT|BRAVIA|SHIELD|Chromecast/i.test(navigator.userAgent) || navigator.maxTouchPoints === 0 ? 'tv' : 'android'
  return window.matchMedia('(display-mode: standalone)').matches ? 'pwa' : 'web'
}

let version = 'web'
let watching: string | null = null

function post(path: string, body: object) {
  // text/plain keeps this a "simple" request, so there is no CORS preflight per heartbeat.
  fetch(endpoint(path), { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain' }, keepalive: true }).catch(() => undefined)
}

function ping(force?: unknown) {
  if (force !== true && document.visibilityState !== 'visible') return
  post('/ping', { id: deviceId(), platform: platform(), version, watching })
}

export function startHeartbeat(): () => void {
  if (!statsEnabled()) return () => undefined
  let timer = 0
  const begin = () => {
    ping()
    timer = window.setInterval(ping, PING_MS)
  }
  if (isNative()) {
    App.getInfo()
      .then((info) => (version = info.version))
      .catch(() => undefined)
      .then(begin)
  } else begin()
  document.addEventListener('visibilitychange', ping)
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', ping)
  }
}

// Called by the player: the movie playing right now, or null when it is paused, finished or closed.
// Sent at once even with the app in the background, so a paused movie stops counting straight away.
export function setWatching(movieId: string | null) {
  if (!statsEnabled() || watching === movieId) return
  watching = movieId
  ping(true)
}

export function trackPlay(movieId: string) {
  if (statsEnabled()) post('/play', { id: deviceId(), movie: movieId })
}

export function reportProblem(movieId: string, kind: ReportKind) {
  if (statsEnabled()) post('/report', { id: deviceId(), movie: movieId, kind, platform: platform() })
}

const TOP_KEY = 'kp_top_v1'
const TOP_MAX_AGE_MS = 3 * 60 * 60 * 1000

// Ids of the most watched movies, newest answer first from this device's cache. Empty if the
// server has nothing (or is an older version without this list): the row just doesn't show.
export function cachedTop(): string[] {
  try {
    return (JSON.parse(localStorage.getItem(TOP_KEY) || '{}') as { ids?: string[] }).ids ?? []
  } catch {
    return []
  }
}

export async function refreshTop(): Promise<void> {
  if (!statsEnabled()) return
  try {
    const cached = JSON.parse(localStorage.getItem(TOP_KEY) || '{}') as { at?: number }
    if (cached.at && Date.now() - cached.at < TOP_MAX_AGE_MS) return
    const res = await fetch(endpoint('/top'))
    if (!res.ok) return
    const ids = (await res.json()) as string[]
    if (!Array.isArray(ids)) return
    localStorage.setItem(TOP_KEY, JSON.stringify({ at: Date.now(), ids }))
    window.dispatchEvent(new Event('kp-top-updated'))
  } catch {
    // offline or no storage: keep whatever was cached
  }
}

export class StatsError extends Error {
  constructor(public status: number) {
    super(`stats ${status}`)
  }
}

// from and to are YYYY-MM-DD, both included; without them the server answers for the last 7 days.
export async function fetchStats(password: string, from?: string, to?: string): Promise<Stats> {
  const query = from && to ? `?from=${from}&to=${to}` : ''
  const res = await fetch(endpoint(`/stats${query}`), { headers: { Authorization: `Bearer ${password}` }, cache: 'no-store' })
  if (!res.ok) throw new StatsError(res.status)
  return (await res.json()) as Stats
}

export const SUGGESTION_MAX = 200

// A movie the viewer would like added. Resolves to false when the server turns it down (too many
// from this device today) or can't be reached.
export async function sendSuggestion(text: string): Promise<boolean> {
  if (!statsEnabled()) return false
  try {
    const res = await fetch(endpoint('/suggest'), {
      method: 'POST',
      body: JSON.stringify({ id: deviceId(), text: text.slice(0, SUGGESTION_MAX) }),
      headers: { 'Content-Type': 'text/plain', ...authHeader() },
    })
    return res.ok
  } catch {
    return false
  }
}

export async function markSuggestionDone(password: string, sid: number): Promise<boolean> {
  const res = await fetch(endpoint('/suggest/done'), {
    method: 'POST',
    body: JSON.stringify({ sid }),
    headers: { Authorization: `Bearer ${password}`, 'Content-Type': 'text/plain' },
  })
  return res.ok
}
