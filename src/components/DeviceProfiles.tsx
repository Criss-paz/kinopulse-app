import { useEffect, useState } from 'react'
import { activeProfile, addKidsProfile, deviceProfiles, removeProfile, switchProfile } from '../lib/profiles'
import { AVATAR_FAMILIES, avatarUrl } from '../lib/avatars'
import { NAME_MAX } from '../lib/social'
import { focusFirst } from '../lib/spatial'
import { deviceProfileImage } from './ProfilePicker'

// The kids picker shows the animals and the friendliest drawings only.
const KIDS_AVATARS = AVATAR_FAMILIES.flatMap(([, list]) => list).filter(([id]) =>
  ['perro', 'gato', 'conejo', 'hamster', 'panda', 'koala', 'pinguino', 'buho', 'capibara', 'rana', 'leon', 'tigre', 'dragon', 'slime', 'unicornio', 'robot', 'astronauta', 'fantasma'].includes(id),
)

// Más → "Perfiles de este dispositivo": change, add (another account or a kids profile) or remove.
export default function DeviceProfiles({ onAddProfile }: { onAddProfile: () => void }) {
  const [, setTick] = useState(0)
  const [kidsOpen, setKidsOpen] = useState(false)
  const [kidsName, setKidsName] = useState('')
  const [kidsAvatar, setKidsAvatar] = useState('panda')
  const [confirm, setConfirm] = useState('')

  useEffect(() => {
    const update = () => setTick((t) => t + 1)
    window.addEventListener('kp-profiles-updated', update)
    window.addEventListener('kp-account-updated', update)
    return () => {
      window.removeEventListener('kp-profiles-updated', update)
      window.removeEventListener('kp-account-updated', update)
    }
  }, [])

  const list = deviceProfiles()
  const active = activeProfile()
  const hasAccount = list.some((p) => p.kind === 'account')
  // A kids profile is added by a grown-up's profile, and the kids profile itself can't manage the others.
  if (!hasAccount || active?.kind === 'kids') {
    return active?.kind === 'kids' ? (
      <section data-nav-group="device-profiles" className="kp-panel md:col-span-2">
        <h2 className="kp-panel-title">👥 Perfiles</h2>
        <p className="text-white/70">Estás en el perfil infantil «{active.name}»: solo se ven películas para todo público.</p>
        <p className="text-sm text-white/50">Para cambiar de perfil, toca tu avatar arriba a la derecha.</p>
      </section>
    ) : null
  }

  const createKids = () => {
    const name = kidsName.trim()
    if (name.length < 2) return
    addKidsProfile(name.slice(0, NAME_MAX), kidsAvatar)
    setKidsOpen(false)
    setKidsName('')
    requestAnimationFrame(focusFirst)
  }

  return (
    <section className="kp-panel md:col-span-2">
      <h2 className="kp-panel-title">👥 Perfiles de este dispositivo</h2>
      <p className="text-white/70">Cada perfil tiene su propia lista, su progreso y su fondo. Al abrir la app se elige «¿Quién está viendo?».</p>
      <ul className="w-full divide-y divide-white/5">
        {list.map((p) => (
          // On a phone the buttons go under the name; side by side only where there is room.
          <li key={p.key} data-nav-group={`devprof-${p.key}`} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <img src={deviceProfileImage(p)} alt="" className="h-12 w-12 shrink-0 rounded-xl object-cover" />
              <div className="min-w-0">
                <p className="break-words font-semibold text-white">{p.name}</p>
                <div className="flex flex-wrap gap-2 text-xs">
                  {p.kind === 'kids' && <span className="rounded-full bg-pulse-cyan/20 px-2 py-0.5 text-pulse-cyan">Infantil</span>}
                  {p.key === active?.key && <span className="text-white/50">En uso</span>}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
            {p.key !== active?.key && (
              <button data-nav className="kp-btn kp-btn-sm" onClick={() => switchProfile(p.key)}>
                Usar este
              </button>
            )}
            {confirm === p.key ? (
              <>
                <button data-nav className="kp-btn kp-btn-sm kp-btn-primary" onClick={() => removeProfile(p.key)}>
                  Sí, quitarlo
                </button>
                <button data-nav className="kp-btn kp-btn-sm" onClick={() => setConfirm('')}>
                  Cancelar
                </button>
              </>
            ) : (
              <button data-nav className="kp-btn kp-btn-sm" onClick={() => setConfirm(p.key)}>
                Quitar de este dispositivo
              </button>
            )}
            </div>
          </li>
        ))}
      </ul>
      {confirm && <p className="text-sm text-pulse-amber">Se quita de este dispositivo con su lista y su progreso de aquí. Una cuenta con correo no se borra: puede volver a entrar.</p>}
      <div data-nav-group="devprof-add" className="flex flex-wrap gap-3">
        <button data-nav className="kp-btn kp-btn-sm" onClick={onAddProfile}>
          ＋ Agregar otro perfil (con correo)
        </button>
        <button data-nav className={`kp-btn kp-btn-sm ${kidsOpen ? 'kp-btn-active' : ''}`} onClick={() => setKidsOpen(!kidsOpen)}>
          🧸 Agregar perfil infantil
        </button>
      </div>
      {kidsOpen && (
        <div className="w-full space-y-3 rounded-2xl bg-white/5 p-4">
          <p className="text-sm text-white/70">El perfil infantil no necesita correo y solo muestra películas para todo público (ATP), sin comentarios.</p>
          <div data-nav-group="kids-name">
            <input
              data-nav
              value={kidsName}
              maxLength={NAME_MAX}
              onChange={(e) => setKidsName(e.target.value)}
              placeholder="Nombre del niño o niña"
              aria-label="Nombre del perfil infantil"
              className="w-full rounded-full bg-white/10 px-5 py-3 text-white placeholder-white/40 outline-none focus:ring-4 focus:ring-pulse-cyan md:w-80"
            />
          </div>
          <div data-nav-group="kids-avatar" className="flex flex-wrap gap-2">
            {KIDS_AVATARS.map(([id, label]) => (
              <button
                key={id}
                data-nav
                title={label}
                aria-label={label}
                aria-pressed={kidsAvatar === id}
                onClick={() => setKidsAvatar(id)}
                className={`rounded-2xl p-0.5 transition focus-visible:scale-110 focus-visible:ring-4 focus-visible:ring-pulse-cyan ${kidsAvatar === id ? 'ring-4 ring-pulse-red' : ''}`}
              >
                <img src={avatarUrl(id)} alt="" className="h-12 w-12 rounded-xl" />
              </button>
            ))}
          </div>
          <div data-nav-group="kids-create">
            <button data-nav className="kp-btn kp-btn-sm kp-btn-primary" onClick={createKids} disabled={kidsName.trim().length < 2}>
              Crear perfil infantil
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
