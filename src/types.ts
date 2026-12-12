export interface Subtitle {
  lang: string
  label: string
  src: string
  /** Turned on by itself: the forced track, for the parts spoken in another language. */
  default?: boolean
}

export interface Movie {
  id: string
  title: string
  year: number
  duration: number
  category: string
  rating: string
  synopsis: string
  poster: string
  backdrop: string
  stream: string
  type: 'hls' | 'mp4'
  license: string
  source: string
  subtitles?: Subtitle[]
  /** YouTube id of its trailer (scripts/trailers.py); empty when none was found. */
  trailer?: string
  draft?: boolean
  legacyNotice?: boolean
  /** Other titles it is known by (English, Spain), for the search (scripts/titulos-alternos.py). */
  aka?: string[]
}

export interface Category {
  id: string
  name: string
  legacyNotice?: boolean
}

export interface Episode {
  n: number
  title: string
  duration: number
  stream: string
  type: 'hls' | 'mp4'
  synopsis?: string
  subtitles?: Subtitle[]
}

export interface Season {
  n: number
  episodes: Episode[]
}

/** A series (scripts/upload-serie.py). Only profiles signed in with an email can watch them. */
export interface Series {
  id: string
  title: string
  year: number
  category: string
  rating: string
  synopsis: string
  poster: string
  backdrop: string
  aka?: string[]
  trailer?: string
  seasons: Season[]
}

export interface Catalog {
  version: number
  categories: Category[]
  movies: Movie[]
  /** Missing in catalogs from before series. */
  series?: Series[]
}

export type View =
  | { name: 'home' }
  | { name: 'details'; movie: Movie }
  | { name: 'player'; movie: Movie; startAt?: number }
  | { name: 'downloads' }
