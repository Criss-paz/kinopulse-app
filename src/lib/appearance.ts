// How the app looks for this person: the accent color and the background behind the movie rows.
// It is kept on the device and, with a profile, also in the profile, so it follows them to other
// devices. The background photo stays on the device only: a TV wants a wide one, a phone a tall one.

export interface Appearance {
  accent: string
  background: string
}

export const ACCENTS: [id: string, label: string, rgb: string][] = [
  ['cian', 'Cian', '0 240 255'],
  ['rojo', 'Rojo', '255 69 82'],
  ['morado', 'Morado', '178 124 255'],
  ['verde', 'Verde', '52 211 153'],
  ['naranja', 'Naranja', '255 146 48'],
  ['rosa', 'Rosa', '255 102 196'],
  ['dorado', 'Dorado', '250 204 21'],
]

// Every background is dark enough that the white text always reads on it: that is why there is no
// text color to pick, a light background would leave the titles unreadable on the TV.
const svg = (body: string, size = 120) =>
  `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}' viewBox='0 0 ${size} ${size}'><g fill='none' stroke='white' stroke-opacity='0.07' stroke-width='2'>${body}</g></svg>`,
  )}")`

const BASE = 'linear-gradient(180deg, #0b0d16 0%, #090a0f 100%)'

export const BACKGROUNDS: [id: string, label: string, css: string][] = [
  ['default', 'Predeterminado', '#090A0F'],
  ['noche', 'Noche azul', 'radial-gradient(ellipse at top, #13254a 0%, #0a1024 45%, #06070d 100%)'],
  ['atardecer', 'Atardecer', 'radial-gradient(ellipse at top right, #4a1d3f 0%, #2a1030 40%, #0b0710 100%)'],
  ['bosque', 'Bosque', 'radial-gradient(ellipse at top left, #12382b 0%, #0a1f19 45%, #050b09 100%)'],
  ['vino', 'Vino', 'radial-gradient(ellipse at top, #4a0f1d 0%, #250810 45%, #0c0306 100%)'],
  ['grafito', 'Grafito', 'linear-gradient(160deg, #23262e 0%, #14161c 50%, #0a0b0f 100%)'],
  [
    'cine',
    'Cine',
    `${svg("<rect x='14' y='20' width='34' height='26' rx='3'/><path d='M14 28h34M20 20l-4 8M30 20l-4 8M40 20l-4 8'/><circle cx='88' cy='84' r='18'/><circle cx='88' cy='84' r='4'/><circle cx='88' cy='72' r='4'/><circle cx='100' cy='84' r='4'/><circle cx='76' cy='84' r='4'/><circle cx='88' cy='96' r='4'/>")}, ${BASE}`,
  ],
  [
    'estrellas',
    'Estrellas',
    `${svg("<path d='M24 14l3 7 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z'/><path d='M84 70l2 5 5 1-4 3 1 5-4-2-4 2 1-5-4-3 5-1z'/><circle cx='70' cy='24' r='1.5'/><circle cx='104' cy='40' r='1'/><circle cx='40' cy='96' r='1.5'/><circle cx='14' cy='70' r='1'/>")}, radial-gradient(ellipse at top, #121a33 0%, #07080f 100%)`,
  ],
  ['puntos', 'Puntos', `${svg("<circle cx='15' cy='15' r='2.5'/><circle cx='45' cy='45' r='2.5'/>", 60)}, ${BASE}`],
  ['ondas', 'Ondas', `${svg("<path d='M0 30 Q 15 18 30 30 T 60 30 T 90 30 T 120 30'/><path d='M0 90 Q 15 78 30 90 T 60 90 T 90 90 T 120 90'/>")}, ${BASE}`],
  ['geometrico', 'Geométrico', `${svg("<path d='M0 60 L30 0 L60 60 L90 0 L120 60 M0 60 L30 120 L60 60 L90 120 L120 60'/>")}, ${BASE}`],
  ['foto', 'Mi foto', ''],
]

const KEY = 'kp_appearance_v1'
const PHOTO_KEY = 'kp_background_photo'
const DEFAULT: Appearance = { accent: 'cian', background: 'default' }

export function getAppearance(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Appearance>
    return {
      accent: ACCENTS.some(([id]) => id === saved.accent) ? saved.accent! : DEFAULT.accent,
      background: BACKGROUNDS.some(([id]) => id === saved.background) ? saved.background! : DEFAULT.background,
    }
  } catch {
    return DEFAULT
  }
}

export function backgroundPhoto(): string | null {
  try {
    return localStorage.getItem(PHOTO_KEY)
  } catch {
    return null
  }
}

/** False when the device has no room left for the photo. */
export function setBackgroundPhoto(dataUrl: string | null): boolean {
  try {
    if (dataUrl) localStorage.setItem(PHOTO_KEY, dataUrl)
    else localStorage.removeItem(PHOTO_KEY)
    window.dispatchEvent(new Event('kp-appearance-updated'))
    return true
  } catch {
    return false
  }
}

export function applyAppearance(a: Appearance = getAppearance()) {
  const rgb = ACCENTS.find(([id]) => id === a.accent)?.[2] ?? ACCENTS[0][2]
  document.documentElement.style.setProperty('--kp-accent', rgb)
}

export function setAppearance(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a))
  } catch {
    // no storage: it applies until the app closes
  }
  applyAppearance(a)
  window.dispatchEvent(new Event('kp-appearance-updated'))
}

/** The CSS background of the home screen, or null for the plain default. */
export function backgroundCss(a: Appearance = getAppearance()): string | null {
  if (a.background === 'default') return null
  if (a.background === 'foto') {
    const photo = backgroundPhoto()
    // A dark veil on top: the posters and titles must still stand out on any photo.
    return photo ? `linear-gradient(rgba(9,10,15,0.72), rgba(9,10,15,0.82)), url("${photo}") center / cover no-repeat` : null
  }
  return BACKGROUNDS.find(([id]) => id === a.background)?.[2] ?? null
}

/** Wide on a TV or computer, tall on a phone: the shape the photo should have on this device. */
export const wideScreen = () => window.innerWidth >= window.innerHeight

// A picked photo, cropped to this screen's shape and made small enough to keep on the device.
export function fitBackgroundPhoto(file: File): Promise<string> {
  const wide = wideScreen()
  const [w, h] = wide ? [1600, 900] : [900, 1600]
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const scale = Math.max(w / img.width, h / img.height)
      const sw = w / scale
      const sh = h / scale
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      canvas.getContext('2d')!.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, w, h)
      URL.revokeObjectURL(url)
      resolve(canvas.toDataURL('image/jpeg', 0.78))
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('imagen'))
    }
    img.src = url
  })
}
