import { useEffect, useState } from 'react'
import { installedApp, moveUrl, onOldAddress } from '../lib/move'

const LATER_KEY = 'kp_move_later'
const LATER_MS = 3 * 24 * 60 * 60 * 1000

const isIos = () => /iPhone|iPad|iPod/i.test(navigator.userAgent)

// On the old address. In a browser tab it simply goes to kinopulse.net, taking the list, progress
// and profile along. An installed app (computer, iPhone) can't change its own address: opening the
// new one inside it shows Chrome's grey "out of the app" bar, so it opens in the real browser instead,
// where the new app is installed and this one removed.
export default function MoveNotice() {
  const old = onOldAddress()
  const installed = old && installedApp()
  const [hidden, setHidden] = useState(() => {
    try {
      return Date.now() - Number(localStorage.getItem(LATER_KEY) || 0) < LATER_MS
    } catch {
      return false
    }
  })

  useEffect(() => {
    if (old && !installed) window.location.replace(moveUrl())
  }, [old, installed])

  if (!installed || hidden) return null

  const later = () => {
    try {
      localStorage.setItem(LATER_KEY, String(Date.now()))
    } catch {
      // no storage: it hides until the app closes
    }
    setHidden(true)
  }

  return (
    <div className="relative z-50 flex flex-wrap items-center gap-3 bg-pulse-cyan/15 px-4 py-3 text-sm text-white md:px-12">
      <p className="min-w-0 flex-1">
        <b>KinoPulse se mudó a kinopulse.net.</b>{' '}
        {isIos()
          ? 'Se abrirá en Safari con tu lista, tu progreso y tu perfil: ahí toca Compartir → «Agregar a pantalla de inicio» y borra este ícono.'
          : 'Se abrirá en tu navegador con tu lista, tu progreso y tu perfil: ahí pulsa «Instalar en Windows» (o el ícono ⊕ de la barra de direcciones) y después desinstala esta.'}
      </p>
      <div data-nav-group="move" className="flex shrink-0 gap-2">
        <a data-nav className="kp-btn kp-btn-sm kp-btn-primary" href={moveUrl()} target="_blank" rel="noopener noreferrer">
          Abrir kinopulse.net ↗
        </a>
        <button data-nav className="kp-btn kp-btn-sm" onClick={later}>
          Más tarde
        </button>
      </div>
    </div>
  )
}
