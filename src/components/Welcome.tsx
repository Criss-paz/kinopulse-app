import { useEffect, useRef, useState } from 'react'
import { cachedProfile, pinHash, requestCode, saveProfile, verifyCode, type Profile } from '../lib/account'
import { focusFirst } from '../lib/spatial'
import { profileImage } from './Profile'

const SPLASH_MS = 1600
const PIN_LENGTH = 4
const MAX_TRIES = 5
const LOCKOUT_MS = 30 * 1000

export function PinPad({ value, onChange, onSubmit, disabled }: { value: string; onChange: (v: string) => void; onSubmit: () => void; disabled?: boolean }) {
  // The number keys also work from a keyboard or a remote with digits.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (disabled) return
      if (/^[0-9]$/.test(e.key) && value.length < PIN_LENGTH) onChange(value + e.key)
      else if (e.key === 'Backspace' && value) {
        e.preventDefault()
        onChange(value.slice(0, -1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [value, onChange, disabled])

  useEffect(() => {
    if (value.length === PIN_LENGTH) onSubmit()
  }, [value, onSubmit])

  const key = (label: string, action: () => void, autofocus = false) => (
    <button
      key={label}
      data-nav
      data-nav-autofocus={autofocus || undefined}
      disabled={disabled}
      onClick={action}
      className="kp-btn h-16 w-16 !p-0 text-2xl md:h-20 md:w-20"
    >
      {label}
    </button>
  )
  return (
    <div className="flex flex-col items-center gap-5">
      <div className="flex gap-4" aria-label={`${value.length} de ${PIN_LENGTH} números`}>
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span key={i} className={`h-4 w-4 rounded-full ${i < value.length ? 'bg-pulse-cyan' : 'bg-white/25'}`} />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <div key={d} data-nav-group={`pin-row-${Math.floor((Number(d) - 1) / 3)}`} className="contents">
            {key(d, () => value.length < PIN_LENGTH && onChange(value + d), d === '5')}
          </div>
        ))}
        <div data-nav-group="pin-row-3" className="contents">
          {key('⌫', () => onChange(value.slice(0, -1)))}
          {key('0', () => value.length < PIN_LENGTH && onChange(value + '0'))}
          {key('✓', onSubmit)}
        </div>
      </div>
    </div>
  )
}

// Forgot the PIN: a code to the profile's email, then a new PIN (or none).
function ResetPin({ profile, onDone, onCancel }: { profile: Profile; onDone: () => void; onCancel: () => void }) {
  const [step, setStep] = useState<'sending' | 'code' | 'pin'>('sending')
  const [code, setCode] = useState('')
  const [pin, setPin] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    requestCode(profile.email).then((r) => {
      if (r === 'sent') {
        setStep('code')
        setMessage(`Te enviamos un código a ${profile.email.replace(/^(.{2}).*(@.*)$/, '$1•••$2')}.`)
      } else setMessage('No se pudo enviar el código. Revisa tu conexión e inténtalo más tarde.')
      requestAnimationFrame(focusFirst)
    })
  }, [profile.email])

  const confirm = async () => {
    if (busy || code.length !== 6) return
    setBusy(true)
    const r = await verifyCode(profile.email, code)
    setBusy(false)
    if ('error' in r) setMessage('Ese código no es correcto o ya venció.')
    else {
      setStep('pin')
      setMessage('Elige tu nuevo PIN de 4 números.')
      requestAnimationFrame(focusFirst)
    }
  }

  const save = async (newPin: string | null) => {
    const p = cachedProfile() ?? profile
    const { uid, email, photo, ...rest } = p
    void email
    void photo
    const r = await saveProfile({ ...rest, prefs: { ...p.prefs, pin: newPin ? await pinHash(uid, newPin) : null } })
    if (r.ok) onDone()
    else setMessage('No se pudo guardar. Inténtalo de nuevo.')
  }

  return (
    <div className="flex flex-col items-center gap-5">
      <p className="text-center text-white/80">{message || 'Enviando el código…'}</p>
      {step === 'code' && (
        <div data-nav-group="reset-code" className="flex flex-wrap justify-center gap-3">
          <input
            data-nav
            data-nav-autofocus
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => e.key === 'Enter' && confirm()}
            placeholder="123456"
            aria-label="Código de 6 números"
            className="w-44 rounded-full bg-white/10 px-5 py-3 text-center text-2xl font-bold tracking-[0.4em] text-white outline-none focus:ring-4 focus:ring-pulse-cyan"
          />
          <button data-nav className="kp-btn kp-btn-primary" onClick={confirm} disabled={busy || code.length !== 6}>
            Confirmar
          </button>
        </div>
      )}
      {step === 'pin' && (
        <>
          <PinPad value={pin} onChange={setPin} onSubmit={() => pin.length === PIN_LENGTH && save(pin)} />
          <div data-nav-group="reset-nopin">
            <button data-nav className="kp-btn kp-btn-sm" onClick={() => save(null)}>
              Quitar el PIN
            </button>
          </div>
        </>
      )}
      <div data-nav-group="reset-cancel">
        <button data-nav className="kp-btn kp-btn-sm" onClick={onCancel}>
          Volver
        </button>
      </div>
    </div>
  )
}

/**
 * What shows when the app opens with a profile: a short "Bienvenido" that goes away on its own, or
 * (if they chose it, or set a PIN) a screen that waits for Entrar or the PIN.
 */
export default function Welcome({ onDone, skipSplash }: { onDone: () => void; skipSplash?: boolean }) {
  const profile = useRef(cachedProfile()).current
  const locked = !!profile && (profile.prefs?.welcome === 'screen' || !!profile.prefs?.pin)
  const [pin, setPin] = useState('')
  const [tries, setTries] = useState(0)
  const [lockedUntil, setLockedUntil] = useState(0)
  const [error, setError] = useState('')
  const [resetting, setResetting] = useState(false)
  const [, setTick] = useState(0)

  useEffect(() => {
    if (!profile) return onDone()
    if (!locked) {
      // Just picked in "¿Quién está viendo?": that was the welcome.
      if (skipSplash) return onDone()
      const t = window.setTimeout(onDone, SPLASH_MS)
      return () => window.clearTimeout(t)
    }
    focusFirst()
  }, [])

  useEffect(() => {
    if (!lockedUntil) return
    const t = window.setInterval(() => {
      setTick((x) => x + 1)
      if (Date.now() >= lockedUntil) {
        setLockedUntil(0)
        setTries(0)
        setError('')
      }
    }, 1000)
    return () => window.clearInterval(t)
  }, [lockedUntil])

  const check = useRef(async () => {})
  check.current = async () => {
    if (!profile?.prefs.pin || pin.length !== PIN_LENGTH) return
    if ((await pinHash(profile.uid, pin)) === profile.prefs.pin) return onDone()
    const n = tries + 1
    setTries(n)
    setPin('')
    if (n >= MAX_TRIES) {
      setLockedUntil(Date.now() + LOCKOUT_MS)
      setError('Demasiados intentos. Espera 30 segundos o usa «Olvidé mi PIN».')
    } else setError(`PIN incorrecto. Te quedan ${MAX_TRIES - n} intentos.`)
  }

  if (!profile) return null
  const waiting = lockedUntil ? Math.ceil((lockedUntil - Date.now()) / 1000) : 0

  return (
    <div data-nav-scope className="fixed inset-0 z-[80] flex flex-col items-center justify-center gap-6 overflow-y-auto bg-obsidian-950 p-6 text-center">
      <img src={profileImage(profile)} alt="" className="kp-welcome-pop h-28 w-28 rounded-full object-cover ring-4 ring-pulse-cyan/70 md:h-36 md:w-36" />
      <div className="kp-welcome-rise space-y-1">
        <p className="text-lg text-white/60">Bienvenido</p>
        <h1 className="text-4xl font-black text-white md:text-5xl">{profile.name}</h1>
      </div>
      {locked &&
        (resetting ? (
          <ResetPin profile={profile} onDone={onDone} onCancel={() => (setResetting(false), requestAnimationFrame(focusFirst))} />
        ) : profile.prefs.pin ? (
          <>
            <p className="text-white/70">{waiting ? `Espera ${waiting} s` : 'Escribe tu PIN'}</p>
            <PinPad value={pin} onChange={(v) => (setPin(v), setError(''))} onSubmit={() => check.current()} disabled={waiting > 0} />
            {error && <p className="font-medium text-pulse-amber">{error}</p>}
            <div data-nav-group="pin-forgot">
              <button data-nav className="kp-btn kp-btn-sm" onClick={() => setResetting(true)}>
                Olvidé mi PIN
              </button>
            </div>
          </>
        ) : (
          <div data-nav-group="welcome-enter">
            <button data-nav data-nav-autofocus className="kp-btn kp-btn-primary px-10" onClick={onDone}>
              Entrar
            </button>
          </div>
        ))}
    </div>
  )
}
