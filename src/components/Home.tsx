import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Movie } from '../types'
import { categories, formatDuration, movies, moviesByCategory, refreshLiveCatalog, series } from '../lib/catalog'
import type { Series } from '../types'
import { canWatchSeries, epLabel, resumePoint } from '../lib/series'
import { DONATE_URL } from '../lib/config'
import { getLibrary, hideSeen, setHideSeen } from '../lib/library'
import { getAllProgress } from '../lib/progress'
import { categoryOrder, doomsdayPath, nextInSaga, sagaOf, similarTo } from '../lib/sagas'
import { cachedRatings, ratingScore, refreshRatings } from '../lib/social'
import { accountToken, cachedProfile } from '../lib/account'
import { focusFirst } from '../lib/spatial'
import { cachedTop, refreshTop, sendSuggestion, statsEnabled } from '../lib/stats'
import { makeSearch } from '../lib/search'
import { kidsMode } from '../lib/profiles'
import { MovieCard, Row } from './Row'

interface Props {
  onOpen: (m: Movie) => void
  onPlay: (m: Movie) => void
  searchQuery: string
  selectedCategory: string
  onSelectCategory: (id: string) => void
  onOpenMore: () => void
  /** Abre «Mi perfil» para entrar con el correo (pedir películas lo necesita). */
  onSignIn: () => void
  onOpenSeries: (s: Series) => void
  /** Película que se abrió por última vez: al volver, el foco regresa a su tarjeta. */
  lastOpenedId?: string
}

// Abrir una película desmonta el inicio, así que su posición se guarda aquí (fuera del
// componente, que es lo que se destruye) y se restaura al volver. Sin esto, volver de una
// ficha o del reproductor dejaba al usuario arriba del todo, perdiendo la fila donde estaba.
let savedView: { y: number; rows: Record<string, number> } | null = null

// «Mi lista» se elige en la misma barra que las categorías.
const MY_LIST = 'mylist'
// «Series» también va en la barra de categorías.
const SERIES = 'series'

// A series drawn as a card: the same card as a movie, with its id so a click opens the series.
const seriesCard = (s: Series): Movie => ({
  id: s.id, title: s.title, year: s.year, duration: 0, category: s.category, rating: s.rating, synopsis: s.synopsis,
  poster: s.poster, backdrop: s.backdrop, stream: '', type: 'mp4', license: '', source: '',
})
const RECENT_COUNT = 20

// Cada botón de filtro va pasando por sus opciones al pulsarlo: con control remoto es un solo
// botón por filtro en vez de un menú desplegable.
const SORTS: [label: string, compare: ((a: Movie, b: Movie) => number) | null][] = [
  ['Recomendado', null],
  ['Más nuevas', (a, b) => b.year - a.year],
  ['Más antiguas', (a, b) => a.year - b.year],
  ['A–Z', (a, b) => a.title.localeCompare(b.title, 'es')],
  ['Mejor calificadas', (a, b) => ratingScore(ratingsNow[b.id]) - ratingScore(ratingsNow[a.id]) || b.year - a.year],
  ['Más cortas', (a, b) => a.duration - b.duration],
  ['Más largas', (a, b) => b.duration - a.duration],
]
const YEARS: [label: string, test: (year: number) => boolean][] = [
  ['Todos', () => true],
  ['2020 en adelante', (y) => y >= 2020],
  ['2010 – 2019', (y) => y >= 2010 && y < 2020],
  ['2000 – 2009', (y) => y >= 2000 && y < 2010],
  ['Antes de 2000', (y) => y < 2000],
]
const LENGTHS: [label: string, test: (min: number) => boolean][] = [
  ['Cualquiera', () => true],
  ['Menos de 1 h 40', (d) => d < 100],
  ['1 h 40 a 2 h 10', (d) => d >= 100 && d <= 130],
  ['Más de 2 h 10', (d) => d > 130],
]

// Fuera del componente por lo mismo que savedView: que al volver de una ficha sigan puestos.
let savedFilters = { sort: 0, year: 0, length: 0 }

// Las calificaciones de este render, para el orden «Mejor calificadas» (leerlas en cada comparación
// sería abrir el almacenamiento cientos de veces).
let ratingsNow: Record<string, { avg: number; n: number }> = {}

// Los ids son correlativos (kp_001, kp_002…): el más alto es la película agregada más reciente.
const idNumber = (m: Movie) => Number(m.id.replace(/\D/g, '')) || 0

const HERO_COUNT = 8
const HERO_MS = 9000
// Al pasar por una tarjeta el destacado la muestra a ella y el carrusel espera este rato.
const HERO_PAUSE_MS = 20000
const BEST_RATED_MIN = 4 // películas calificadas que hacen falta para mostrar la fila
const BECAUSE_ROWS = 2

// El carrusel del inicio: películas sin ver de las categorías que más ve este dispositivo, con algo
// de las mejor calificadas y las recién agregadas. Cambia cada día, no en cada visita, y no repite
// más de dos de la misma categoría.
function heroPicks(): { picks: Movie[]; personal: boolean } {
  const library = getLibrary()
  const progress = getAllProgress()
  const ratings = cachedRatings()
  const watched = movies.filter((m) => library.seen[m.id] > 0 || (progress[m.id]?.time ?? 0) > 300 || library.list[m.id] > 0)
  const weight = new Map<string, number>()
  for (const m of watched) weight.set(m.category, (weight.get(m.category) ?? 0) + 1)
  // Los géneros que la persona eligió en su perfil cuentan como si hubiera visto varias de cada uno.
  const liked = cachedProfile()?.genres ?? []
  for (const g of liked) weight.set(g, (weight.get(g) ?? 0) + Math.max(3, watched.length / 4))
  const top = Math.max(1, ...weight.values())
  const newest = Math.max(...movies.map(idNumber))
  const day = Math.floor(Date.now() / 86400000)
  const jitter = (m: Movie) => (((idNumber(m) * 9301 + day * 49297) % 233280) / 233280) * 1.5
  const score = (m: Movie) =>
    ((weight.get(m.category) ?? 0) / top) * 3 + ratingScore(ratings[m.id]) / 5 + (idNumber(m) > newest - 25 ? 0.8 : 0) + jitter(m)
  const perCategory = new Map<string, number>()
  const picks = movies
    .filter((m) => !(library.seen[m.id] > 0) && !progress[m.id] && m.backdrop)
    .sort((a, b) => score(b) - score(a))
    .filter((m) => {
      const n = perCategory.get(m.category) ?? 0
      perCategory.set(m.category, n + 1)
      return n < 2
    })
    .slice(0, HERO_COUNT)
  return { picks: picks.length ? picks : movies.slice(0, 1), personal: watched.length > 0 || liked.length > 0 }
}

// A search that didn't find the movie: instead of a dead end, a button to ask for it.
function RequestMovie({ query, none, small = false, onSignIn }: { query: string; none: boolean; small?: boolean; onSignIn: () => void }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')
  if (!statsEnabled() || kidsMode() || query.length < 2) {
    return none ? <p className="py-12 text-center text-white/60">No encontramos «{query}» en el catálogo.</p> : null
  }
  // Pedir películas es solo para perfiles con correo.
  if (!accountToken()) {
    const signIn = (
      <button data-nav className={`kp-btn ${small ? 'kp-btn-sm' : 'kp-btn-primary'}`} onClick={onSignIn}>
        ✉ Entrar con mi correo para pedirla
      </button>
    )
    return small ? (
      <div data-nav-group="request-movie" className="flex flex-wrap items-center gap-3 pt-6 text-white/60">
        <span>¿No es la que buscabas?</span>
        {signIn}
      </div>
    ) : (
      <div data-nav-group="request-movie" className="mx-auto my-6 flex max-w-xl flex-col items-center gap-4 rounded-2xl bg-white/5 p-6 text-center ring-1 ring-white/10">
        <span className="text-4xl">🎬</span>
        <p className="text-lg text-white">
          {none ? <>Lo sentimos, «{query}» todavía no está en KinoPulse.</> : <>No encontramos una película llamada «{query}».</>}
        </p>
        <p className="text-white/60">Crea tu perfil gratis con tu correo y pídela: te avisamos cuando la subamos.</p>
        {signIn}
      </div>
    )
  }
  const ask = async () => {
    setState('sending')
    setState((await sendSuggestion(query)) ? 'sent' : 'failed')
  }
  const button =
    state === 'sent' ? (
      <p className="font-medium text-pulse-cyan">¡Listo! Recibimos tu pedido de «{query}». La subiremos lo antes posible.</p>
    ) : (
      <button data-nav className={`kp-btn ${small ? 'kp-btn-sm' : 'kp-btn-primary'}`} onClick={ask} disabled={state === 'sending'}>
        {state === 'sending' ? 'Enviando…' : `📩 Pedir «${query}»`}
      </button>
    )
  if (small) {
    return (
      <div data-nav-group="request-movie" className="flex flex-wrap items-center gap-3 pt-6 text-white/60">
        {state !== 'sent' && <span>¿No es la que buscabas?</span>}
        {button}
        {state === 'failed' && <span className="text-pulse-amber">No se pudo enviar. Revisa tu conexión.</span>}
      </div>
    )
  }
  return (
    <div data-nav-group="request-movie" className="mx-auto my-6 flex max-w-xl flex-col items-center gap-4 rounded-2xl bg-white/5 p-6 text-center ring-1 ring-white/10">
      <span className="text-4xl">🎬</span>
      <p className="text-lg text-white">
        {none ? <>Lo sentimos, «{query}» todavía no está en KinoPulse.</> : <>No encontramos una película llamada «{query}».</>}
      </p>
      {state !== 'sent' && <p className="text-white/60">Pídela y la subiremos lo antes posible.</p>}
      {button}
      {state === 'failed' && <p className="text-pulse-amber">No se pudo enviar. Revisa tu conexión o inténtalo más tarde (hay un límite de 5 pedidos por día).</p>}
    </div>
  )
}

export default function Home({ onOpen, onPlay, searchQuery, selectedCategory, onSelectCategory, onOpenMore, onSignIn, onOpenSeries, lastOpenedId }: Props) {
  const [, setTick] = useState(0)
  const [carousel, setCarousel] = useState(heroPicks)
  const [heroIndex, setHeroIndex] = useState(0)
  const [hovered, setHovered] = useState<Movie | null>(null)
  const pausedUntil = useRef(0)
  const hero = hovered ?? carousel.picks[heroIndex % carousel.picks.length]
  const setHero = (m: Movie) => {
    pausedUntil.current = Date.now() + HERO_PAUSE_MS
    setHovered(m)
  }
  const showHero = (i: number) => {
    pausedUntil.current = Date.now() + HERO_PAUSE_MS
    setHovered(null)
    setHeroIndex(i)
  }
  const [filters, setFiltersState] = useState(savedFilters)
  const setFilters = (next: typeof savedFilters) => {
    savedFilters = next
    setFiltersState(next)
  }

  // En una ref para que el efecto sea solo de montaje/desmontaje: si fuera dependencia,
  // cambiar de película con el inicio montado volvería a mover el foco.
  const lastOpenedRef = useRef(lastOpenedId)
  lastOpenedRef.current = lastOpenedId

  // Antes de que el navegador pinte: así no se ve el salto al inicio y de vuelta.
  useLayoutEffect(() => {
    const rows = () => document.querySelectorAll<HTMLElement>('main [data-nav-group]')

    const restore = () => {
      if (!savedView) return
      window.scrollTo({ top: savedView.y, behavior: 'auto' })
      rows().forEach((row) => {
        const left = savedView!.rows[row.dataset.navGroup ?? '']
        if (left != null) row.scrollLeft = left
      })
    }

    if (savedView) {
      restore()
      // Las portadas son lazy: si alguna llega tarde, la altura cambia y la posición se
      // va. Un segundo intento tras el primer fotograma la deja en su sitio.
      requestAnimationFrame(restore)
      // El foco se devuelve a la tarjeta de la que se salió, sin mover el scroll que
      // acabamos de restaurar (focusEl lo recentraría).
      const openedId = lastOpenedRef.current
      const card = openedId
        ? document.querySelector<HTMLElement>(`main [data-movie-id="${CSS.escape(openedId)}"]`)
        : null
      if (card) card.focus({ preventScroll: true })
      else focusFirst()
    } else {
      focusFirst()
    }

    return () => {
      const map: Record<string, number> = {}
      rows().forEach((row) => {
        const key = row.dataset.navGroup
        if (key) map[key] = row.scrollLeft
      })
      savedView = { y: window.scrollY, rows: map }
    }
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (Date.now() < pausedUntil.current || document.visibilityState !== 'visible') return
      setHovered(null)
      setHeroIndex((i) => i + 1)
    }, HERO_MS)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    refreshLiveCatalog()
    refreshTop()
    refreshRatings()
    const rerender = () => setTick((t) => t + 1)
    const newPicks = () => {
      setCarousel(heroPicks())
      setHovered((prev) => (prev && movies.find((m) => m.id === prev.id)) || null)
      rerender()
    }
    window.addEventListener('kp-catalog-updated', newPicks)
    window.addEventListener('kp-account-updated', newPicks)
    window.addEventListener('kp-ratings-updated', rerender)
    window.addEventListener('kp-progress-updated', rerender)
    window.addEventListener('kp-library-updated', rerender)
    window.addEventListener('kp-top-updated', rerender)
    return () => {
      window.removeEventListener('kp-catalog-updated', newPicks)
      window.removeEventListener('kp-account-updated', newPicks)
      window.removeEventListener('kp-ratings-updated', rerender)
      window.removeEventListener('kp-progress-updated', rerender)
      window.removeEventListener('kp-library-updated', rerender)
      window.removeEventListener('kp-top-updated', rerender)
    }
  }, [])

  const progressMap = getAllProgress()
  const library = getLibrary()
  const seen = (m: Movie) => library.seen[m.id] > 0
  const hidingSeen = hideSeen()
  const q = searchQuery.trim().toLowerCase()
  const search = makeSearch(searchQuery)
  const matchesSearch = (m: Movie) => search.score(m) > 0

  const continueWatching = movies
    .filter((m) => {
      const p = progressMap[m.id]
      return p && p.time >= 15 && p.duration > 0 && p.time / p.duration < 0.95 && matchesSearch(m)
    })
    .sort((a, b) => (progressMap[b.id]?.updatedAt || 0) - (progressMap[a.id]?.updatedAt || 0))

  if (!hero) return null

  const ratings = cachedRatings()
  ratingsNow = ratings
  const renderCard = (m: Movie, note?: string) => (
    <MovieCard key={m.id} movie={m} onOpen={onOpen} onHover={setHero} progress={progressMap[m.id]} seen={seen(m)} stars={ratings[m.id]?.avg} note={note} />
  )

  // Con «Ocultar vistas», las ya vistas salen de las filas para descubrir; no de las propias
  // (Mi lista, Continuar viendo) ni de una búsqueda por nombre.
  const unseen = (list: Movie[]) => (hidingSeen ? list.filter((m) => !seen(m)) : list)

  const myList = movies.filter((m) => library.list[m.id] > 0).sort((a, b) => library.list[b.id] - library.list[a.id])
  const recent = unseen([...movies].sort((a, b) => idNumber(b) - idNumber(a)).slice(0, RECENT_COUNT))
  const mostWatched = unseen(cachedTop().map((id) => movies.find((m) => m.id === id)).filter((m): m is Movie => !!m))
  const doomsday = doomsdayPath()
  const rated = movies.filter((m) => ratings[m.id]?.n > 0)
  const bestRated = rated.length >= BEST_RATED_MIN ? unseen([...rated].sort((a, b) => ratingScore(ratings[b.id]) - ratingScore(ratings[a.id])).slice(0, 20)) : []

  // Lo último que terminó de ver: si es de una saga, la que sigue; si no, parecidas que no ha visto.
  const lastSeen = Object.entries(library.seen)
    .filter(([, t]) => t > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => movies.find((m) => m.id === id))
    .filter((m): m is Movie => !!m)
  const sagaNext: Movie[] = []
  for (const m of lastSeen) {
    const next = nextInSaga(m.id)
    if (next && !seen(next) && !progressMap[next.id] && !sagaNext.includes(next)) sagaNext.push(next)
  }
  const because = lastSeen
    .filter((m) => !sagaOf(m.id) || !nextInSaga(m.id))
    .slice(0, BECAUSE_ROWS)
    .map((m) => ({ movie: m, list: similarTo(m, 16).filter((x) => !seen(x)) }))
    .filter((r) => r.list.length >= 4)

  // Categorías que realmente tienen películas cargadas
  const activeCategories = categories.filter((c) => moviesByCategory(c.id).length > 0)

  const filtering = filters.sort !== 0 || filters.year !== 0 || filters.length !== 0
  const showGrid = q !== '' || selectedCategory !== 'all' || filtering

  // Filtrar según categoría, búsqueda y filtros
  const compare = SORTS[filters.sort][1]
  const matching = (selectedCategory === MY_LIST ? myList : movies).filter((m) => {
    const catOk = selectedCategory === 'all' || selectedCategory === MY_LIST || m.category === selectedCategory
    return catOk && matchesSearch(m) && YEARS[filters.year][1](m.year) && LENGTHS[filters.length][1](m.duration)
  })
  const filteredMovies = selectedCategory === SERIES ? [] : q !== '' || selectedCategory === MY_LIST ? matching : unseen(matching)
  // Series that answer the search (or all of them, in «Series»): shown before the movies.
  const seriesHits = series.filter((s) => (selectedCategory === SERIES || selectedCategory === 'all') && search.score({ ...seriesCard(s), aka: s.aka }) > 0)
  // Searching: the best matches first, unless another order was picked.
  if (compare) filteredMovies.sort(compare)
  else if (search.active) filteredMovies.sort((a, b) => search.score(b) - search.score(a))
  // Only a weak match (a word in a synopsis): the movie they typed is probably not here.
  const onlyLoose = search.active && seriesHits.length === 0 && filteredMovies.length > 0 && filteredMovies.every((m) => search.score(m) < 10)
  const lockNote = canWatchSeries() ? '📺 Serie' : '🔒 Serie · con tu correo'
  const openCard = (m: Movie) => {
    const s = series.find((x) => x.id === m.id)
    if (s) onOpenSeries(s)
    else onOpen(m)
  }
  const renderSeries = (s: Series) => {
    const r = resumePoint(s)
    return <MovieCard key={s.id} movie={seriesCard(s)} onOpen={openCard} note={r && canWatchSeries() ? `Sigue en ${epLabel(r.season.n, r.ep.n)}` : lockNote} />
  }
  const seriesInProgress = canWatchSeries() ? series.filter((s) => resumePoint(s)).sort((a, b) => resumePoint(b)!.updatedAt - resumePoint(a)!.updatedAt) : []

  const gridTitle =
    q !== ''
      ? `Resultados para "${searchQuery}" (${filteredMovies.length + seriesHits.length})`
      : selectedCategory === SERIES
      ? `📺 Series (${seriesHits.length})`
      : `${selectedCategory === MY_LIST ? 'Mi lista' : activeCategories.find((c) => c.id === selectedCategory)?.name || 'Todas las películas'} (${filteredMovies.length})`

  const cycle = (key: keyof typeof savedFilters, options: unknown[]) => setFilters({ ...filters, [key]: (filters[key] + 1) % options.length })

  return (
    <main>
      {/* Hero Banner (oculto al buscar para que los resultados queden a la vista) */}
      {q === '' && <section className="relative h-[58vh] min-h-[340px] w-full overflow-hidden md:h-[68vh]">
        <img key={hero.id} src={hero.backdrop} alt="" className="kp-fade absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-sm" />
        <div className="absolute inset-0 bg-gradient-to-r from-obsidian-950 via-obsidian-950/70 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-t from-obsidian-950 via-transparent to-transparent" />
        <div className="relative flex h-full max-w-3xl flex-col justify-end gap-3 px-4 pb-8 md:px-12">
          <p className="text-xs font-semibold uppercase tracking-[0.3em] text-pulse-cyan">{hovered ? 'Destacado' : carousel.personal ? 'Para ti' : 'Destacado'}</p>
          <h1 key={hero.id} className="kp-fade text-3xl font-black text-white md:text-5xl">{hero.title}</h1>
          <p className="text-sm text-white/70 md:text-base">
            {hero.year} • {formatDuration(hero.duration)} • {hero.rating}
          </p>
          <p className="line-clamp-2 text-sm text-white/85 md:text-base">{hero.synopsis}</p>
          <div className="flex gap-3 pt-1" data-nav-group="hero">
            <button
              data-nav
              data-nav-autofocus
              className="kp-btn kp-btn-primary"
              // A +18 with the PIN lock on goes through its page, where the PIN is asked.
              onClick={() => (hero.rating === '+18' && cachedProfile()?.prefs?.adultLock ? onOpen(hero) : onPlay(hero))}
            >
              ▶ Reproducir
            </button>
            <button data-nav className="kp-btn" onClick={() => onOpen(hero)}>
              ℹ Más información
            </button>
          </div>
          {carousel.picks.length > 1 && (
            <div className="flex gap-2 pt-2">
              {carousel.picks.map((m, i) => (
                <button
                  key={m.id}
                  tabIndex={-1}
                  onClick={() => showHero(i)}
                  aria-label={`Ver ${m.title}`}
                  className={`h-1.5 rounded-full transition-all ${!hovered && i === heroIndex % carousel.picks.length ? 'w-8 bg-pulse-cyan' : 'w-3 bg-white/30 hover:bg-white/60'}`}
                />
              ))}
            </div>
          )}
        </div>
      </section>}

      {/* Barra de Filtros de Categorías (Navegable con Control Remoto) */}
      <div className="relative z-10 px-4 pt-2 pb-4 md:px-12">
        <div data-nav-group="category-chips" className="flex items-center gap-2 overflow-x-auto py-2">
          <button
            data-nav
            onClick={() => onSelectCategory('all')}
            className={`kp-btn kp-btn-sm shrink-0 ${selectedCategory === 'all' ? 'kp-btn-primary' : ''}`}
          >
            Todas
          </button>
          {series.length > 0 && (
            <button
              data-nav
              onClick={() => onSelectCategory(SERIES)}
              className={`kp-btn kp-btn-sm shrink-0 ${selectedCategory === SERIES ? 'kp-btn-primary' : ''}`}
            >
              📺 Series
            </button>
          )}
          {(myList.length > 0 || selectedCategory === MY_LIST) && (
            <button
              data-nav
              onClick={() => onSelectCategory(MY_LIST)}
              className={`kp-btn kp-btn-sm shrink-0 ${selectedCategory === MY_LIST ? 'kp-btn-primary' : ''}`}
            >
              ★ Mi lista
            </button>
          )}
          {activeCategories.map((c) => (
            <button
              key={c.id}
              data-nav
              onClick={() => onSelectCategory(c.id)}
              className={`kp-btn kp-btn-sm shrink-0 ${selectedCategory === c.id ? 'kp-btn-primary' : ''}`}
            >
              {c.name}
            </button>
          ))}
        </div>
        <div data-nav-group="filters" className="flex items-center gap-2 overflow-x-auto py-2">
          {!showGrid && (
            <button data-nav className="kp-btn kp-btn-sm shrink-0" onClick={() => setFilters({ ...filters, sort: 1 })}>
              ⇅ Ordenar
            </button>
          )}
          <button data-nav className={`kp-btn kp-btn-sm shrink-0 ${filters.year ? 'kp-btn-active' : ''}`} onClick={() => cycle('year', YEARS)}>
            Año: {YEARS[filters.year][0]}
          </button>
          <button data-nav className={`kp-btn kp-btn-sm shrink-0 ${filters.length ? 'kp-btn-active' : ''}`} onClick={() => cycle('length', LENGTHS)}>
            Duración: {LENGTHS[filters.length][0]}
          </button>
          <button data-nav className={`kp-btn kp-btn-sm shrink-0 ${hidingSeen ? 'kp-btn-active' : ''}`} onClick={() => setHideSeen(!hidingSeen)} aria-pressed={hidingSeen}>
            {hidingSeen ? '✓ Ocultando las ya vistas' : 'Ocultar las ya vistas'}
          </button>
          {filtering && (
            <button data-nav className="kp-btn kp-btn-sm shrink-0" onClick={() => setFilters({ sort: 0, year: 0, length: 0 })}>
              ✕ Quitar filtros
            </button>
          )}
        </div>
      </div>

      <div className="relative space-y-8 pb-16">
        {/* Si el usuario está buscando texto o eligió una categoría específica, mostrar cuadrícula filtrada */}
        {showGrid ? (
          <section className="px-4 md:px-12">
            <h2 className="mb-2 text-xl font-bold text-white md:text-2xl">
              {gridTitle}
            </h2>
            <div data-nav-group="sort" className="mb-3 flex items-center gap-2 overflow-x-auto py-2">
              <span className="shrink-0 text-sm text-white/60">Ordenar:</span>
              {SORTS.map(([label], i) => (
                <button
                  key={label}
                  data-nav
                  className={`kp-btn kp-btn-sm shrink-0 ${filters.sort === i ? 'kp-btn-active' : ''}`}
                  onClick={() => setFilters({ ...filters, sort: i })}
                  aria-pressed={filters.sort === i}
                >
                  {filters.sort === i && '✓ '}
                  {label}
                </button>
              ))}
            </div>
            {seriesHits.length > 0 && (
              <div data-nav-group="series-grid" className="flex flex-wrap gap-4 py-2 md:gap-6">
                {seriesHits.map(renderSeries)}
              </div>
            )}
            {selectedCategory === SERIES && !canWatchSeries() && (
              <p className="py-3 text-white/70">🔒 Para ver series entra con tu correo en <b>Más → Mi perfil</b>. Es gratis y toma un minuto.</p>
            )}
            {q !== '' && seriesHits.length === 0 && (filteredMovies.length === 0 || onlyLoose) && <RequestMovie key={q} query={searchQuery.trim()} none={filteredMovies.length === 0} onSignIn={onSignIn} />}
            {filteredMovies.length === 0 ? (
              q === '' && selectedCategory !== SERIES && (
                <p className="py-12 text-center text-white/60">
                  {selectedCategory === MY_LIST && !filtering
                    ? 'Tu lista está vacía. Abre una película y pulsa «Mi lista» para guardarla aquí.'
                    : 'No se encontraron películas con estos filtros.'}
                </p>
              )
            ) : (
              <div data-nav-group="filtered-grid" className="flex flex-wrap gap-4 py-2 md:gap-6">
                {filteredMovies.map((m) => renderCard(m))}
              </div>
            )}
            {q !== '' && filteredMovies.length > 0 && !onlyLoose && <RequestMovie key={q} query={searchQuery.trim()} none={false} small onSignIn={onSignIn} />}
          </section>
        ) : (
          <>
            {continueWatching.length > 0 && (
              <section>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">Continuar viendo</h2>
                <Row group="continue-watching">{continueWatching.map((m) => renderCard(m))}</Row>
              </section>
            )}
            {seriesInProgress.length > 0 && (
              <section>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">Sigue viendo tus series</h2>
                <Row group="series-progress">{seriesInProgress.map(renderSeries)}</Row>
              </section>
            )}
            {series.length > 0 && (
              <section>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">📺 Series {canWatchSeries() ? '' : '· 🔒 con tu correo'}</h2>
                <Row group="series-row">{series.map(renderSeries)}</Row>
              </section>
            )}

            {myList.length > 0 && (
              <section>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">★ Mi lista</h2>
                <Row group="my-list">{myList.map((m) => renderCard(m))}</Row>
              </section>
            )}

            {sagaNext.length > 0 && (
              <section>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">Sigue con la saga</h2>
                <Row group="saga-next">{sagaNext.map((m) => renderCard(m, `Sigue: ${sagaOf(m.id)?.name ?? ''}`))}</Row>
              </section>
            )}

            {recent.length > 0 && (
              <section>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">Recién agregadas</h2>
                <Row group="recent">{recent.map((m) => renderCard(m))}</Row>
              </section>
            )}

            {doomsday.length > 0 && (
              <section>
                <h2 className="mb-1 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">🛡️ Rumbo a Avengers: Doomsday</h2>
                <p className="mb-1 px-4 text-sm text-white/60 md:px-12">Las películas que conviene ver antes del estreno, en orden.</p>
                <Row group="doomsday">{doomsday.map((m, i) => renderCard(m, `${i + 1} de ${doomsday.length} · ${m.year}`))}</Row>
              </section>
            )}

            {mostWatched.length > 0 && (
              <section>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">Lo más visto en KinoPulse</h2>
                <Row group="most-watched">{mostWatched.map((m) => renderCard(m))}</Row>
              </section>
            )}

            {bestRated.length > 0 && (
              <section>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">⭐ Mejor calificadas</h2>
                <Row group="best-rated">{bestRated.map((m) => renderCard(m))}</Row>
              </section>
            )}

            {because.map(({ movie, list }) => (
              <section key={`because-${movie.id}`}>
                <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">Porque viste «{movie.title}»</h2>
                <Row group={`because-${movie.id}`}>{list.map((m) => renderCard(m))}</Row>
              </section>
            ))}

            {activeCategories.map((c) => {
              const list = unseen(categoryOrder(moviesByCategory(c.id)))
              if (!list.length) return null
              return (
                <section key={c.id}>
                  <h2 className="mb-3 px-4 text-xl font-bold text-white md:px-12 md:text-2xl">{c.name}</h2>
                  <Row group={c.id}>{list.map((m) => renderCard(m))}</Row>
                </section>
              )
            })}
          </>
        )}

        {DONATE_URL && q === '' && (
          <section className="px-4 md:px-12">
            <div data-nav-group="donate" className="kp-panel md:flex-row md:items-center md:justify-between">
              <div>
                <p className="kp-panel-title">☕ ¿Te gusta KinoPulse?</p>
                <p className="text-white/70">Invítame un café: es gratis y sin anuncios, y cualquier monto ayuda a mantenerla.</p>
              </div>
              <button data-nav className="kp-btn shrink-0" onClick={onOpenMore}>
                Invitar un café
              </button>
            </div>
          </section>
        )}
      </div>
    </main>
  )
}
