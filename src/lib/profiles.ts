// The profiles kept on this device ("¿Quién está viendo?"). Each one has its own "Mi lista", progress
// and sync code: those are stored under keys with the profile's suffix (dataKey). The first profile
// keeps the plain keys, so what was on the device before profiles existed stays with it.
//
// Two kinds: an account (email-verified, see account.ts, whose session is kept here while another
// profile is in use) and a kids profile, local to the device, that only shows ATP movies.

export interface DeviceProfile {
  key: string
  kind: 'account' | 'kids'
  name: string
  avatar: string
  photo: string | null
  /** '' for the first profile (the device's original data), ':key' for the others. */
  data: string
  uid?: string
  token?: string
  /** The account's cached profile (JSON), put back in place when switching to it. */
  profile?: string
}

const LIST_KEY = 'kp_profiles_v1'
const ACTIVE_KEY = 'kp_active_profile'
// Same keys account.ts uses for the active session.
const TOKEN_KEY = 'kp_account_token'
const PROFILE_KEY = 'kp_account_profile'

const read = (k: string) => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const write = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k)
    else localStorage.setItem(k, v)
  } catch {
    // no storage: profiles last until the app closes
  }
}

function load(): DeviceProfile[] {
  try {
    const list = JSON.parse(read(LIST_KEY) || '[]') as DeviceProfile[]
    if (Array.isArray(list) && list.length) return list
  } catch {
    // start over below
  }
  // A device that signed in before profiles existed: that session is the first profile.
  const token = read(TOKEN_KEY)
  const raw = read(PROFILE_KEY)
  if (!token || !raw) return []
  try {
    const p = JSON.parse(raw) as { uid: string; name: string; avatar: string; photo: string | null }
    const first: DeviceProfile = { key: p.uid, kind: 'account', name: p.name, avatar: p.avatar, photo: p.photo, data: '', uid: p.uid, token, profile: raw }
    save([first], first.key)
    return [first]
  } catch {
    return []
  }
}

function save(list: DeviceProfile[], active?: string | null) {
  write(LIST_KEY, JSON.stringify(list))
  if (active !== undefined) write(ACTIVE_KEY, active)
}

export const deviceProfiles = (): DeviceProfile[] => load()

export function activeProfile(): DeviceProfile | null {
  const list = load()
  const key = read(ACTIVE_KEY)
  return list.find((p) => p.key === key) ?? list[0] ?? null
}

/** The storage key for this profile's own copy of some data (list, progress, sync code). */
export const dataKey = (base: string) => base + (activeProfile()?.data ?? '')

export const kidsMode = () => activeProfile()?.kind === 'kids'

const nextData = (list: DeviceProfile[], key: string) => (list.some((p) => p.data === '') ? `:${key}` : '')

/** Makes another profile the active one and restarts the app with its data. */
export function switchProfile(key: string) {
  const list = load()
  const p = list.find((x) => x.key === key)
  if (!p) return
  save(list, key)
  write(TOKEN_KEY, p.kind === 'account' ? p.token ?? null : null)
  write(PROFILE_KEY, p.kind === 'account' ? p.profile ?? null : null)
  try {
    // Already chosen: skip the picker and the quick splash, but a PIN still asks.
    sessionStorage.setItem('kp_picked', '1')
    sessionStorage.removeItem('kp_welcomed')
  } catch {
    // no storage: the picker shows again, nothing worse
  }
  window.location.reload()
}

export function addKidsProfile(name: string, avatar: string) {
  const list = load()
  const key = `kids${Date.now().toString(36)}`
  list.push({ key, kind: 'kids', name, avatar, photo: null, data: nextData(list, key) })
  save(list)
  window.dispatchEvent(new Event('kp-profiles-updated'))
}

/** Takes a profile off this device (the account itself is not deleted). */
export function removeProfile(key: string) {
  const list = load().filter((p) => p.key !== key)
  const wasActive = activeProfile()?.key === key
  save(list)
  if (wasActive) {
    if (list.length) switchProfile(list[0].key)
    else {
      save(list, null)
      write(TOKEN_KEY, null)
      write(PROFILE_KEY, null)
      window.location.reload()
    }
  } else window.dispatchEvent(new Event('kp-profiles-updated'))
}

/**
 * Called by account.ts whenever the active session changes: a sign-in adds or refreshes its profile
 * here; a sign-out (or a session the server no longer knows) takes it off the device.
 */
export function onAccountStored(token: string | null, profileJson: string | null) {
  const list = load()
  if (token && profileJson) {
    const p = JSON.parse(profileJson) as { uid: string; name: string; avatar: string; photo: string | null }
    const i = list.findIndex((x) => x.uid === p.uid)
    const entry: DeviceProfile = {
      ...(i >= 0 ? list[i] : { key: p.uid, kind: 'account' as const, data: nextData(list, p.uid) }),
      name: p.name,
      avatar: p.avatar,
      photo: p.photo,
      uid: p.uid,
      token,
      profile: profileJson,
    }
    if (i >= 0) list[i] = entry
    else list.push(entry)
    save(list, i >= 0 ? undefined : entry.key)
    return
  }
  const active = activeProfile()
  if (active?.kind === 'account') removeProfile(active.key)
}
