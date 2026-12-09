import { useEffect, useRef, useState } from 'react'
import type { Movie } from '../types'
import { movies } from '../lib/catalog'
import { canParty, normalizeCode, partyInfo, PARTY_MAX } from '../lib/party'
import { focusFirst } from '../lib/spatial'

// "Unirme a una sala": the code a friend shared (or their link, which fills it in). It only finds the
// room and its movie; the movie's page then offers to join, so a +18 PIN still asks as usual.
export default function JoinParty({ initialCode = '', onJoin, onClose }: { initialCode?: string; onJoin: (code: string, movie: Movie) => void; onClose: () => void }) {
  const [code, setCode] = useState(initialCode)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const tried = useRef(false)

  const join = async (input: string) => {
    const c = normalizeCode(input)
    if (!c) return setError('El código tiene 6 letras y números, por ejemplo KP-4X7Q2M.')
    if (!canParty()) return setError('Para ver juntos necesitas un perfil con correo. Créalo en Más → Mi perfil.')
    setBusy(true)
    setError('')
    const info = await partyInfo(c)
    setBusy(false)
    if (info === 'missing') return setError('Ese código no existe o la sala ya terminó. Pídele a tu amigo uno nuevo.')
    if (info === 'network') return setError('No se pudo conectar. Revisa tu internet y vuelve a intentarlo.')
    if (info.count >= info.max) return setError(`La sala está llena (${PARTY_MAX} de ${PARTY_MAX}).`)
    const movie = movies.find((m) => m.id === info.movie)
    if (!movie) return setError('Esa película no está disponible en este perfil.')
    onJoin(c, movie)
  }

  useEffect(() => {
    focusFirst()
    // From a shared link: straight in.
    if (initialCode && !tried.current) {
      tried.current = true
      join(initialCode)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div data-nav-scope className="fixed inset-0 z-[70] grid place-items-center bg-black/85 p-4" role="dialog" aria-modal="true" aria-label="Unirme a una sala">
      <form
        className="kp-panel w-full max-w-md items-center text-center"
        onSubmit={(e) => {
          e.preventDefault()
          join(code)
        }}
      >
        <p className="text-4xl">👥</p>
        <p className="kp-panel-title">Ver juntos</p>
        <p className="text-white/70">Escribe el código que te compartieron para ver la película al mismo tiempo, con chat y reacciones (hasta {PARTY_MAX} personas).</p>
        <div data-nav-group="join-code" className="w-full">
          <input
            data-nav
            data-nav-autofocus
            value={code}
            onChange={(e) => (setCode(e.target.value.toUpperCase()), setError(''))}
            placeholder="KP-XXXXXX"
            aria-label="Código de la sala"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            maxLength={60}
            className="w-full rounded-full bg-white/10 px-5 py-3 text-center text-2xl font-bold tracking-[0.2em] text-white placeholder-white/30 outline-none focus:ring-4 focus:ring-pulse-cyan"
          />
        </div>
        {error && <p className="text-sm font-medium text-pulse-amber">{error}</p>}
        <div data-nav-group="join-actions" className="flex flex-wrap justify-center gap-3">
          <button data-nav className="kp-btn kp-btn-primary" type="submit" disabled={busy}>
            {busy ? 'Buscando…' : 'Unirme'}
          </button>
          <button data-nav className="kp-btn" type="button" onClick={onClose}>
            Cancelar
          </button>
        </div>
      </form>
    </div>
  )
}
