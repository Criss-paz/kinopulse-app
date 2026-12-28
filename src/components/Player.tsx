import { useCallback, useEffect, useRef, useState } from 'react'
import Hls from 'hls.js'
import type { Movie } from '../types'
import { isNative, mirrorUrl, streamUrl } from '../lib/config'
import { setSeen } from '../lib/library'
import { saveMovieProgress, clearMovieProgress } from '../lib/progress'
import { PLAY_AFTER_MS, reportProblem, setWatching, trackPlay, type ReportKind } from '../lib/stats'
import { dirOf, focusEl } from '../lib/spatial'
import { Orientation } from '../lib/orientation'
import { Pip } from '../lib/pip'
import { isEpisodeId } from '../lib/series'
import { useParty } from '../lib/party'
import { claimScreen, refreshProfile, type ScreenClaim } from '../lib/account'
import PartyOverlay, { actNote } from './PartyOverlay'

const HIDE_AFTER = 3000
const SEEK_STEP = 10
// Holding an arrow on the seek bar speeds up: 10 s per step, then 30 s, then 60 s. The jump is
// applied once the key is released (or after a short pause), so the video seeks once, not 40 times.
const SCRUB_COMMIT_MS = 450
const scrubStep = (repeats: number) => (repeats < 5 ? SEEK_STEP : repeats < 15 ? 30 : 60)

const UNSUPPORTED = 'Este navegador no puede reproducir el formato de esta película. Prueba en la app de Android/TV o en Microsoft Edge.'

const SPEEDS = [1, 1.25, 1.5, 2, 0.75]
// Seconds the "next in the saga" card waits before playing it on its own.
const NEXT_AFTER_S = 12
const PROBE_TIMEOUT_MS = 8000
// Ver juntos: how far from the room's position this player may drift before it jumps back in step,
// and how long it must be stuck loading before the others wait for it.
const PARTY_DRIFT_S = 2
const PARTY_LOADING_MS = 1500
// How often an open player renews its place among the profile's screens (the server forgets it after 150 s).
const SCREEN_RENEW_MS = 60 * 1000

// What actually went wrong, in words the viewer can act on. Only the first one is about their internet.
const FAILURES: Record<'err_network' | 'err_decode' | 'err_format', string> = {
  err_network: 'No se pudo conectar con el servidor de películas. Revisa tu conexión a internet y vuelve a intentarlo.',
  err_decode:
    'Este dispositivo no pudo decodificar el video de esta película. No es tu internet: el archivo usa un formato que este equipo no maneja bien. Ya quedó reportada para arreglarla; mientras tanto prueba en otro dispositivo.',
  err_format: isNative()
    ? 'Este dispositivo no puede reproducir el formato de esta película. No es tu internet. Ya quedó reportada para arreglarla; mientras tanto prueba en otro dispositivo.'
    : UNSUPPORTED,
}

// Whether the video server answers at all. The response is opaque (no-cors), which is enough: it
// resolves if the server was reached and rejects if it wasn't.
async function reachable(url: string): Promise<boolean> {
  if (!navigator.onLine) return false
  const abort = new AbortController()
  const timer = window.setTimeout(() => abort.abort(), PROBE_TIMEOUT_MS)
  try {
    await fetch(url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: abort.signal })
    return true
  } catch {
    return false
  } finally {
    window.clearTimeout(timer)
  }
}

// Safari on iPhone can only fullscreen the <video> itself; it has no Element.requestFullscreen.
type IOSVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void }

const fmt = (s: number) => {
  if (!isFinite(s)) return '0:00'
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60).toString().padStart(2, '0')
  return h ? `${h}:${m.toString().padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

interface Props {
  movie: Movie
  startAt?: number
  /** La siguiente película de la saga, si la hay: se ofrece al terminar esta. */
  next?: Movie | null
  onNext?: () => void
  onExit: () => void
  /** Code of the "Ver juntos" room: play, pause and jumps are shared with everyone in it. */
  party?: string | null
  /** Small window in a corner while browsing the catalog; the movie keeps playing. */
  mini?: boolean
  onMinimize?: () => void
  onExpand?: () => void
}

export default function Player({ movie, startAt = 0, next, onNext, onExit, party = null, mini = false, onMinimize, onExpand }: Props) {
  const room = useParty(party)
  const [panelOpen, setPanelOpen] = useState(false)
  const [needTap, setNeedTap] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const scrubRef = useRef<number | null>(null)
  const scrubRepeats = useRef(0)
  const scrubTimer = useRef<number>()
  const playRef = useRef<HTMLButtonElement>(null)
  const hideTimer = useRef<number>()
  const lastSavedRef = useRef<number>(0)
  const appliedStartRef = useRef<boolean>(false)
  const resumeRetried = useRef(false)
  const mirrorTried = useRef(false)
  const mirrorResumeAt = useRef(0)
  const visibleRef = useRef(true)
  const [visible, setVisibleState] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffered, setBuffered] = useState(0)
  const [waiting, setWaiting] = useState(true)
  const [error, setError] = useState('')
  const [subIndex, setSubIndex] = useState(() => (movie.subtitles ?? []).findIndex((s) => s.default))
  // Subtitle files live on another origin; read as text and served from blob: URLs, a <track> needs
  // no CORS on the <video> (which would turn every video request into a CORS one).
  const [subUrls, setSubUrls] = useState<Record<string, string>>({})
  const [flash, setFlash] = useState('')
  const [scrub, setScrubState] = useState<number | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [audioWarning, setAudioWarning] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [nextIn, setNextIn] = useState<number | null>(null)
  // Android's floating window (picture-in-picture), when the viewer leaves the app mid-movie.
  const [pip, setPip] = useState(false)
  // Why this player may not play: another one is open with the profile, the profile may not watch
  // this (movies or series), or its session was closed. null = it may.
  const [blocked, setBlocked] = useState<Exclude<ScreenClaim, 'ok'> | null>(null)
  const screensFull = blocked !== null
  const screensFullRef = useRef(false)
  const lastTimeRef = useRef(0)
  // With the error or "next movie" card up, its buttons own the keys, not the player shortcuts.
  const overlayRef = useRef(false)
  overlayRef.current = error !== '' || nextIn !== null || panelOpen || !!room.ended || screensFull
  const subs = movie.subtitles ?? []

  const setScrub = (t: number | null) => {
    scrubRef.current = t
    setScrubState(t)
  }

  const setVisible = (v: boolean) => {
    visibleRef.current = v
    setVisibleState(v)
  }

  useEffect(() => {
    appliedStartRef.current = false
    resumeRetried.current = false
    mirrorTried.current = false
    mirrorResumeAt.current = 0
    const video = videoRef.current!
    const src = streamUrl(movie.stream)
    let hls: Hls | undefined
    if (movie.type === 'hls' && Hls.isSupported()) {
      hls = new Hls({ maxBufferLength: 30, maxMaxBufferLength: 120, backBufferLength: 60, capLevelToPlayerSize: true, enableWorker: true })
      hls.loadSource(src)
      hls.attachMedia(video)
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls!.startLoad()
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls!.recoverMediaError()
        else setError('No se pudo reproducir este stream.')
      })
    } else {
      video.src = src
    }
    // In a room, the room says when to play.
    if (!party) video.play().catch(() => setPlaying(false))
    return () => {
      if (video.currentTime > 10 && video.duration > 0) {
        saveMovieProgress(movie.id, video.currentTime, video.duration)
      }
      hls?.destroy()
      video.removeAttribute('src')
      video.load()
    }
  }, [movie])

  // Audio watchdog. On some Android TV WebViews the audio renderer dies after a stall: the picture
  // carries on and the sound never comes back until the movie is reopened. While the video plays,
  // the decoded-audio counter must keep growing; if it stops, a seek to the same spot rebuilds the
  // pipeline, and if that doesn't bring it back, the source is reloaded where it was.
  useEffect(() => {
    type Counted = HTMLVideoElement & { webkitAudioDecodedByteCount?: number }
    let lastBytes = -1
    let lastTime = 0
    let silentChecks = 0
    let nudges = 0
    const timer = window.setInterval(() => {
      const v = videoRef.current as Counted | null
      const bytes = v?.webkitAudioDecodedByteCount
      if (!v || bytes === undefined || v.paused || v.seeking || v.readyState < 3 || v.muted) {
        lastBytes = -1
        return
      }
      const advanced = v.currentTime - lastTime > 1.5
      lastTime = v.currentTime
      if (lastBytes > 0 && advanced && bytes === lastBytes) silentChecks++
      else if (bytes > lastBytes) silentChecks = nudges = 0
      lastBytes = bytes
      if (silentChecks < 2) return
      silentChecks = 0
      lastBytes = -1
      const at = v.currentTime
      if (nudges++ < 2) {
        v.currentTime = at
      } else {
        nudges = 0
        mirrorResumeAt.current = at
        v.src = v.currentSrc || streamUrl(movie.stream)
        v.play().catch(() => undefined)
      }
    }, 2000)
    return () => window.clearInterval(timer)
  }, [movie])

  useEffect(() => {
    const played = window.setTimeout(() => trackPlay(movie.id), PLAY_AFTER_MS)
    return () => window.clearTimeout(played)
  }, [movie.id])

  // "Viendo ahora" in the stats: only while the movie plays (loading or jumping included), not paused.
  useEffect(() => {
    setWatching(playing ? movie.id : null)
  }, [playing, movie.id])
  useEffect(() => () => setWatching(null), [])

  // One player at a time per profile: this one claims its place every minute while open. Over the
  // limit, it stops and says why; "Reintentar" claims again (e.g. after closing it on another device).
  const claim = useCallback(async () => {
    const r = await claimScreen(movie.id)
    const full = r !== 'ok'
    screensFullRef.current = full
    setBlocked(full ? r : null)
    if (full) videoRef.current?.pause()
    return full
  }, [movie.id])
  useEffect(() => {
    claim()
    const timer = window.setInterval(claim, SCREEN_RENEW_MS)
    return () => {
      window.clearInterval(timer)
      claimScreen(null)
    }
  }, [claim])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    // defaultPlaybackRate too: loading another source (the mirror, a retry) resets playbackRate to it.
    v.defaultPlaybackRate = speed
    v.playbackRate = speed
  }, [speed])

  // Ver juntos: keep this player where the room is. Checked on every change and every second, so a
  // player that fell behind (or jumped ahead) catches up by itself.
  const { syncRef: partySync, expected: partyExpected, loading: partyLoading } = room
  const applyParty = useCallback(() => {
    const v = videoRef.current
    const s = partySync.current
    const want = partyExpected()
    if (!party || !v || !s || want === null || !(v.duration > 0) || screensFullRef.current) return
    const running = s.playing && !s.hold
    const target = Math.min(want, v.duration - 0.5)
    if (Math.abs(v.currentTime - target) > (running ? PARTY_DRIFT_S : 0.5)) v.currentTime = target
    if (running && v.paused && !v.ended) v.play().then(() => setNeedTap(false)).catch(() => setNeedTap(true))
    else if (!running && !v.paused) v.pause()
  }, [party, partySync, partyExpected])

  useEffect(() => {
    if (!party || !room.sync) return
    applyParty()
    const s = room.sync
    if (s.byId && s.byId !== room.me) {
      const note = actNote(s.by, s.act)
      if (note) {
        setFlash(note)
        window.setTimeout(() => setFlash(''), 1500)
      }
    }
  }, [party, room.sync, room.me, applyParty])

  useEffect(() => {
    if (!party) return
    let since = 0
    let reported = false
    const timer = window.setInterval(() => {
      applyParty()
      // Stuck loading while the room wants to play: after a moment, the others wait for this one.
      const v = videoRef.current
      const s = partySync.current
      const stuck = !!v && !!s && s.playing && (v.readyState < 3 || v.seeking)
      if (stuck) since ||= Date.now()
      else since = 0
      const loading = stuck && Date.now() - since >= PARTY_LOADING_MS
      if (loading !== reported) {
        reported = loading
        partyLoading(loading)
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [party, applyParty, partySync, partyLoading])

  // Something this viewer did, for everyone in the room.
  const share = (playing: boolean, pos: number) => party && room.control(playing, pos)
  const shareRef = useRef(share)
  shareRef.current = share

  // The "next movie" card counts down and then plays it; any of its buttons gets there first.
  useEffect(() => {
    if (nextIn === null) return
    if (nextIn <= 0) {
      onNext?.()
      return
    }
    const timer = window.setTimeout(() => setNextIn(nextIn - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [nextIn, onNext])

  useEffect(() => {
    if (!overlayRef.current) return
    const first = rootRef.current?.querySelector<HTMLElement>('[data-overlay] [data-nav]')
    if (first) focusEl(first)
  }, [error, nextIn === null, screensFull])

  // A failed load says little by itself: "network" and "format not supported" are both what a
  // browser reports when the server can't be reached. So the server is asked directly.
  const fail = useCallback(async (code: number | undefined) => {
    let kind: ReportKind
    if (code === MediaError.MEDIA_ERR_DECODE && navigator.onLine) kind = 'err_decode'
    else if (!(await reachable(streamUrl(movie.stream)))) kind = 'err_network'
    else kind = code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ? 'err_format' : 'err_network'
    // Offline there is no way (and no point) to report; a server that answers but fails mid-movie is worth knowing.
    if (navigator.onLine) reportProblem(movie.id, kind)
    setError(FAILURES[kind as keyof typeof FAILURES])
  }, [movie])

  const retry = useCallback(() => {
    const v = videoRef.current!
    setError('')
    setWaiting(true)
    mirrorTried.current = false
    mirrorResumeAt.current = v.currentTime > 0 ? v.currentTime : lastTimeRef.current || startAt
    resumeRetried.current = true
    v.src = streamUrl(movie.stream)
    v.play().catch(() => setPlaying(false))
  }, [movie, startAt])

  useEffect(() => {
    const list = movie.subtitles ?? []
    setSubIndex(list.findIndex((s) => s.default))
    setSubUrls({})
    let alive = true
    const made: string[] = []
    list.forEach((s) =>
      fetch(s.src)
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
        .then((text) => {
          const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }))
          made.push(url)
          if (alive) setSubUrls((cur) => ({ ...cur, [s.src]: url }))
        })
        .catch(() => undefined),
    )
    return () => {
      alive = false
      made.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [movie])

  useEffect(() => {
    const tracks = videoRef.current?.textTracks
    if (!tracks) return
    // Tracks are added as their files arrive, so match them by label, not by position.
    const want = movie.subtitles?.[subIndex]?.label
    for (let i = 0; i < tracks.length; i++) tracks[i].mode = tracks[i].label === want ? 'showing' : 'disabled'
  }, [subIndex, subUrls, movie.subtitles])

  const poke = useCallback(() => {
    // Con los controles ocultos no se refresca el reloj (ver onTimeUpdate): al reaparecer,
    // se pone al día de una vez para que no muestre el tiempo de hace un rato.
    if (!visibleRef.current && videoRef.current) setTime(videoRef.current.currentTime)
    setVisible(true)
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => {
      if (!videoRef.current?.paused) setVisible(false)
    }, HIDE_AFTER)
  }, [])

  useEffect(() => {
    poke()
    if (playRef.current) focusEl(playRef.current)
    return () => window.clearTimeout(hideTimer.current)
  }, [poke])

  const toggle = useCallback(() => {
    const v = videoRef.current!
    // In a room, what counts is what the room is doing (it may be paused, waiting for someone).
    const play = party ? !partySync.current?.playing : v.paused
    if (play) v.play().catch(() => undefined)
    else v.pause()
    shareRef.current(play, v.currentTime)
  }, [party, partySync])

  const seek = useCallback((delta: number) => {
    const v = videoRef.current!
    v.currentTime = Math.max(0, Math.min((v.duration || 0) - 1, v.currentTime + delta))
    if (v.duration > 0) saveMovieProgress(movie.id, v.currentTime, v.duration)
    shareRef.current(partySync.current?.playing ?? !v.paused, v.currentTime)
    setFlash(delta > 0 ? `+${delta}s` : `${delta}s`)
    window.setTimeout(() => setFlash(''), 600)
  }, [movie.id, partySync])

  const restart = useCallback(() => {
    const v = videoRef.current!
    v.currentTime = 0
    setTime(0)
    clearMovieProgress(movie.id)
    v.play().catch(() => undefined)
    shareRef.current(true, 0)
    setFlash('⏮ Desde el principio')
    window.setTimeout(() => setFlash(''), 900)
  }, [movie.id])

  const commitScrub = useCallback(() => {
    window.clearTimeout(scrubTimer.current)
    const t = scrubRef.current
    scrubRepeats.current = 0
    if (t === null) return
    const v = videoRef.current!
    v.currentTime = t
    setTime(t)
    if (v.duration > 0) saveMovieProgress(movie.id, t, v.duration)
    shareRef.current(partySync.current?.playing ?? !v.paused, t)
    setScrub(null)
  }, [movie.id, partySync])

  // Arrow keys on the seek bar: move a preview marker, accelerating while held, and jump once.
  const scrubBy = useCallback((dir: 1 | -1, repeat: boolean) => {
    const v = videoRef.current!
    if (!v.duration) return
    scrubRepeats.current = repeat ? scrubRepeats.current + 1 : 0
    const from = scrubRef.current ?? v.currentTime
    setScrub(Math.max(0, Math.min(v.duration - 1, from + dir * scrubStep(scrubRepeats.current))))
    window.clearTimeout(scrubTimer.current)
    scrubTimer.current = window.setTimeout(commitScrub, SCRUB_COMMIT_MS)
  }, [commitScrub])

  // Mouse/touch on the seek bar: drag the marker freely, the video jumps on release.
  const timeAt = (clientX: number) => {
    const r = barRef.current!.getBoundingClientRect()
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * (videoRef.current?.duration || 0)
  }

  const toggleFullscreen = useCallback(() => {
    // En la app del teléfono la pantalla ya es toda del reproductor (sin barras del sistema): lo que
    // falta es girarla. El WebView ignora requestFullscreen y orientation.lock, así que lo hace Android.
    if (isNative()) {
      setFullscreen((on) => {
        ;(on ? Orientation.free() : Orientation.landscape()).catch(() => undefined)
        return !on
      })
      return
    }
    const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void }
    const root = rootRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null
    if (document.fullscreenElement || doc.webkitFullscreenElement) {
      ;(document.exitFullscreen?.() ?? doc.webkitExitFullscreen?.())
      return
    }
    if (root?.requestFullscreen) {
      root.requestFullscreen().then(() => {
        // En el móvil, gira a horizontal; donde no se pueda (PC, TV) se ignora.
        const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }
        o?.lock?.('landscape').catch(() => undefined)
      }).catch(() => undefined)
    } else if (root?.webkitRequestFullscreen) root.webkitRequestFullscreen()
    else (videoRef.current as IOSVideo | null)?.webkitEnterFullscreen?.()
  }, [])

  useEffect(() => {
    const onChange = () => setFullscreen(!!(document.fullscreenElement || (document as Document & { webkitFullscreenElement?: Element }).webkitFullscreenElement))
    document.addEventListener('fullscreenchange', onChange)
    document.addEventListener('webkitfullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      document.removeEventListener('webkitfullscreenchange', onChange)
      window.clearTimeout(scrubTimer.current)
      // Al salir del reproductor, la app vuelve a su tamaño normal.
      if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined)
      ;(screen.orientation as ScreenOrientation & { unlock?: () => void })?.unlock?.()
      if (isNative()) Orientation.free().catch(() => undefined)
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (overlayRef.current || mini) return
      // Typing in the room's chat: the keys are letters, not player shortcuts.
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      const dir = dirOf(e)
      const wasVisible = visibleRef.current
      poke()
      const onSeekBar = (document.activeElement as HTMLElement | null)?.dataset.seekbar !== undefined
      if (e.key === 'MediaPlayPause' || e.key === ' ') {
        e.preventDefault()
        toggle()
      } else if (e.key === 'MediaFastForward') seek(SEEK_STEP)
      else if (e.key === 'MediaRewind') seek(-SEEK_STEP)
      else if ((dir === 'left' || dir === 'right') && onSeekBar) {
        e.preventDefault()
        e.stopPropagation()
        scrubBy(dir === 'right' ? 1 : -1, e.repeat)
      } else if ((dir === 'left' || dir === 'right') && !wasVisible) {
        e.preventDefault()
        e.stopPropagation()
        seek(dir === 'right' ? SEEK_STEP : -SEEK_STEP)
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        toggleFullscreen()
      } else if (!wasVisible && (e.key === 'Enter' || dir)) {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Enter') toggle()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [poke, seek, toggle, scrubBy, toggleFullscreen, mini])

  // Into the small window: full screen and the landscape lock are for the big player only.
  useEffect(() => {
    if (!mini) {
      poke()
      if (playRef.current) focusEl(playRef.current)
      return
    }
    setPanelOpen(false)
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined)
    if (isNative()) Orientation.free().catch(() => undefined)
    setFullscreen(false)
  }, [mini, poke])

  // An error needs the big player to read it and act on it.
  useEffect(() => {
    if (mini && error) onExpand?.()
  }, [mini, error, onExpand])

  // Android: leaving the app mid-movie turns it into a floating window. Only while it plays big;
  // closing that window pauses the movie.
  useEffect(() => {
    if (!isNative()) return
    Pip.setEnabled({ on: playing && !mini }).catch(() => undefined)
  }, [playing, mini])

  useEffect(() => {
    if (!isNative()) return
    const sub = Pip.addListener('change', ({ on, closed }) => {
      setPip(on)
      if (on) setVisible(false)
      if (closed) videoRef.current?.pause()
    })
    return () => {
      sub.then((h) => h.remove()).catch(() => undefined)
      Pip.setEnabled({ on: false }).catch(() => undefined)
    }
  }, [])

  const shown = scrub ?? time
  const progress = duration ? (shown / duration) * 100 : 0
  const bufPct = duration ? (buffered / duration) * 100 : 0

  return (
    <div
      ref={rootRef}
      data-nav-scope={mini ? undefined : true}
      className={
        mini
          ? // On the website the download buttons sit at the bottom of the catalog: the window goes above them.
            `fixed ${isNative() ? 'bottom-4' : 'bottom-24'} right-4 z-40 aspect-video w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl bg-black shadow-2xl shadow-black ring-1 ring-white/20`
          : 'fixed inset-0 z-50 bg-black'
      }
      onMouseMove={mini ? undefined : poke}
      onTouchStart={mini ? undefined : poke}
    >
      <video
        ref={videoRef}
        className="h-full w-full object-contain"
        // "auto": el navegador llena el buffer en cuanto abre la pelicula, en vez de
        // esperar a tener solo los metadatos y arrancar justo al limite.
        preload="auto"
        playsInline
        poster={movie.backdrop}
        onClick={mini ? onExpand : toggle}
        onDoubleClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          seek(e.clientX - r.left > r.width / 2 ? SEEK_STEP : -SEEK_STEP)
        }}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget
          setDuration(v.duration)
          if (mirrorResumeAt.current > 0) {
            // Recién cambiado al espejo: sigue donde iba la película.
            v.currentTime = Math.min(mirrorResumeAt.current, v.duration - 5)
            mirrorResumeAt.current = 0
            appliedStartRef.current = true
          } else if (!appliedStartRef.current && startAt > 0 && startAt < v.duration - 5) {
            v.currentTime = startAt
            setTime(startAt)
            appliedStartRef.current = true
          }
        }}
        onPlay={(e) => {
          if (screensFullRef.current) {
            e.currentTarget.pause()
            return
          }
          setPlaying(true)
          poke()
        }}
        onPause={(e) => {
          setPlaying(false)
          setVisible(true)
          const v = e.currentTarget
          if (v.duration > 0) saveMovieProgress(movie.id, v.currentTime, v.duration)
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget
          if (v.currentTime > 0) lastTimeRef.current = v.currentTime
          // Repintar el reproductor cuatro veces por segundo le quita tiempo al decodificador
          // y en TVs y móviles modestos la imagen se ve a tirones. Con los controles ocultos
          // no hay nada que actualizar en pantalla, así que no se toca el estado.
          if (visibleRef.current || scrubRef.current !== null) setTime(v.currentTime)
          const now = Date.now()
          if (now - lastSavedRef.current >= 5000 && v.duration > 0) {
            lastSavedRef.current = now
            saveMovieProgress(movie.id, v.currentTime, v.duration)
          }
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onProgress={(e) => {
          if (!visibleRef.current) return
          const b = e.currentTarget.buffered
          if (b.length) setBuffered(b.end(b.length - 1))
        }}
        onWaiting={() => setWaiting(true)}
        onPlaying={(e) => {
          setWaiting(false)
          // Sin decodificador (p. ej. HEVC en Chrome/Firefox) suena el audio pero la imagen queda negra.
          const v = e.currentTarget
          window.setTimeout(() => {
            if (!v.paused && v.currentTime > 0 && v.videoWidth === 0) setError(UNSUPPORTED)
            // Al revés: audio sin decodificador (p. ej. AC3/DTS en Chrome/Firefox) = imagen sin sonido.
            // Todas las películas tienen audio, así que 0 bytes decodificados significa formato no soportado.
            const decoded = (v as HTMLVideoElement & { webkitAudioDecodedByteCount?: number; mozHasAudio?: boolean })
            if (!v.paused && v.currentTime > 1 && (decoded.webkitAudioDecodedByteCount === 0 || decoded.mozHasAudio === false)) {
              setAudioWarning(true)
            }
          }, 2500)
        }}
        onCanPlay={(e) => {
          setWaiting(false)
          // Algunas TVs ignoran el salto pedido en loadedmetadata y arrancan en 0: se repite una vez aquí.
          const v = e.currentTarget
          // Solo en el primer canplay: después, un canplay viene de un salto del usuario (p. ej. Reiniciar).
          if (resumeRetried.current) return
          resumeRetried.current = true
          if (appliedStartRef.current && startAt > 0 && v.currentTime < startAt - 5) v.currentTime = startAt
        }}
        onEnded={() => {
          clearMovieProgress(movie.id)
          setSeen(movie.id, true)
          // In a room everyone stays together at the end; each one leaves when they want.
          if (mini) onExit()
          else if (party) setVisible(true)
          else if (next && onNext) setNextIn(NEXT_AFTER_S)
          else onExit()
        }}
        onError={(e) => {
          const v = e.currentTarget
          // Antes de rendirse, una vez: la misma película desde el servidor espejo.
          const mirror = movie.type === 'mp4' && !mirrorTried.current ? mirrorUrl(movie.stream) : null
          if (mirror) {
            mirrorTried.current = true
            mirrorResumeAt.current = v.currentTime > 0 ? v.currentTime : appliedStartRef.current ? 0 : startAt
            resumeRetried.current = true
            v.src = streamUrl(mirror)
            v.play().catch(() => setPlaying(false))
            return
          }
          fail(v.error?.code)
        }}
      >
        {subs.map((s) =>
          subUrls[s.src] ? <track key={s.lang} kind="subtitles" srcLang={s.lang.slice(0, 2)} label={s.label} src={subUrls[s.src]} /> : null,
        )}
      </video>

      {waiting && !error && !pip && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className={`${mini ? 'h-8 w-8' : 'h-16 w-16'} animate-spin rounded-full border-4 border-white/20 border-t-pulse-cyan`} />
        </div>
      )}
      {mini && (
        <div className="absolute inset-x-0 top-0 flex items-center gap-1 bg-gradient-to-b from-black/80 to-transparent p-2">
          <p className="min-w-0 flex-1 truncate pl-1 text-sm font-semibold text-white">{movie.title}</p>
          <button data-nav className="kp-btn kp-btn-sm" onClick={toggle} aria-label={playing ? 'Pausa' : 'Reproducir'}>
            {playing ? '❚❚' : '▶'}
          </button>
          <button data-nav className="kp-btn kp-btn-sm" onClick={onExpand} aria-label="Volver a pantalla grande">
            ⤢
          </button>
          <button data-nav className="kp-btn kp-btn-sm" onClick={onExit} aria-label="Cerrar la película">
            ✕
          </button>
        </div>
      )}
      {!mini && !pip && (<>
      {flash && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="rounded-full bg-black/60 px-8 py-4 text-4xl font-bold text-white">{flash}</div>
        </div>
      )}
      {audioWarning && !error && (
        <div className="absolute inset-x-4 top-24 z-10 mx-auto flex max-w-xl items-center gap-3 rounded-2xl bg-black/85 p-4 text-white md:top-32">
          <span className="text-2xl">🔇</span>
          <p className="flex-1 text-sm md:text-base">
            Este navegador no puede reproducir el audio de esta película. Prueba en la app de Android/TV o en Microsoft Edge.
          </p>
          <button className="kp-btn kp-btn-sm" onClick={() => setAudioWarning(false)} aria-label="Cerrar aviso">
            ✕
          </button>
        </div>
      )}
      {error && (
        <div data-overlay className="absolute inset-0 z-10 grid place-items-center bg-black/85 p-6 text-center">
          <div className="max-w-2xl">
            <p className="mb-6 text-xl leading-relaxed text-white">{error}</p>
            <div className="flex flex-wrap justify-center gap-3">
              {movie.type === 'mp4' && (
                <button data-nav className="kp-btn kp-btn-primary" onClick={retry}>
                  ⟳ Reintentar
                </button>
              )}
              <button data-nav className={`kp-btn ${movie.type === 'mp4' ? '' : 'kp-btn-primary'}`} onClick={onExit}>
                ← Volver
              </button>
            </div>
          </div>
        </div>
      )}
      {screensFull && !error && (
        <div data-overlay className="absolute inset-0 z-40 grid place-items-center bg-black/90 p-6 text-center">
          <div className="flex max-w-xl flex-col items-center gap-5">
            {blocked === 'limit' ? (
              <>
                <p className="text-4xl">📺</p>
                <p className="text-xl font-bold text-white md:text-2xl">Tu cuenta ya se está viendo en otra pantalla</p>
                <p className="text-white/70">
                  Puedes tener la sesión abierta en varios dispositivos, pero solo ver una cosa a la vez (película, serie o sala de Ver juntos). Cierra lo
                  que se esté viendo en el otro dispositivo y vuelve a intentarlo.
                </p>
              </>
            ) : blocked === 'signedOut' ? (
              <>
                <p className="text-4xl">🔒</p>
                <p className="text-xl font-bold text-white md:text-2xl">Tu sesión se cerró</p>
                <p className="text-white/70">La sesión de este dispositivo ya no está activa. Vuelve a entrar con tu correo para seguir viendo.</p>
              </>
            ) : (
              <>
                <p className="text-4xl">🔒</p>
                <p className="text-xl font-bold text-white md:text-2xl">Tu cuenta no tiene acceso a {blocked === 'series' ? 'las series' : 'las películas'}</p>
                <p className="text-white/70">Si crees que es un error, habla con el administrador de KinoPulse.</p>
              </>
            )}
            <div className="flex flex-wrap justify-center gap-3">
              {blocked === 'limit' && (
                <button
                  data-nav
                  data-nav-autofocus
                  className="kp-btn kp-btn-primary"
                  onClick={async () => {
                    if (!(await claim()) && !party) videoRef.current?.play().catch(() => setPlaying(false))
                  }}
                >
                  ⟳ Reintentar
                </button>
              )}
              {blocked === 'signedOut' && (
                // The server no longer knows the session: this signs the device out, and the app shows the sign-in.
                <button data-nav data-nav-autofocus className="kp-btn kp-btn-primary" onClick={() => refreshProfile()}>
                  Entrar de nuevo
                </button>
              )}
              <button data-nav data-nav-autofocus={blocked === 'movies' || blocked === 'series' || undefined} className="kp-btn" onClick={onExit}>
                ← Volver
              </button>
            </div>
          </div>
        </div>
      )}
      {party && !error && (
        <PartyOverlay room={room} code={party} title={movie.title} controls={visible} open={panelOpen} onOpen={setPanelOpen} onGo={() => room.control(true, partyExpected() ?? videoRef.current?.currentTime ?? 0, true)} onExit={onExit} />
      )}
      {party && needTap && !room.ended && (
        <div data-overlay className="absolute inset-0 z-10 grid place-items-center bg-black/60">
          <button
            data-nav
            className="kp-btn kp-btn-primary text-xl"
            onClick={() => {
              setNeedTap(false)
              videoRef.current?.play().catch(() => setNeedTap(true))
            }}
          >
            ▶ Toca para unirte a la película
          </button>
        </div>
      )}
      {nextIn !== null && next && !error && (
        <div data-overlay className="absolute inset-0 z-10 grid place-items-center bg-black/85 p-6 text-center">
          <div className="flex max-w-2xl flex-col items-center gap-5">
            <p className="text-sm font-semibold uppercase tracking-[0.3em] text-pulse-cyan">{isEpisodeId(movie.id) ? 'Siguiente episodio' : 'Sigue en la saga'}</p>
            <img src={next.poster} alt="" className="w-36 rounded-xl shadow-2xl shadow-black md:w-48" />
            <p className="text-2xl font-bold text-white md:text-4xl">{next.title}</p>
            <p className="text-white/70">Empieza en {nextIn} s</p>
            <div className="flex flex-wrap justify-center gap-3">
              <button data-nav className="kp-btn kp-btn-primary" onClick={onNext}>
                ▶ Ver ahora
              </button>
              <button data-nav className="kp-btn" onClick={onExit}>
                ← Volver
              </button>
            </div>
          </div>
        </div>
      )}

      <div className={`absolute inset-0 flex flex-col justify-between transition-opacity duration-500 ${visible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
        <div className="bg-gradient-to-b from-black/80 to-transparent p-6 md:p-10">
          <div className="flex flex-wrap gap-3">
            <button data-nav className="kp-btn" onClick={onExit}>
              ← Volver
            </button>
            {onMinimize && (
              <button data-nav className="kp-btn" onClick={onMinimize} aria-label="Ir al inicio: la película sigue en una ventana pequeña">
                ⌂ Inicio
              </button>
            )}
          </div>
          <h1 className="mt-4 text-2xl font-bold text-white md:text-4xl">{movie.title}</h1>
        </div>

        <div className="bg-gradient-to-t from-black/90 to-transparent p-6 md:p-10">
          <div className="mb-3 flex justify-between text-sm text-white/80 md:text-lg">
            <span className={scrub !== null ? 'font-bold text-pulse-cyan' : ''}>{fmt(shown)}</span>
            <span>-{fmt(Math.max(0, duration - shown))}</span>
          </div>
          {/* Zona táctil alta (py-3) alrededor de una barra fina, para atinarle fácil con el dedo o el ratón. */}
          <div
            ref={barRef}
            data-nav
            data-seekbar
            tabIndex={0}
            role="slider"
            aria-label="Progreso (mantén izquierda/derecha para avanzar más rápido)"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(shown)}
            className="kp-seekbar group/bar relative mb-4 cursor-pointer touch-none rounded-full py-3"
            onPointerDown={(e) => {
              if (!duration) return
              e.currentTarget.setPointerCapture(e.pointerId)
              setScrub(timeAt(e.clientX))
              poke()
            }}
            onPointerMove={(e) => {
              if (scrubRef.current === null || !e.currentTarget.hasPointerCapture(e.pointerId)) return
              setScrub(timeAt(e.clientX))
              poke()
            }}
            onPointerUp={commitScrub}
            onPointerCancel={() => setScrub(null)}
          >
            <div className="relative h-2 rounded-full bg-white/20 transition-[height] group-hover/bar:h-3 group-focus-visible/bar:h-3">
              <div className="absolute inset-y-0 left-0 rounded-full bg-white/30" style={{ width: `${bufPct}%` }} />
              <div className="absolute inset-y-0 left-0 rounded-full bg-pulse-red" style={{ width: `${progress}%` }} />
              <div className="absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-lg group-hover/bar:h-6 group-hover/bar:w-6" style={{ left: `${progress}%` }} />
              {scrub !== null && (
                <div className="absolute bottom-6 -translate-x-1/2 rounded-lg bg-black/85 px-3 py-1 text-lg font-bold text-white" style={{ left: `${progress}%` }}>
                  {fmt(scrub)}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 md:gap-4">
            <button data-nav className="kp-btn" onClick={restart} aria-label="Reiniciar desde el principio">
              ⏮<span className="hidden sm:inline">Reiniciar</span>
            </button>
            <button data-nav className="kp-btn" onClick={() => seek(-SEEK_STEP)} aria-label="Atrasar 10 segundos">
              ⟲ 10
            </button>
            <button ref={playRef} data-nav className="kp-btn kp-btn-primary min-w-[9rem]" onClick={toggle}>
              {playing ? '❚❚ Pausa' : '▶ Reproducir'}
            </button>
            <button data-nav className="kp-btn" onClick={() => seek(SEEK_STEP)} aria-label="Adelantar 10 segundos">
              10 ⟳
            </button>
            <button data-nav className="kp-btn" onClick={toggleFullscreen} aria-label={fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}>
              {fullscreen ? '🗗' : '⛶'}
              <span className="hidden sm:inline">{fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}</span>
            </button>
            <button
              data-nav
              className={`kp-btn ${speed !== 1 ? 'kp-btn-active' : ''}`}
              onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}
              aria-label={`Velocidad ${speed}×, pulsa para cambiarla`}
            >
              {speed}×<span className="hidden sm:inline">Velocidad</span>
            </button>
            {party && (
              <button data-nav className={`kp-btn ${panelOpen ? 'kp-btn-active' : ''}`} onClick={() => setPanelOpen(!panelOpen)} aria-label={room.isKids ? 'Sala y reacciones' : 'Sala, chat y reacciones'}>
                👥<span className="hidden sm:inline">{room.isKids ? 'Reacciones' : 'Chat'}</span>
              </button>
            )}
            <div className="ml-auto flex flex-wrap gap-2">
              <button data-nav className={`kp-btn ${subIndex === -1 ? 'kp-btn-active' : ''}`} onClick={() => setSubIndex(-1)}>
                CC Off
              </button>
              {subs.map((s, i) => (
                <button key={s.lang} data-nav className={`kp-btn ${subIndex === i ? 'kp-btn-active' : ''}`} onClick={() => setSubIndex(i)}>
                  CC {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
      </>)}
    </div>
  )
}
