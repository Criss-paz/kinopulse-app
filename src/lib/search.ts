import type { Movie } from '../types'

// The catalog search. Forgiving on purpose: no accents or capitals needed, one wrong letter per word
// is fine, words can be in any order or cut short ("spider homec"), and the English title or the one
// from Spain ("aka", scripts/titulos-alternos.py) finds the movie under its Latin American name.

/** Lowercase, no accents, only letters and digits separated by single spaces. */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' y ')
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim()

// Little words a title may or may not carry ("The Mask" / "La máscara"): they can't make a match fail.
const FILLER = new Set(['el', 'la', 'los', 'las', 'lo', 'de', 'del', 'y', 'a', 'en', 'un', 'una', 'the', 'of', 'and', 'an', 'to', 'in'])

// Edit distance up to max, where two swapped letters ("leyneda") count as one mistake.
function close(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false
  let before: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1)
      best = Math.min(best, cur[j])
    }
    if (best > max) return false
    before = prev
    prev = cur
  }
  return prev[b.length] <= max
}

// How well one typed word matches one word of a title: 3 the same, 2 its beginning, 1 with a typo.
function wordScore(q: string, w: string): number {
  if (q === w) return 3
  if (q.length >= 2 && w.startsWith(q)) return 2
  if (q.length < 4) return 0
  const typos = q.length >= 8 ? 2 : 1
  return close(q, w, typos) || (w.length > q.length && close(q, w.slice(0, q.length), typos)) ? 1 : 0
}

// Every meaningful typed word has to be found in the title; the score says how cleanly.
function titleScore(query: string[], title: string): number {
  const words = title.split(' ')
  let total = 0
  for (const q of query) {
    const best = Math.max(0, ...words.map((w) => wordScore(q, w)))
    if (best === 0) {
      if (FILLER.has(q)) continue
      return 0
    }
    total += best
  }
  return total
}

export interface Search {
  active: boolean
  /** 0 = not a result. Higher = better: the title first, then the other titles, then the synopsis. */
  score(m: Movie): number
}

export function makeSearch(raw: string): Search {
  const q = fold(raw)
  const words = q.split(' ').filter(Boolean)
  if (!words.length) return { active: false, score: () => 1 }
  const cache = new Map<string, number>()
  const score = (m: Movie): number => {
    const hit = cache.get(m.id)
    if (hit !== undefined) return hit
    let s = 0
    const title = fold(m.title)
    // The whole phrase inside the title beats everything ("rapido y furioso" in "Rápido y furioso 7").
    if (title.includes(q)) s = 100 + (title === q ? 50 : 0)
    else {
      const t = titleScore(words, title)
      if (t) s = 50 + t
    }
    if (!s) {
      for (const other of m.aka ?? []) {
        const a = fold(other)
        const t = a.includes(q) ? 40 : titleScore(words, a) && 20 + titleScore(words, a)
        s = Math.max(s, t)
      }
    }
    if (!s && /^\d{4}$/.test(q) && String(m.year) === q) s = 10
    // The synopsis only as a last resort and without typos: "tiburón", "zombis", "Navidad".
    if (!s && q.length >= 4) {
      const syn = ` ${fold(m.synopsis)} `
      if (words.every((w) => FILLER.has(w) || syn.includes(` ${w}`))) s = 1
    }
    cache.set(m.id, s)
    return s
  }
  return { active: true, score }
}
