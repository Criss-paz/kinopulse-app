import { useEffect, useRef, useState } from 'react'
import { App as NativeApp } from '@capacitor/app'
import { isNativeApp } from '../lib/updater'
import { focusFirst } from '../lib/spatial'
import { CloseIcon, MenuIcon, PowerIcon, RefreshIcon, SearchIcon, UsersIcon } from './Icons'
import { statsEnabled } from '../lib/stats'
import { activeProfile, deviceProfiles } from '../lib/profiles'
import { deviceProfileImage } from './ProfilePicker'
import { perms } from '../lib/account'

interface Props {
  searchQuery: string
  onSearch: (q: string) => void
  onExit: () => void
  onSecret: () => void
  onOpenMore: () => void
  onOpenProfile: () => void
  onPickProfile: () => void
  onJoinParty: () => void
}

const SECRET_HOLD_MS = 2000

const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches

// Salir solo tiene sentido donde la app es su propia ventana: Android/TV o la PWA instalada.
export const canExit = () => isNativeApp() || isStandalone()

export function exitApp() {
  if (isNativeApp()) NativeApp.exitApp()
  else window.close()
}

export default function TopBar({ searchQuery, onSearch, onExit, onSecret, onOpenMore, onOpenProfile, onPickProfile, onJoinParty }: Props) {
  const [profile, setProfile] = useState(activeProfile)
  const several = deviceProfiles().length > 1
  useEffect(() => {
    const update = () => setProfile(activeProfile())
    window.addEventListener('kp-account-updated', update)
    return () => window.removeEventListener('kp-account-updated', update)
  }, [])

  // Holding the logo opens the hidden admin panel.
  const holdTimer = useRef(0)
  const startHold = () => {
    holdTimer.current = window.setTimeout(onSecret, SECRET_HOLD_MS)
  }
  const endHold = () => window.clearTimeout(holdTimer.current)
  useEffect(() => endHold, [])

  const [searchOpen, setSearchOpen] = useState(searchQuery !== '')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (searchOpen) inputRef.current?.focus()
  }, [searchOpen])

  const searchBtnRef = useRef<HTMLButtonElement>(null)

  const closeSearch = () => {
    onSearch('')
    setSearchOpen(false)
    // El input desaparece; sin esto el control remoto se queda sin foco.
    requestAnimationFrame(() => searchBtnRef.current?.focus())
  }

  return (
    <header className="sticky top-0 z-30 flex items-center gap-2 bg-obsidian-950/95 px-4 shadow-lg shadow-black/40 backdrop-blur py-3 md:px-12">
      <span
        className="mr-auto select-none text-xl font-black tracking-tight text-white md:text-2xl"
        onPointerDown={startHold}
        onPointerUp={endHold}
        onPointerLeave={endHold}
        onPointerCancel={endHold}
        onContextMenu={(e) => e.preventDefault()}
      >
        Kino<span className="text-pulse-cyan">Pulse</span>
      </span>

      <div data-nav-group="topbar" className="flex items-center gap-2">
        {searchOpen ? (
          <input
            ref={inputRef}
            data-nav
            type="search"
            value={searchQuery}
            onChange={(e) => onSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                closeSearch()
              }
            }}
            placeholder="Buscar películas…"
            aria-label="Buscar películas"
            className="w-40 rounded-full bg-white/10 px-4 py-2 text-white placeholder-white/50 outline-none focus:ring-4 focus:ring-pulse-cyan sm:w-64"
          />
        ) : null}
        <button
          ref={searchBtnRef}
          data-nav
          className="kp-btn kp-icon-btn"
          onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
          aria-label={searchOpen ? 'Cerrar búsqueda' : 'Buscar'}
        >
          {searchOpen ? <CloseIcon /> : <SearchIcon />}
          <span className="hidden md:inline">{searchOpen ? 'Cerrar' : 'Buscar'}</span>
        </button>
        {statsEnabled() && perms().parties && (
          <button data-nav className="kp-btn kp-icon-btn" onClick={onJoinParty} aria-label="Ver juntos: unirme a una sala con un código">
            <UsersIcon />
            <span className="hidden md:inline">Ver juntos</span>
          </button>
        )}
        <button data-nav className="kp-btn kp-icon-btn" onClick={() => window.location.reload()} aria-label="Refrescar">
          <RefreshIcon />
          <span className="hidden md:inline">Refrescar</span>
        </button>
        {profile && (
          <button
            data-nav
            className="shrink-0 rounded-full focus-visible:ring-4 focus-visible:ring-pulse-cyan"
            onClick={several ? onPickProfile : onOpenProfile}
            aria-label={several ? `Cambiar de perfil (ahora: ${profile.name})` : `Mi perfil (${profile.name})`}
          >
            <img src={deviceProfileImage(profile)} alt="" className="h-11 w-11 rounded-full object-cover" />
          </button>
        )}
        <button data-nav className="kp-btn kp-icon-btn" onClick={onOpenMore} aria-label="Más opciones">
          <MenuIcon />
          <span className="hidden md:inline">Más</span>
        </button>
        {canExit() && (
          <button data-nav className="kp-btn kp-icon-btn" onClick={onExit} aria-label="Salir de la app">
            <PowerIcon />
            <span className="hidden md:inline">Salir</span>
          </button>
        )}
      </div>

    </header>
  )
}

export function ExitDialog({ onCancel }: { onCancel: () => void }) {
  useEffect(() => {
    focusFirst()
  }, [])

  return (
    <div data-nav-scope className="fixed inset-0 z-[70] grid place-items-center bg-black/80 p-4" role="dialog" aria-modal="true">
      <div className="kp-panel items-center text-center">
        <p className="kp-panel-title">¿Cerrar KinoPulse?</p>
        <p className="text-white/70">La app se apagará hasta que la vuelvas a abrir.</p>
        <div className="flex gap-3">
          <button data-nav data-nav-autofocus className="kp-btn kp-btn-primary" onClick={exitApp}>
            Salir
          </button>
          <button data-nav className="kp-btn" onClick={onCancel}>
            Cancelar
          </button>
        </div>
      </div>
    </div>
  )
}
