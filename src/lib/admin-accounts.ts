import { endpoint } from './stats'
import type { Perms } from './account'

// The admin panel's "Cuentas": every profile, what it may use, and the devices signed in with it.
// The worker checks the admin password on each call (worker/stats, /admin/*).

export interface AdminSession {
  /** First characters of the session's hash: enough to sign out that one device. */
  sid: string
  /** "Celular · Chrome", "TV · App KinoPulse"…; null for sessions older than this list. */
  label: string | null
  created: number
  last: number | null
}

export interface AdminAccount {
  uid: string
  email: string
  name: string
  avatar: string
  created: number
  disabled: boolean
  perms: Perms
  lastSeen: number | null
  sessions: AdminSession[]
  /** What it is watching right now (movie or episode ids). */
  watching: string[]
}

async function send(password: string, path: string, body?: object): Promise<Response> {
  return fetch(endpoint(path), {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${password}`, 'Content-Type': 'text/plain' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  })
}

export async function fetchAccounts(password: string): Promise<{ accounts: AdminAccount[]; maxDevices: number }> {
  const res = await send(password, '/admin/accounts')
  if (!res.ok) throw new Error(`accounts ${res.status}`)
  return (await res.json()) as { accounts: AdminAccount[]; maxDevices: number }
}

export async function updateAccount(password: string, uid: string, change: { disabled?: boolean; perms?: Partial<Perms> }): Promise<boolean> {
  return (await send(password, '/admin/account', { uid, ...change }).catch(() => null))?.ok ?? false
}

/** Without sid: every device. */
export async function revokeSessions(password: string, uid: string, sid?: string): Promise<boolean> {
  return (await send(password, '/admin/session/revoke', sid ? { uid, sid } : { uid }).catch(() => null))?.ok ?? false
}
