import { useEffect, useRef, useState } from 'react'
import Home from './components/Home'
import Player from './components/Player'
import Details from './components/Details'
import Downloads from './components/Downloads'
import Admin from './components/Admin'
import More from './components/More'
import Profile, { SignIn } from './components/Profile'
import Welcome from './components/Welcome'
import MoveNotice from './components/MoveNotice'
import ProfilePicker from './components/ProfilePicker'
import JoinParty from './components/JoinParty'
import SeriesDetails from './components/SeriesDetails'
import { findEpisode, isEpisodeId, nextEpisode } from './lib/series'
import type { Series } from './types'
import { codeFromLink } from './lib/party'
import { deviceProfiles } from './lib/profiles'
import { applyAppearance, backgroundCss } from './lib/appearance'
import { accountsEnabled, cachedProfile, refreshProfile, signedInOnDevice } from './lib/account'
import UpdateModal from './components/UpdateModal'
import DownloadButtons from './components/DownloadButtons'
import TopBar, { ExitDialog, canExit } from './components/TopBar'
import { App as NativeApp } from '@capacitor/app'
import { isNativeApp, isUpdateRequired, UPDATE_CHECK_MS } from './lib/updater'
import { focusEl, initSpatialNav } from './lib/spatial'
import { startHeartbeat } from './lib/stats'
import { startSync } from './lib/sync'
import { nextInSaga } from './lib/sagas'
import { closeTopLayer } from './lib/back'

const focusTopBar = () => {
  const first = document.querySelector<HTMLElement>('header [data-nav]')
  if (first) focusEl(first)
}
import { clearMovieProgress, getMovieProgress } from './lib/progress'
import { Movie } from './types'

// The admin panel has no visible button. It opens from #/admin, by holding the logo, or — on a TV
// remote, where neither is possible — by typing this in the search box.
const ADMIN_HASH = '#/admin'
const ACCOUNT_CHECK_MS = 10 * 60 * 1000
const ADMIN_SEARCH = '/admin'

export default function App() {
  const [view, setView] = useState<'home' | 'details' | 'series' | 'player' | 'downloads' | 'admin' | 'more' | 'profile' | 'add-profile'>(() =>
    window.location.hash === ADMIN_HASH ? 'admin' : 'home',
  )
  const [selectedMovie, setSelectedMovie] = useState<Movie | null>(null)
  const [selectedSeries, setSelectedSeries] = useState<Series | null>(null)
  // The movie in the player, which keeps going in a small window (mini) while browsing the catalog.
  const [playingMovie, setPlayingMovie] = useState<Movie | null>(null)
  const [mini, setMini] = useState(false)
  const [startAt, setStartAt] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('all')
  const [updateRequired, setUpdateRequired] = useState(false)
  const [exitOpen, setExitOpen] = useState(false)
  // Ver juntos: the room being watched in, the one this viewer was invited to (shown on its movie's
  // page), and the "Unirme" dialog, which a shared link (#sala=CODE) opens by itself.
  const [party, setParty] = useState<string | null>(null)
  const [invite, setInvite] = useState<{ code: string; movie: string } | null>(null)
  const [joinCode, setJoinCode] = useState(codeFromLink)
  const [joinOpen, setJoinOpen] = useState(joinCode !== '')
  // The welcome shows once per launch, not again after the top bar's "Refrescar".
  // With more than one profile on the device, "¿Quién está viendo?" comes first (once per launch).
  const session = (k: string) => {
    try {
      return sessionStorage.getItem(k) === '1'
    } catch {
      return false
    }
  }
  const [picking, setPicking] = useState(() => deviceProfiles().length > 1 && !session('kp_picked'))
  const [welcomed, setWelcomed] = useState(() => {
    try {
      return !cachedProfile() || sessionStorage.getItem('kp_welcomed') === '1'
    } catch {
      return !cachedProfile()
    }
  })
  const finishWelcome = () => {
    try {
      sessionStorage.setItem('kp_welcomed', '1')
    } catch {
      // no storage: it shows again on the next reload, nothing worse
    }
    setWelcomed(true)
  }
  const [background, setBackground] = useState(backgroundCss)
  useEffect(() => {
    applyAppearance()
    const update = () => setBackground(backgroundCss())
    window.addEventListener('kp-appearance-updated', update)
    return () => window.removeEventListener('kp-appearance-updated', update)
  }, [])

  useEffect(() => {
    if (!isNativeApp()) return
    // Al abrir, cada pocos minutos (aunque se esté viendo una película) y al volver a la app.
    const check = () => isUpdateRequired().then((required) => required && setUpdateRequired(true))
    check()
    const timer = setInterval(check, UPDATE_CHECK_MS)
    const resume = NativeApp.addListener('resume', check)
    return () => {
      clearInterval(timer)
      resume.then((h) => h.remove())
    }
  }, [])

  // Signing in is required: until someone does on this device, the app is only the sign-in screen.
  // The session is checked again every few minutes, so a profile the admin turns off or signs out
  // leaves the app, and permission changes arrive without restarting it.
  const [signedIn, setSignedIn] = useState(() => !accountsEnabled() || signedInOnDevice())
  useEffect(() => {
    const update = () => setSignedIn(!accountsEnabled() || signedInOnDevice())
    window.addEventListener('kp-account-updated', update)
    window.addEventListener('kp-profiles-updated', update)
    refreshProfile()
    const timer = setInterval(refreshProfile, ACCOUNT_CHECK_MS)
    return () => {
      window.removeEventListener('kp-account-updated', update)
      window.removeEventListener('kp-profiles-updated', update)
      clearInterval(timer)
    }
  }, [])

  useEffect(() => startHeartbeat(), [])
  useEffect(() => startSync(), [])

  useEffect(() => {
    const onHash = () => {
      if (window.location.hash === ADMIN_HASH) setView('admin')
      // A shared room link opened while the app was already open in this tab.
      const code = codeFromLink()
      if (code) {
        setJoinCode(code)
        setJoinOpen(true)
      }
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    if (searchQuery.trim().toLowerCase() !== ADMIN_SEARCH) return
    setSearchQuery('')
    setView('admin')
  }, [searchQuery])

  const closeAdmin = () => {
    if (window.location.hash === ADMIN_HASH) history.replaceState(null, '', window.location.pathname + window.location.search)
    setView('home')
  }

  // Atrás (control remoto, Esc o botón de Android): cierra lo que haya encima; en el inicio ofrece salir.
  // Desde una fila de películas, Atrás sube directo a la barra de arriba; ya en ella, ofrece salir.
  const goBack = useRef(() => {})
  const lastBack = useRef(0)
  goBack.current = () => {
    // Algunas TVs entregan la misma pulsación como tecla y como botón de Android: contarla una vez.
    const now = Date.now()
    if (now - lastBack.current < 400) return
    lastBack.current = now
    const inTopBar = !!document.activeElement?.closest('header')
    if (closeTopLayer()) return
    if (joinOpen) setJoinOpen(false)
    else if (exitOpen) setExitOpen(false)
    else if (view === 'player') closePlayer()
    else if (view === 'admin') closeAdmin()
    else if (view === 'profile' || view === 'add-profile') setView('more')
    else if (view !== 'home') setView('home')
    else if (searchQuery) setSearchQuery('')
    else if (!inTopBar) focusTopBar()
    else if (canExit()) setExitOpen(true)
  }

  useEffect(() => initSpatialNav(() => goBack.current()), [])

  useEffect(() => {
    if (!isNativeApp()) return
    const back = NativeApp.addListener('backButton', () => goBack.current())
    return () => {
      back.then((h) => h.remove())
    }
  }, [])

  const openDetails =(m: Movie) => {
    setSelectedMovie(m)
    setView('details')
  }

  // Reproduce desde donde se quedó (si hay progreso guardado) o, con fromStart, desde el principio.
  const playMovie = (m: Movie, fromStart = false, room: string | null = null) => {
    // The same movie in the small window: it just grows back, where it was.
    if (mini && playingMovie?.id === m.id && !fromStart && !room) {
      expandPlayer()
      return
    }
    setMini(false)
    setPlayingMovie(m)
    if (fromStart) clearMovieProgress(m.id)
    // In a room the room says where the movie is.
    setStartAt(fromStart || room ? 0 : getMovieProgress(m.id)?.time ?? 0)
    setParty(room)
    if (room) setInvite(null)
    setSelectedMovie(m)
    setView('player')
  }

  const nextMovie = playingMovie ? (isEpisodeId(playingMovie.id) ? nextEpisode(playingMovie.id) : nextInSaga(playingMovie.id)) : null

  const openSeries = (s: Series) => {
    setSelectedSeries(s)
    setView('series')
  }

  // Al salir del reproductor se vuelve a la ficha (Continuar / Desde el principio), no al inicio.
  const closePlayer = () => {
    // An episode goes back to its series' page.
    const ep = playingMovie && findEpisode(playingMovie.id)
    if (ep) setSelectedSeries(ep.series)
    else if (playingMovie) setSelectedMovie(playingMovie)
    setPlayingMovie(null)
    setMini(false)
    setView(ep ? 'series' : 'details')
  }

  // "Inicio" in the player: the movie keeps playing in a small window over the catalog.
  const minimizePlayer = () => {
    setMini(true)
    setView('home')
  }

  const expandPlayer = () => {
    if (playingMovie) setSelectedMovie(playingMovie)
    setMini(false)
    setView('player')
  }

  const closeMini = () => {
    setMini(false)
    setPlayingMovie(null)
  }

  return (
    <div className={`min-h-screen text-white selection:bg-pulse-cyan selection:text-obsidian-950 font-sans ${background ? '' : 'bg-obsidian-950'}`}>
      {background && <div aria-hidden className="fixed inset-0 -z-10" style={{ background, backgroundColor: '#090A0F' }} />}
      <MoveNotice />
      {!signedIn && view !== 'admin' && (
        <div data-nav-scope className="fixed inset-0 z-[90] flex flex-col items-center justify-center gap-8 overflow-y-auto bg-obsidian-950 p-6">
          <p className="text-4xl font-black text-white md:text-5xl">
            Kino<span className="text-pulse-cyan">Pulse</span>
          </p>
          <SignIn gate />
        </div>
      )}
      {signedIn && picking && <ProfilePicker onDone={() => setPicking(false)} />}
      {signedIn && !picking && !welcomed && <Welcome onDone={finishWelcome} skipSplash={session('kp_picked')} />}
      {updateRequired && <UpdateModal />}

      {view === 'home' && !isNativeApp() && (
        <DownloadButtons onOpenDownloads={() => setView('downloads')} />
      )}

      {view === 'downloads' && <Downloads onBack={() => setView('home')} />}

      {view === 'admin' && <Admin onBack={closeAdmin} />}

      {view === 'more' && <More onBack={() => setView('home')} onOpenProfile={() => setView('profile')} onAddProfile={() => setView('add-profile')} />}

      {view === 'profile' && <Profile onBack={() => setView('more')} />}

      {view === 'add-profile' && <Profile adding onBack={() => setView('more')} />}

      {exitOpen && <ExitDialog onCancel={() => setExitOpen(false)} />}

      {joinOpen && !picking && welcomed && (
        <JoinParty
          key={joinCode}
          initialCode={joinCode}
          onClose={() => setJoinOpen(false)}
          onJoin={(code, m) => {
            setJoinOpen(false)
            setInvite({ code, movie: m.id })
            openDetails(m)
          }}
        />
      )}

      {signedIn && view === 'home' && (
        <TopBar searchQuery={searchQuery} onSearch={setSearchQuery} onExit={() => setExitOpen(true)} onSecret={() => setView('admin')} onOpenMore={() => setView('more')} onOpenProfile={() => setView('profile')} onPickProfile={() => setPicking(true)} onJoinParty={() => setJoinOpen(true)} />
      )}

      {signedIn && view === 'home' && (
        <Home
          onOpen={openDetails}
          onPlay={playMovie}
          searchQuery={searchQuery}
          selectedCategory={selectedCategory}
          onSelectCategory={setSelectedCategory}
          onOpenMore={() => setView('more')}
          onSignIn={() => setView('profile')}
          onOpenSeries={openSeries}
          lastOpenedId={selectedMovie?.id}
        />
      )}

      {view === 'series' && selectedSeries && (
        <SeriesDetails series={selectedSeries} onBack={() => setView('home')} onPlay={(ep) => playMovie(ep)} onSignIn={() => setView('profile')} />
      )}

      {view === 'details' && selectedMovie && (
        <Details
          movie={selectedMovie}
          onBack={() => setView('home')}
          onOpen={openDetails}
          onPlay={(fromStart) => playMovie(selectedMovie, fromStart)}
          invite={invite?.movie === selectedMovie.id ? invite.code : null}
          onParty={(code) => playMovie(selectedMovie, false, code)}
        />
      )}

      {playingMovie && (view === 'player' || mini) && (
        <Player
          // Otra película = otro reproductor: nada del anterior (errores, avisos, velocidad) se arrastra.
          key={playingMovie.id}
          movie={playingMovie}
          startAt={startAt}
          next={party ? null : nextMovie}
          onNext={() => nextMovie && playMovie(nextMovie)}
          onExit={mini ? closeMini : closePlayer}
          party={party}
          mini={mini}
          onMinimize={minimizePlayer}
          onExpand={expandPlayer}
        />
      )}
    </div>
  )
}
