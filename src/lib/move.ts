import { isNative } from './config'

// KinoPulse moved from kinopulse.vercel.app to kinopulse.net. A browser keeps what it saved (list,
// progress, profiles, colors) separately for each address, so moving would start them from zero.
// Instead the old address hands everything over inside the link's #fragment, which never reaches any
// server, and the new one puts it back before the app starts.
//
// The Android/TV app is left alone: it updates its APK and opens kinopulse.net by itself.

const OLD_HOST = 'kinopulse.vercel.app'
const NEW_ORIGIN = 'https://kinopulse.net'
const PARAM = '#kp-move='
// Big or easy to get again: not worth carrying in a link.
const SKIP = new Set(['kp_live_catalog_cache_v2', 'kp_background_photo', 'kp_top_v1', 'kp_ratings_v1'])

export const onOldAddress = () => !isNative() && window.location.hostname === OLD_HOST

export const installedApp = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true

const toBase64 = (s: string) => btoa(unescape(encodeURIComponent(s)))
const fromBase64 = (s: string) => decodeURIComponent(escape(atob(s)))

/** The new address, carrying this browser's KinoPulse data. */
export function moveUrl(): string {
  const data: Record<string, string> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith('kp_') && !SKIP.has(k)) data[k] = localStorage.getItem(k) ?? ''
    }
  } catch {
    // no storage: go anyway, empty-handed
  }
  return `${NEW_ORIGIN}/${PARAM}${encodeURIComponent(toBase64(JSON.stringify(data)))}`
}

/** On the new address: puts back what the old one sent. Runs before the app starts. */
export function receiveMove() {
  if (!window.location.hash.startsWith(PARAM)) return
  try {
    const data = JSON.parse(fromBase64(decodeURIComponent(window.location.hash.slice(PARAM.length)))) as Record<string, string>
    for (const [k, v] of Object.entries(data)) {
      // Only KinoPulse's own keys, and never over something this address already has.
      if (k.startsWith('kp_') && localStorage.getItem(k) === null) localStorage.setItem(k, v)
    }
  } catch {
    // a broken link: start fresh, nothing else to do
  }
  history.replaceState(null, '', window.location.pathname + window.location.search)
}
