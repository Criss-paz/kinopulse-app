import { deviceId, endpoint, platform, statsEnabled } from './stats'
import { getAppearance, setAppearance } from './appearance'
import { deviceProfiles, onAccountStored, removeProfile } from './profiles'

// The optional profile (worker/stats, /account). The session token lives on this device; the profile
// is cached next to it so the app can show the name and avatar without waiting for the server.

export interface Profile {
  uid: string
  email: string
  name: string
  avatar: string
  /** URL of the uploaded photo; null when the drawn avatar is used. */
  photo: string | null
  genres: string[]
  favorites: string[]
  notify: { requests: boolean; weekly: boolean; new: boolean }
  prefs: Prefs
  /** What the admin lets this profile use (older workers don't send it: everything). */
  perms?: Perms
}

export interface Perms {
  movies: boolean
  series: boolean
  /** Ver juntos: create and join rooms. */
  parties: boolean
  /** Name, avatar, photo and colors. */
  customize: boolean
  /** Ask for movies (Más → Pedir una película). */
  requests: boolean
}

const ALL_PERMS: Perms = { movies: true, series: true, parties: true, customize: true, requests: true }

export interface Prefs {
  accent: string
  background: string
  /** 'splash': a short "Bienvenido" on opening; 'screen': stays until they press Entrar. */
  welcome: 'splash' | 'screen'
  /** SHA-256 of "uid:PIN", or null without PIN. */
  pin: string | null
  /** +18 movies ask for the PIN before playing. */
  adultLock?: boolean
}

const TOKEN_KEY = 'kp_account_token'
const PROFILE_KEY = 'kp_account_profile'
export const PHOTO_SIZE = 256

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export const accountToken = () => read(TOKEN_KEY)

export function cachedProfile(): Profile | null {
  try {
    return accountToken() ? (JSON.parse(read(PROFILE_KEY) || 'null') as Profile | null) : null
  } catch {
    return null
  }
}

// A kids profile has no session of its own: it watches under the device's (first) signed-in account,
// whose limits and permissions it shares.
const ownerAccount = () => deviceProfiles().find((p) => p.kind === 'account' && p.token)

/** Someone signed in on this device: without it the app shows only the sign-in screen. */
export const signedInOnDevice = () => !!accountToken() || !!ownerAccount()

const ownerToken = () => accountToken() ?? ownerAccount()?.token ?? null

/** What the profile in use may do (a kids profile: what its device's account may). */
export function perms(): Perms {
  let p = cachedProfile()
  if (!p) {
    try {
      p = JSON.parse(ownerAccount()?.profile || 'null') as Profile | null
    } catch {
      p = null
    }
  }
  return { ...ALL_PERMS, ...p?.perms }
}

function store(token: string | null, profile: Profile | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
    if (profile) localStorage.setItem(PROFILE_KEY, JSON.stringify(profile))
    else localStorage.removeItem(PROFILE_KEY)
  } catch {
    // no storage: the session lasts until the app closes
  }
  onAccountStored(token, profile ? JSON.stringify(profile) : null)
  // The profile's colors follow it to every device where it signs in.
  const p = profile?.prefs
  if (p) {
    const now = getAppearance()
    if (p.accent !== now.accent || (p.background !== now.background && p.background !== 'foto')) {
      setAppearance({ accent: p.accent, background: p.background === 'foto' ? now.background : p.background })
    }
  }
  window.dispatchEvent(new Event('kp-account-updated'))
}

export const authHeader = (): Record<string, string> => {
  const t = accountToken()
  return t ? { Authorization: `Bearer ${t}` } : {}
}

async function call(path: string, body?: object, token = accountToken()): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(endpoint(path), {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'text/plain', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  })
  let data: Record<string, unknown> = {}
  try {
    data = (await res.json()) as Record<string, unknown>
  } catch {
    // 204 has no body
  }
  return { status: res.status, data }
}

// A function, not an alias: stats.ts and this module import each other, so statsEnabled may not exist yet here.
export const accountsEnabled = () => statsEnabled()

/** 'sent', or why not: 'email' (invalid), 'limit' (too many), 'mail' (mail not set up yet), 'network'. */
export async function requestCode(email: string): Promise<'sent' | 'email' | 'limit' | 'mail' | 'network'> {
  try {
    const { status } = await call('/account/code', { email })
    if (status === 200) return 'sent'
    if (status === 400) return 'email'
    if (status === 429) return 'limit'
    return 'mail'
  } catch {
    return 'network'
  }
}

/** How many devices may be signed in with one profile (the worker's MAX_DEVICES). */
export const MAX_DEVICES = 4

/**
 * The profile on success; otherwise 'code' (wrong, with tries left), 'expired', 'tries', 'disabled'
 * (the admin turned the profile off), 'devices' (already MAX_DEVICES signed in) or 'network'.
 */
export async function verifyCode(email: string, code: string): Promise<{ profile: Profile; created: boolean } | { error: string; left?: number }> {
  try {
    const { status, data } = await call('/account/verify', { email, code, device: deviceId(), platform: platform() })
    if (status === 200) {
      store(data.token as string, data.profile as Profile)
      return { profile: data.profile as Profile, created: !!data.created }
    }
    return { error: (data.error as string) || 'code', left: data.left as number | undefined }
  } catch {
    return { error: 'network' }
  }
}

// Brings the cached profile up to date; a token the server no longer knows signs this device out.
export async function refreshProfile(): Promise<void> {
  if (!accountToken()) {
    // A kids profile: check the account it watches under; if that session is gone, so is it.
    const owner = ownerAccount()
    if (!owner) return
    try {
      const { status } = await call('/account', undefined, owner.token)
      if (status === 401) removeProfile(owner.key)
    } catch {
      // offline: keep it
    }
    return
  }
  try {
    const { status, data } = await call('/account')
    if (status === 200) store(accountToken(), data.profile as Profile)
    else if (status === 401) store(null, null)
  } catch {
    // offline: keep the cached one
  }
}

export type ProfileChanges = Omit<Profile, 'uid' | 'email' | 'photo' | 'prefs'> & { photo?: string | null; prefs?: Prefs }

export const pinHash = async (uid: string, pin: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${uid}:${pin}`))), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

export async function saveProfile(changes: ProfileChanges): Promise<{ ok: true } | { ok: false; blocked?: string[]; error?: string }> {
  try {
    const { status, data } = await call('/account', changes)
    if (status === 200) {
      store(accountToken(), data.profile as Profile)
      return { ok: true }
    }
    if (status === 401) store(null, null)
    return { ok: false, blocked: data.blocked as string[] | undefined, error: data.error as string | undefined }
  } catch {
    return { ok: false, error: 'network' }
  }
}

export async function logout(): Promise<void> {
  await call('/account/logout', {}).catch(() => undefined)
  store(null, null)
}

/** How many players a profile may have open at once (the worker's MAX_SCREENS). */
export const MAX_SCREENS = 1

export type ScreenClaim = 'ok' | 'limit' | 'movies' | 'series' | 'signedOut'

/**
 * The player tells the server it is open with this movie (every minute) or closed (null).
 * 'limit' when the profile already has another player open; 'movies' / 'series' when the admin
 * left that out of the profile; 'signedOut' when the session no longer works (signed out from the
 * admin panel or the profile turned off). Offline or with an older worker the movie just plays: the
 * limit never stops anyone by mistake.
 */
export async function claimScreen(movieId: string | null): Promise<ScreenClaim> {
  const token = ownerToken()
  if (!accountsEnabled() || !token) return 'ok'
  try {
    const { status, data } = await call('/account/watch', { device: deviceId(), movie: movieId }, token)
    if (status === 409) return 'limit'
    if (status === 403 && (data.error === 'movies' || data.error === 'series')) return data.error
    if (status === 401) return 'signedOut'
    return 'ok'
  } catch {
    return 'ok'
  }
}

export async function deleteAccount(): Promise<boolean> {
  try {
    const { status } = await call('/account/delete', {})
    if (status === 204) store(null, null)
    return status === 204
  } catch {
    return false
  }
}

// A picked photo, cropped to a centered square and shrunk to a small JPEG (data URL).
export function shrinkPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const side = Math.min(img.width, img.height)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = PHOTO_SIZE
      canvas.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE)
      URL.revokeObjectURL(url)
      resolve(canvas.toDataURL('image/jpeg', 0.82))
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('imagen'))
    }
    img.src = url
  })
}
