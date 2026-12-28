import { useEffect, useState } from 'react'
import { DONATE_URL } from '../lib/config'
import { focusFirst } from '../lib/spatial'
import { cachedProfile, perms } from '../lib/account'
import { profileImage } from './Profile'
import DeviceProfiles from './DeviceProfiles'
import { kidsMode } from '../lib/profiles'
import { sendSuggestion, statsEnabled, SUGGESTION_MAX } from '../lib/stats'
import { createSync, formatCode, joinSync, leaveSync, syncCode, syncEnabled, syncNow } from '../lib/sync'

// Where the creator is on social media (Instagram and TikTok use the same name).
const CREATOR_USER = 'criss._.paz'

// The two networks' marks, as their buttons; drawn simply in SVG so they need no download.
const InstagramLogo = () => (
  <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <rect x="3" y="3" width="18" height="18" rx="5" />
    <circle cx="12" cy="12" r="4" />
    <circle cx="17.5" cy="6.5" r="1.2" fill="currentColor" stroke="none" />
  </svg>
)

const TikTokLogo = () => (
  <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden>
    <path d="M14.5 3h2.6c.3 2 1.6 3.4 3.6 3.7v2.7c-1.4 0-2.7-.4-3.7-1.1v6.4a5.2 5.2 0 1 1-5.2-5.2c.3 0 .6 0 .9.1v2.8a2.5 2.5 0 1 0 1.8 2.4V3z" fill="#25F4EE" transform="translate(-0.8 0.6)" />
    <path d="M14.5 3h2.6c.3 2 1.6 3.4 3.6 3.7v2.7c-1.4 0-2.7-.4-3.7-1.1v6.4a5.2 5.2 0 1 1-5.2-5.2c.3 0 .6 0 .9.1v2.8a2.5 2.5 0 1 0 1.8 2.4V3z" fill="#FE2C55" transform="translate(0.8 -0.6)" />
    <path d="M14.5 3h2.6c.3 2 1.6 3.4 3.6 3.7v2.7c-1.4 0-2.7-.4-3.7-1.1v6.4a5.2 5.2 0 1 1-5.2-5.2c.3 0 .6 0 .9.1v2.8a2.5 2.5 0 1 0 1.8 2.4V3z" fill="#fff" />
  </svg>
)

export default function More({ onBack, onOpenProfile, onAddProfile }: { onBack: () => void; onOpenProfile: () => void; onAddProfile: () => void }) {
  const profile = cachedProfile()
  const [code, setCode] = useState(syncCode)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [idea, setIdea] = useState('')
  const [ideaState, setIdeaState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')

  const suggest = async () => {
    const text = idea.trim()
    if (text.length < 2 || ideaState === 'sending') return
    setIdeaState('sending')
    const ok = await sendSuggestion(text)
    setIdeaState(ok ? 'sent' : 'failed')
    if (ok) setIdea('')
  }

  useEffect(() => {
    focusFirst()
    const refresh = () => setCode(syncCode())
    window.addEventListener('kp-sync-updated', refresh)
    return () => window.removeEventListener('kp-sync-updated', refresh)
  }, [])

  const run = async (task: () => Promise<string>) => {
    setBusy(true)
    setMessage('')
    try {
      setMessage(await task())
    } catch {
      setMessage('No se pudo conectar con el servidor. Inténtalo de nuevo en un momento.')
    } finally {
      setBusy(false)
      // Los botones cambian al vincular o desvincular; el foco no debe quedarse en uno que ya no existe.
      requestAnimationFrame(focusFirst)
    }
  }

  const create = () =>
    run(async () => {
      await createSync()
      return 'Listo. Escribe este código en tus otros dispositivos.'
    })

  const join = () =>
    run(async () => {
      if (!(await joinSync(draft))) return 'Ese código no existe. Revísalo: son 8 letras y números.'
      setDraft('')
      return 'Dispositivo vinculado: tu progreso y tu lista ya están aquí.'
    })

  const refresh = () =>
    run(async () => {
      await syncNow()
      return syncCode() ? 'Sincronizado.' : 'El código ya no existe en el servidor. Crea uno nuevo.'
    })

  return (
    <div data-nav-scope className="fixed inset-0 z-40 overflow-y-auto bg-obsidian-950">
      <div className="mx-auto max-w-5xl px-4 py-10 md:px-12">
        <button data-nav data-nav-autofocus className="kp-btn mb-8" onClick={onBack}>
          ← Volver
        </button>
        <h1 className="mb-8 text-4xl font-black text-white md:text-5xl">Más</h1>

        <div className="grid gap-6 md:grid-cols-2">
          {!kidsMode() && <section data-nav-group="more-profile" className="kp-panel md:col-span-2 md:flex-row md:items-center">
            {profile && <img src={profileImage(profile)} alt="" className="h-16 w-16 shrink-0 rounded-full object-cover" />}
            <div className="flex-1">
              <h2 className="kp-panel-title">👤 Mi perfil</h2>
              <p className="text-white/70">
                {profile
                  ? `Hola, ${profile.name}. Cambia tu avatar o tu foto, tus géneros y películas favoritas, y los avisos por correo.`
                  : 'Crea tu perfil con tu correo: elige un avatar o sube tu foto, tus géneros y películas favoritas, y recibe avisos de estrenos y de las películas que pidas.'}
              </p>
            </div>
            <button data-nav className="kp-btn kp-btn-primary shrink-0" onClick={onOpenProfile}>
              {profile ? 'Editar mi perfil' : 'Crear mi perfil'}
            </button>
          </section>}

          <DeviceProfiles onAddProfile={onAddProfile} />

          {DONATE_URL && (
            <section className="kp-panel md:col-span-2">
              <h2 className="kp-panel-title">☕ ¿Te gusta KinoPulse? Invítame un café</h2>
              <p className="text-white/70">
                KinoPulse es gratis y no tiene anuncios. Si la disfrutas, puedes apoyarla con el monto que tú quieras por PayPal. Es totalmente opcional: la app
                funciona igual para todos.
              </p>
              <a data-nav className="kp-btn kp-btn-primary" href={DONATE_URL} target="_blank" rel="noopener noreferrer">
                Donar con PayPal
              </a>
              <p className="text-sm text-white/50">
                ¿Estás en la tele? Entra desde tu teléfono a <span className="break-all font-mono text-white/80">{DONATE_URL.replace(/^https?:\/\//, '')}</span>
              </p>
              <div className="mt-2 flex w-full flex-wrap items-center gap-4 border-t border-white/10 pt-4">
                <img src="./creador.jpg" alt="Foto de Criss Paz, creador de KinoPulse" className="h-14 w-14 shrink-0 rounded-full object-cover ring-2 ring-pulse-cyan ring-offset-2 ring-offset-obsidian-900" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-white">¿No puedes donar? ¡Sígueme! 💙</p>
                  <p className="text-sm text-white/60">También ayuda mucho: soy @{CREATOR_USER}, el creador de KinoPulse.</p>
                </div>
                <div className="flex flex-col gap-1.5">
                <div data-nav-group="socials" className="flex flex-wrap gap-2">
                  <a
                    data-nav
                    className="kp-btn kp-btn-sm text-white hover:brightness-110"
                    style={{ background: 'linear-gradient(45deg, #feda75, #fa7e1e 25%, #d62976 50%, #962fbf 75%, #4f5bd5)' }}
                    href={`https://www.instagram.com/${CREATOR_USER}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <InstagramLogo /> Instagram <span aria-hidden>↗</span>
                  </a>
                  <a
                    data-nav
                    className="kp-btn kp-btn-sm border border-white/20 bg-black text-white hover:bg-neutral-900"
                    href={`https://www.tiktok.com/@${CREATOR_USER}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <TikTokLogo /> TikTok <span aria-hidden>↗</span>
                  </a>
                </div>
                <p className="text-xs font-semibold text-white/60">☝️ Enlaces: toca para abrir mi perfil</p>
                </div>
              </div>
              <p className="text-sm text-white/50">
                Búscame como <span className="font-mono text-white/80">@{CREATOR_USER}</span> en Instagram o TikTok.
              </p>
            </section>
          )}

          {statsEnabled() && perms().requests && (
            <section className="kp-panel md:col-span-2">
              <h2 className="kp-panel-title">🎬 ¿Qué película quieres ver aquí?</h2>
              <p className="text-white/70">Escribe el nombre de la película (y el año, si lo sabes) que te gustaría que agreguemos. Leemos todas las sugerencias.</p>
              {/* Pedir películas es solo para perfiles con correo. */}
              {!profile && (
                <>
                  <p className="text-white/70">Para pedir películas necesitas tu perfil con correo (es gratis y toma un minuto). Te avisamos cuando la subamos.</p>
                  <button data-nav className="kp-btn kp-btn-primary" onClick={onOpenProfile}>
                    ✉ Entrar con mi correo
                  </button>
                </>
              )}
              {profile && (
              <form
                className="flex w-full flex-wrap items-center gap-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  suggest()
                }}
              >
                <label htmlFor="kp-suggest" className="sr-only">
                  Película que quieres que agreguemos
                </label>
                <input
                  id="kp-suggest"
                  data-nav
                  value={idea}
                  onChange={(e) => {
                    setIdea(e.target.value)
                    if (ideaState !== 'sending') setIdeaState('idle')
                  }}
                  placeholder="Ej.: Interestelar (2014)"
                  maxLength={SUGGESTION_MAX}
                  autoComplete="off"
                  className="min-w-0 flex-1 rounded-full bg-white/10 px-4 py-3 text-white placeholder-white/30 outline-none focus:ring-4 focus:ring-pulse-cyan"
                />
                <button data-nav type="submit" className="kp-btn kp-btn-primary" disabled={idea.trim().length < 2 || ideaState === 'sending'}>
                  {ideaState === 'sending' ? 'Enviando…' : 'Enviar sugerencia'}
                </button>
              </form>
              )}
              {ideaState === 'sent' && <p className="font-medium text-pulse-cyan">¡Gracias! Recibimos tu sugerencia. Puedes enviar otra cuando quieras.</p>}
              {ideaState === 'failed' && (
                <p className="text-pulse-amber">No se pudo enviar. Revisa tu conexión o inténtalo mañana (hay un límite de 5 sugerencias por día).</p>
              )}
            </section>
          )}

          {syncEnabled() && (
            <section className="kp-panel md:col-span-2">
              <h2 className="kp-panel-title">🔄 Sincronizar entre dispositivos</h2>
              <p className="text-white/70">
                Sigue en el teléfono la película que dejaste a medias en la tele. Se comparten «Continuar viendo», «Mi lista» y las películas vistas.
              </p>
              <p className="text-white/70">
                {cachedProfile()
                  ? '✅ Con tu perfil con correo se sincroniza solo: entra con el mismo correo en tus otros dispositivos. El código de abajo sirve para los que no tienen tu perfil.'
                  : 'Con un perfil con correo (Más → Mi perfil) se sincroniza solo. Sin correo: un dispositivo crea un código y los demás lo escriben.'}
              </p>
              {code ? (
                <>
                  <div className="w-full rounded-xl bg-black/50 p-4">
                    <p className="text-sm text-white/60">Código de este dispositivo</p>
                    <p className="font-mono text-4xl font-black tracking-widest text-pulse-cyan md:text-5xl">{formatCode(code)}</p>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <button data-nav className="kp-btn" onClick={refresh} disabled={busy}>
                      ⟳ Sincronizar ahora
                    </button>
                    <button
                      data-nav
                      className="kp-btn"
                      disabled={busy}
                      onClick={() => {
                        leaveSync()
                        setMessage('Este dispositivo ya no se sincroniza. Lo que tenía guardado se queda aquí.')
                        requestAnimationFrame(focusFirst)
                      }}
                    >
                      Desvincular este dispositivo
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <button data-nav className="kp-btn kp-btn-primary" onClick={create} disabled={busy}>
                    Crear un código
                  </button>
                  <form
                    className="flex w-full flex-wrap items-center gap-3"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (draft && !busy) join()
                    }}
                  >
                    <label htmlFor="kp-sync-code" className="text-white/70">
                      ¿Ya tienes uno?
                    </label>
                    <input
                      id="kp-sync-code"
                      data-nav
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder="ABCD-2345"
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      maxLength={12}
                      className="w-44 rounded-full bg-white/10 px-4 py-3 font-mono uppercase tracking-widest text-white placeholder-white/30 outline-none focus:ring-4 focus:ring-pulse-cyan"
                    />
                    <button data-nav type="submit" className="kp-btn" disabled={!draft || busy}>
                      Vincular
                    </button>
                  </form>
                </>
              )}
              {busy && <p className="text-white/50">Conectando…</p>}
              {message && !busy && <p className="font-medium text-pulse-cyan">{message}</p>}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
