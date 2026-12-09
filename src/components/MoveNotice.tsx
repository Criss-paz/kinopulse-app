import { useEffect } from 'react'
import { installedApp, moveUrl, onOldAddress } from '../lib/move'

// On the old address. In a browser tab it simply goes to kinopulse.net, taking the list, progress
// and profile along. An app added to the home screen (iPhone, computer) can't change its own
// address, so it asks to add the new one, with a button that carries everything over.
export default function MoveNotice() {
  const old = onOldAddress()
  const installed = old && installedApp()

  useEffect(() => {
    if (old && !installed) window.location.replace(moveUrl())
  }, [old, installed])

  if (!installed) return null
  return (
    <div className="relative z-50 flex flex-wrap items-center gap-3 bg-pulse-cyan/15 px-4 py-3 text-sm text-white md:px-12">
      <p className="min-w-0 flex-1">
        <b>KinoPulse se mudó a kinopulse.net.</b> Ábrela ahí y vuelve a agregarla a tu pantalla de inicio: tu lista, tu progreso y tu perfil se van contigo.
      </p>
      <a data-nav className="kp-btn kp-btn-sm kp-btn-primary shrink-0" href={moveUrl()}>
        Abrir kinopulse.net
      </a>
    </div>
  )
}
