import { useEffect, useRef, useState } from 'react'
import { categories, movies } from '../lib/catalog'
import {
  cachedProfile,
  deleteAccount,
  logout,
  refreshProfile,
  requestCode,
  saveProfile,
  shrinkPhoto,
  verifyCode,
  type Profile as ProfileData,
} from '../lib/account'
import { AVATAR_FAMILIES, avatarUrl } from '../lib/avatars'
import { NAME_MAX } from '../lib/social'
import { focusFirst } from '../lib/spatial'

export const profileImage = (p: { photo: string | null; avatar: string }) => p.photo ?? avatarUrl(p.avatar)

const MAX_FAVORITES = 20

const CODE_ERRORS: Record<string, string> = {
  code: 'Ese código no es correcto.',
  expired: 'El código venció o no existe. Pide uno nuevo.',
  tries: 'Demasiados intentos. Pide un código nuevo.',
  network: 'No se pudo conectar. Revisa tu internet e inténtalo otra vez.',
}

const SEND_ERRORS: Record<string, string> = {
  email: 'Ese correo no parece válido. Revísalo.',
  limit: 'Pediste muchos códigos seguidos. Espera un rato y vuelve a intentarlo.',
  mail: 'Los correos de KinoPulse todavía no están activos. Inténtalo más tarde.',
  network: 'No se pudo conectar. Revisa tu internet e inténtalo otra vez.',
}

function SignIn() {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const send = async () => {
    if (busy) return
    setBusy(true)
    setMessage('')
    const r = await requestCode(email.trim())
    setBusy(false)
    if (r === 'sent') {
      setStep('code')
      setMessage(`Te enviamos un código de 6 números a ${email.trim()}. Revisa también la carpeta de spam.`)
      requestAnimationFrame(focusFirst)
    } else setMessage(SEND_ERRORS[r])
  }

  const confirm = async () => {
    if (busy || code.replace(/\D/g, '').length !== 6) return
    setBusy(true)
    const r = await verifyCode(email.trim(), code)
    setBusy(false)
    if ('error' in r) setMessage(`${CODE_ERRORS[r.error] ?? CODE_ERRORS.code}${r.left != null && r.error === 'code' ? ` Te quedan ${r.left} intentos.` : ''}`)
  }

  return (
    <section className="kp-panel max-w-xl">
      <h2 className="kp-panel-title">Crea tu perfil</h2>
      <p className="text-white/70">
        Con tu perfil eliges tu avatar o tu foto, tus géneros y películas favoritas, y te avisamos por correo cuando llegue la película que pediste o haya
        estrenos. Solo necesitas confirmar tu correo con un código.
      </p>
      {step === 'email' ? (
        <div data-nav-group="signin" className="flex w-full flex-wrap gap-3">
          <input
            data-nav
            type="email"
            inputMode="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
            placeholder="tucorreo@gmail.com"
            aria-label="Tu correo"
            className="min-w-0 flex-1 basis-64 rounded-full bg-white/10 px-5 py-3 text-white placeholder-white/40 outline-none focus:ring-4 focus:ring-pulse-cyan"
          />
          <button data-nav className="kp-btn kp-btn-primary" onClick={send} disabled={busy || !email.includes('@')}>
            {busy ? 'Enviando…' : 'Enviarme el código'}
          </button>
        </div>
      ) : (
        <div data-nav-group="signin-code" className="flex w-full flex-wrap gap-3">
          <input
            data-nav
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => e.key === 'Enter' && confirm()}
            placeholder="123456"
            aria-label="Código de 6 números"
            className="w-40 rounded-full bg-white/10 px-5 py-3 text-center text-2xl font-bold tracking-[0.4em] text-white placeholder-white/30 outline-none focus:ring-4 focus:ring-pulse-cyan"
          />
          <button data-nav className="kp-btn kp-btn-primary" onClick={confirm} disabled={busy || code.length !== 6}>
            {busy ? 'Comprobando…' : 'Confirmar'}
          </button>
          <button data-nav className="kp-btn kp-btn-sm" onClick={() => (setStep('email'), setCode(''), setMessage(''))}>
            Cambiar correo
          </button>
          <button data-nav className="kp-btn kp-btn-sm" onClick={send} disabled={busy}>
            Reenviar código
          </button>
        </div>
      )}
      {message && <p className="text-sm font-medium text-pulse-cyan">{message}</p>}
      <p className="text-xs text-white/40">
        Tu correo solo se usa para entrar y para los avisos que elijas; nunca se muestra a nadie ni se comparte. Puedes darte de baja desde cualquier correo
        o borrar tu perfil cuando quieras.
      </p>
    </section>
  )
}

function Editor({ profile }: { profile: ProfileData }) {
  const [name, setName] = useState(profile.name)
  const [avatar, setAvatar] = useState(profile.avatar)
  // undefined: sin cambios; null: quitarla; string: la nueva.
  const [photo, setPhoto] = useState<string | null | undefined>(undefined)
  const [genres, setGenres] = useState(profile.genres)
  const [favorites, setFavorites] = useState(profile.favorites)
  const [notify, setNotify] = useState(profile.notify)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const shownPhoto = photo === undefined ? profile.photo : photo
  const preview = shownPhoto ?? avatarUrl(avatar)

  const pickPhoto = async (file?: File) => {
    if (!file) return
    try {
      setPhoto(await shrinkPhoto(file))
      setMessage('')
    } catch {
      setMessage('No se pudo abrir esa imagen. Prueba con otra (JPG o PNG).')
    }
  }

  const save = async () => {
    if (busy) return
    setBusy(true)
    setMessage('')
    const r = await saveProfile({ name: name.trim(), avatar, genres, favorites, notify, ...(photo !== undefined ? { photo } : {}) })
    setBusy(false)
    if (r.ok) {
      setPhoto(undefined)
      setMessage('¡Perfil guardado!')
    } else if (r.blocked) setMessage(`Ese nombre tiene palabras no permitidas (${r.blocked.join(', ')}). Elige otro.`)
    else if (r.error === 'name') setMessage('Escribe un nombre de al menos 2 letras.')
    else if (r.error === 'photo') setMessage('La foto es demasiado grande. Prueba con otra.')
    else setMessage('No se pudo guardar. Revisa tu conexión e inténtalo de nuevo.')
  }

  const toggle = <T,>(list: T[], item: T, max = Infinity) => (list.includes(item) ? list.filter((x) => x !== item) : list.length < max ? [...list, item] : list)

  const q = query.trim().toLowerCase()
  const results = q.length >= 2 ? movies.filter((m) => m.title.toLowerCase().includes(q) && !favorites.includes(m.id)).slice(0, 8) : []
  const favoriteMovies = favorites.map((id) => movies.find((m) => m.id === id)).filter((m) => !!m)

  return (
    <div className="space-y-6">
      <section className="kp-panel md:flex-row md:items-center">
        <img src={preview} alt="" className="h-28 w-28 shrink-0 rounded-full object-cover ring-4 ring-pulse-cyan/60" />
        <div className="w-full space-y-2">
          <label htmlFor="kp-profile-name" className="text-sm text-white/60">
            Tu nombre (así aparece en tus comentarios)
          </label>
          <div data-nav-group="profile-name">
            <input
              id="kp-profile-name"
              data-nav
              value={name}
              maxLength={NAME_MAX}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-full bg-white/10 px-5 py-3 text-lg font-semibold text-white outline-none focus:ring-4 focus:ring-pulse-cyan md:w-96"
            />
          </div>
          <p className="text-sm text-white/40">{profile.email}</p>
        </div>
      </section>

      <section className="kp-panel">
        <h2 className="kp-panel-title">Tu avatar</h2>
        <div data-nav-group="profile-photo" className="flex flex-wrap items-center gap-3">
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => pickPhoto(e.target.files?.[0])} />
          <button data-nav className={`kp-btn kp-btn-sm ${shownPhoto ? 'kp-btn-active' : ''}`} onClick={() => fileRef.current?.click()}>
            📷 {shownPhoto ? 'Cambiar mi foto' : 'Subir mi foto'}
          </button>
          {shownPhoto && (
            <button data-nav className="kp-btn kp-btn-sm" onClick={() => setPhoto(null)}>
              Quitar foto y usar un avatar
            </button>
          )}
        </div>
        {AVATAR_FAMILIES.map(([family, list]) => (
          <div key={family} className="w-full">
            <p className="mb-2 text-sm font-semibold text-white/60">{family}</p>
            <div data-nav-group={`avatars-${family}`} className="flex flex-wrap gap-2">
              {list.map(([id, label]) => {
                const on = !shownPhoto && avatar === id
                return (
                  <button
                    key={id}
                    data-nav
                    title={label}
                    aria-label={label}
                    aria-pressed={on}
                    onClick={() => {
                      setAvatar(id)
                      if (shownPhoto) setPhoto(null)
                    }}
                    className={`rounded-2xl p-0.5 transition focus-visible:scale-110 focus-visible:ring-4 focus-visible:ring-pulse-cyan ${on ? 'ring-4 ring-pulse-red' : ''}`}
                  >
                    <img src={avatarUrl(id)} alt="" className="h-14 w-14 rounded-xl md:h-16 md:w-16" />
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </section>

      <section className="kp-panel">
        <h2 className="kp-panel-title">Tus géneros favoritos</h2>
        <p className="text-sm text-white/60">El destacado del inicio te muestra más de estos.</p>
        <div data-nav-group="profile-genres" className="flex flex-wrap gap-2">
          {categories.map((c) => (
            <button
              key={c.id}
              data-nav
              aria-pressed={genres.includes(c.id)}
              className={`kp-btn kp-btn-sm ${genres.includes(c.id) ? 'kp-btn-active' : ''}`}
              onClick={() => setGenres(toggle(genres, c.id))}
            >
              {genres.includes(c.id) && '✓ '}
              {c.name}
            </button>
          ))}
        </div>
      </section>

      <section className="kp-panel">
        <h2 className="kp-panel-title">Tus películas favoritas ({favorites.length}/{MAX_FAVORITES})</h2>
        {favoriteMovies.length > 0 && (
          <div data-nav-group="profile-favorites" className="flex flex-wrap gap-2">
            {favoriteMovies.map((m) => (
              <button key={m.id} data-nav className="kp-btn kp-btn-sm kp-btn-active" onClick={() => setFavorites(favorites.filter((x) => x !== m.id))} aria-label={`Quitar ${m.title}`}>
                {m.title} ✕
              </button>
            ))}
          </div>
        )}
        <div data-nav-group="profile-fav-search" className="w-full">
          <input
            data-nav
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Busca una película para agregarla…"
            aria-label="Buscar película favorita"
            className="w-full rounded-full bg-white/10 px-5 py-3 text-white placeholder-white/40 outline-none focus:ring-4 focus:ring-pulse-cyan md:w-96"
          />
        </div>
        {results.length > 0 && (
          <div data-nav-group="profile-fav-results" className="flex flex-wrap gap-2">
            {results.map((m) => (
              <button
                key={m.id}
                data-nav
                className="kp-btn kp-btn-sm"
                disabled={favorites.length >= MAX_FAVORITES}
                onClick={() => {
                  setFavorites(toggle(favorites, m.id, MAX_FAVORITES))
                  setQuery('')
                }}
              >
                + {m.title} ({m.year})
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="kp-panel">
        <h2 className="kp-panel-title">Avisos por correo</h2>
        <div data-nav-group="profile-notify" className="flex flex-col gap-2">
          {(
            [
              ['requests', '🎬 Cuando agreguemos una película que pediste'],
              ['new', '🍿 Estrenos recién llegados'],
              ['weekly', '📬 Resumen semanal de lo nuevo (los viernes)'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              data-nav
              aria-pressed={notify[key]}
              className={`kp-btn kp-btn-sm justify-start ${notify[key] ? 'kp-btn-active' : ''}`}
              onClick={() => setNotify({ ...notify, [key]: !notify[key] })}
            >
              {notify[key] ? '✓' : '○'} {label}
            </button>
          ))}
        </div>
      </section>

      <div data-nav-group="profile-actions" className="flex flex-wrap items-center gap-3">
        <button data-nav className="kp-btn kp-btn-primary" onClick={save} disabled={busy}>
          {busy ? 'Guardando…' : 'Guardar perfil'}
        </button>
        <button data-nav className="kp-btn kp-btn-sm" onClick={() => logout()}>
          Cerrar sesión en este dispositivo
        </button>
        {!confirmDelete ? (
          <button data-nav className="kp-btn kp-btn-sm" onClick={() => setConfirmDelete(true)}>
            Borrar mi perfil
          </button>
        ) : (
          <>
            <span className="text-sm text-pulse-amber">Se borran tu perfil, tu correo y tus avisos. ¿Seguro?</span>
            <button data-nav className="kp-btn kp-btn-sm kp-btn-primary" onClick={() => deleteAccount().then((ok) => !ok && setMessage('No se pudo borrar. Inténtalo de nuevo.'))}>
              Sí, borrarlo
            </button>
            <button data-nav className="kp-btn kp-btn-sm" onClick={() => setConfirmDelete(false)}>
              Cancelar
            </button>
          </>
        )}
      </div>
      {message && <p className="font-medium text-pulse-cyan">{message}</p>}
    </div>
  )
}

export default function Profile({ onBack }: { onBack: () => void }) {
  const [profile, setProfile] = useState(cachedProfile)

  useEffect(() => {
    focusFirst()
    refreshProfile()
    const update = () => {
      setProfile(cachedProfile())
      requestAnimationFrame(focusFirst)
    }
    window.addEventListener('kp-account-updated', update)
    return () => window.removeEventListener('kp-account-updated', update)
  }, [])

  return (
    <div data-nav-scope className="fixed inset-0 z-40 overflow-y-auto bg-obsidian-950">
      <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 md:px-12">
        <div data-nav-group="profile-top" className="flex items-center gap-4">
          <button data-nav data-nav-autofocus className="kp-btn kp-btn-sm" onClick={onBack}>
            ← Volver
          </button>
          <h1 className="text-3xl font-black text-white md:text-4xl">Mi perfil</h1>
        </div>
        {profile ? <Editor key={profile.uid} profile={profile} /> : <SignIn />}
      </div>
    </div>
  )
}
