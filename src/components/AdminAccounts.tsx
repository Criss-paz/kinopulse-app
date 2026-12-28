import { useEffect, useState } from 'react'
import { movies } from '../lib/catalog'
import { epLabel, findEpisode } from '../lib/series'
import { timeAgo } from '../lib/social'
import { avatarUrl } from '../lib/avatars'
import type { Perms } from '../lib/account'
import { fetchAccounts, revokeSessions, updateAccount, type AdminAccount } from '../lib/admin-accounts'

const PERM_LABEL: [keyof Perms, string][] = [
  ['movies', '🎬 Películas'],
  ['series', '📺 Series'],
  ['parties', '👥 Ver juntos'],
  ['customize', '🎨 Personalizar perfil'],
  ['requests', '📝 Pedir películas'],
]

function watchingTitle(id: string) {
  const ep = findEpisode(id)
  if (ep) return `${ep.series.title} ${epLabel(ep.season.n, ep.ep.n)}`
  return movies.find((m) => m.id === id)?.title ?? id
}

const ago = (ts: number | null) => (ts ? timeAgo(ts) : '—')

// The admin panel's "Cuentas": every profile with its devices, what it is watching, and buttons to
// turn it off, choose what it may use, or sign out one device or all of them. Loaded on opening and
// with "Actualizar" (not on a timer: each load reads the whole accounts table).
export default function AdminAccounts({ password }: { password: string }) {
  const [list, setList] = useState<AdminAccount[] | null>(null)
  const [maxDevices, setMaxDevices] = useState(4)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState('')
  const [failed, setFailed] = useState('')

  const load = async () => {
    setFailed('')
    try {
      const r = await fetchAccounts(password)
      setList(r.accounts)
      setMaxDevices(r.maxDevices)
    } catch {
      setFailed('No se pudieron cargar las cuentas. ¿Ya está publicado el worker nuevo?')
    }
  }
  useEffect(() => {
    load()
  }, [password])

  // Every change is applied on the server first and then reloaded, so the panel shows what really is.
  const act = async (key: string, run: () => Promise<boolean>) => {
    setBusy(key)
    setFailed('')
    const ok = await run()
    if (!ok) setFailed('No se pudo guardar el cambio. Inténtalo otra vez.')
    await load()
    setBusy('')
  }

  const q = query.trim().toLowerCase()
  const shown = (list ?? []).filter((a) => !q || a.email.includes(q) || a.name.toLowerCase().includes(q))
  const off = (list ?? []).filter((a) => a.disabled).length

  return (
    <section className="kp-panel mt-6">
      <h2 className="kp-panel-title">
        👤 Cuentas {list && `(${list.length} · ${off} desactivadas)`}
      </h2>
      <p className="text-sm text-white/50">
        Para entrar a la app hace falta una cuenta. Cada una puede tener la sesión abierta en {maxDevices} dispositivos como máximo y ver una sola cosa a
        la vez. Una cuenta desactivada no puede entrar ni ver nada hasta que la vuelvas a activar; sus sesiones se cierran solas en pocos minutos.
      </p>
      <div data-nav-group="admin-accounts-tools" className="flex w-full flex-wrap gap-3">
        <input
          data-nav
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por correo o nombre"
          aria-label="Buscar cuenta"
          className="min-w-0 flex-1 basis-64 rounded-full bg-white/10 px-5 py-2.5 text-white placeholder-white/40 outline-none focus:ring-4 focus:ring-pulse-cyan"
        />
        <button data-nav className="kp-btn kp-btn-sm" onClick={() => act('reload', async () => true)} disabled={!!busy}>
          ⟳ Actualizar
        </button>
      </div>
      {failed && <p className="text-sm font-medium text-pulse-red">{failed}</p>}
      {!list && !failed && <p className="text-white/50">Cargando cuentas…</p>}
      {list && shown.length === 0 && <p className="text-white/50">{q ? 'Ninguna cuenta coincide.' : 'Todavía no hay cuentas.'}</p>}
      <div className="w-full space-y-4">
        {shown.map((a) => (
          <div key={a.uid} className={`w-full rounded-2xl p-4 ${a.disabled ? 'bg-pulse-red/10 ring-1 ring-pulse-red/40' : 'bg-white/5'}`}>
            <div className="flex flex-wrap items-center gap-3">
              <img src={avatarUrl(a.avatar)} alt="" className="h-10 w-10 rounded-xl" />
              <div className="min-w-0 flex-1">
                <p className="break-all font-semibold text-white">{a.email}</p>
                <p className="text-sm text-white/60">
                  {a.name} · desde {new Date(a.created * 1000).toLocaleDateString()} · última vez {ago(a.lastSeen)}
                </p>
              </div>
              {a.disabled ? (
                <span className="rounded-full bg-pulse-red/20 px-3 py-1 text-xs font-bold text-pulse-red">Desactivada</span>
              ) : a.watching.length > 0 ? (
                <span className="rounded-full bg-pulse-cyan/20 px-3 py-1 text-xs font-bold text-pulse-cyan">▶ Viendo {a.watching.map(watchingTitle).join(', ')}</span>
              ) : null}
            </div>

            <div data-nav-group={`acc-${a.uid}`} className="mt-3 flex flex-wrap gap-2">
              <button
                data-nav
                className={`kp-btn kp-btn-sm ${a.disabled ? 'kp-btn-primary' : ''}`}
                disabled={!!busy}
                onClick={() => act(a.uid, () => updateAccount(password, a.uid, { disabled: !a.disabled }))}
              >
                {a.disabled ? '✅ Activar cuenta' : '⛔ Desactivar cuenta'}
              </button>
              {PERM_LABEL.map(([key, label]) => (
                <button
                  key={key}
                  data-nav
                  aria-pressed={a.perms[key]}
                  className={`kp-btn kp-btn-sm ${a.perms[key] ? 'kp-btn-active' : 'opacity-60 line-through'}`}
                  disabled={!!busy || a.disabled}
                  title={a.perms[key] ? 'Permitido: pulsa para quitarlo' : 'Quitado: pulsa para permitirlo'}
                  onClick={() => act(a.uid, () => updateAccount(password, a.uid, { perms: { [key]: !a.perms[key] } }))}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="mt-3 space-y-1 text-sm">
              <p className="font-semibold text-white/70">
                Dispositivos con sesión: {a.sessions.length}/{maxDevices}
              </p>
              {a.sessions.length === 0 && <p className="text-white/40">Ninguno.</p>}
              {a.sessions.map((s) => (
                <div key={s.sid} data-nav-group={`ses-${s.sid}`} className="flex flex-wrap items-center gap-3">
                  <span className="text-white/80">{s.label ?? 'Dispositivo (de antes de esta lista)'}</span>
                  <span className="text-white/40">
                    entró {ago(s.created)} · usado {ago(s.last)}
                  </span>
                  <button data-nav className="kp-btn kp-btn-sm" disabled={!!busy} onClick={() => act(a.uid, () => revokeSessions(password, a.uid, s.sid))}>
                    Cerrar sesión
                  </button>
                </div>
              ))}
              {a.sessions.length > 1 && (
                <div data-nav-group={`ses-all-${a.uid}`}>
                  <button data-nav className="kp-btn kp-btn-sm" disabled={!!busy} onClick={() => act(a.uid, () => revokeSessions(password, a.uid))}>
                    Cerrar sesión en todos
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
