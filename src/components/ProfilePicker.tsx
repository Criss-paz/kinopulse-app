import { useEffect } from 'react'
import { activeProfile, deviceProfiles, switchProfile, type DeviceProfile } from '../lib/profiles'
import { avatarUrl } from '../lib/avatars'
import { focusFirst } from '../lib/spatial'

export const deviceProfileImage = (p: Pick<DeviceProfile, 'photo' | 'avatar'>) => p.photo ?? avatarUrl(p.avatar)

// "¿Quién está viendo?": shown on opening when the device has more than one profile, and from the
// top bar to change. Picking the one already in use just closes it; another one restarts the app
// with that profile's list and progress.
export default function ProfilePicker({ onDone }: { onDone: () => void }) {
  const list = deviceProfiles()
  const active = activeProfile()

  useEffect(() => {
    focusFirst()
  }, [])

  const pick = (p: DeviceProfile) => {
    if (p.key === active?.key) {
      try {
        sessionStorage.setItem('kp_picked', '1')
      } catch {
        // no storage: it shows again next time
      }
      onDone()
    } else switchProfile(p.key)
  }

  return (
    <div data-nav-scope className="fixed inset-0 z-[85] flex flex-col items-center justify-center gap-10 overflow-y-auto bg-obsidian-950 p-6">
      <h1 className="kp-welcome-rise text-center text-3xl font-black text-white md:text-5xl">¿Quién está viendo?</h1>
      <div data-nav-group="picker" className="flex flex-wrap justify-center gap-6 md:gap-10">
        {list.map((p) => (
          <button
            key={p.key}
            data-nav
            data-nav-autofocus={p.key === active?.key || undefined}
            onClick={() => pick(p)}
            className="group flex w-28 flex-col items-center gap-3 rounded-2xl p-2 outline-none md:w-36"
          >
            <img
              src={deviceProfileImage(p)}
              alt=""
              className="kp-welcome-pop h-24 w-24 rounded-2xl object-cover ring-4 ring-transparent transition group-hover:ring-white/40 group-focus-visible:scale-110 group-focus-visible:ring-pulse-cyan md:h-32 md:w-32"
            />
            <span className="text-center text-base font-semibold text-white/80 group-focus-visible:text-white md:text-lg">{p.name}</span>
            {p.kind === 'kids' && <span className="rounded-full bg-pulse-cyan/20 px-2 py-0.5 text-xs font-bold text-pulse-cyan">Infantil</span>}
          </button>
        ))}
      </div>
    </div>
  )
}
