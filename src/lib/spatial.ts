// D-Pad spatial navigation engine.
// Any element with [data-nav] is focusable by arrow keys. Elements inside the last-mounted
// [data-nav-scope] are the only candidates, so overlays trap focus. [data-nav-group] marks a
// row: horizontal moves stay inside it and re-entering a row restores its last focused item.

type Dir = 'left' | 'right' | 'up' | 'down'

const KEY_DIR: Record<string, Dir> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  // Older Android TV WebViews report the D-pad with the legacy names.
  Left: 'left',
  Right: 'right',
  Up: 'up',
  Down: 'down',
}

// Some TV WebViews send e.key "Unidentified": fall back to the key code (browser arrows, or Android DPAD_*).
const CODE_DIR: Record<number, Dir> = { 37: 'left', 38: 'up', 39: 'right', 40: 'down', 19: 'up', 20: 'down', 21: 'left', 22: 'right' }

export const dirOf = (e: KeyboardEvent): Dir | undefined => KEY_DIR[e.key] ?? (e.key === 'Unidentified' || !e.key ? CODE_DIR[e.keyCode] : undefined)

const lastInGroup = new Map<string, HTMLElement>()

function scopeRoot(): ParentNode {
  const scopes = document.querySelectorAll<HTMLElement>('[data-nav-scope]')
  return scopes.length ? scopes[scopes.length - 1] : document
}

function candidates(): HTMLElement[] {
  return Array.from(scopeRoot().querySelectorAll<HTMLElement>('[data-nav]')).filter((el) => {
    if ((el as HTMLButtonElement).disabled) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0
  })
}

const groupOf = (el: Element | null) => el?.closest<HTMLElement>('[data-nav-group]')?.dataset.navGroup

export function focusEl(el: HTMLElement) {
  el.focus({ preventScroll: true })
  // Instant scroll: on TV WebViews a smooth scroll is cut short by the next key press, so one
  // press never finished the move and the row needed several presses to catch up.
  if (el.closest('header')) window.scrollTo({ top: 0, behavior: 'auto' })
  else el.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'center' })
}

export function focusFirst() {
  const list = candidates()
  const target = list.find((el) => el.hasAttribute('data-nav-autofocus')) ?? list[0]
  if (target) focusEl(target)
}

function move(dir: Dir): boolean {
  const list = candidates()
  const cur = document.activeElement as HTMLElement | null
  if (!cur || !list.includes(cur)) {
    focusFirst()
    return true
  }
  const a = cur.getBoundingClientRect()
  const ax = a.left + a.width / 2
  const ay = a.top + a.height / 2
  const curGroup = groupOf(cur)
  const horizontal = dir === 'left' || dir === 'right'

  const found: { el: HTMLElement; primary: number; cross: number }[] = []
  for (const el of list) {
    if (el === cur) continue
    if (horizontal && curGroup && groupOf(el) !== curGroup) continue
    const b = el.getBoundingClientRect()
    const bx = b.left + b.width / 2
    const by = b.top + b.height / 2
    const primary = dir === 'right' ? b.left - a.right + 1 : dir === 'left' ? a.left - b.right + 1 : dir === 'down' ? b.top - a.bottom + 1 : a.top - b.bottom + 1
    if (primary < -4) continue
    const along = dir === 'right' ? bx - ax : dir === 'left' ? ax - bx : dir === 'down' ? by - ay : ay - by
    if (along <= 0) continue
    found.push({ el, primary: Math.max(primary, 0), cross: horizontal ? Math.abs(by - ay) : Math.abs(bx - ax) })
  }
  if (!found.length) return false

  let best: HTMLElement
  if (horizontal) {
    best = found.reduce((x, y) => (y.primary + y.cross * 2 < x.primary + x.cross * 2 ? y : x)).el
  } else {
    // Up and down always land on the nearest row, wherever its items sit sideways. Weighing the
    // sideways distance let a far row (the top bar) win over the row just above when that row
    // was scrolled to the other side, so "up" from deep in a row jumped to the top of the page.
    const nearest = Math.min(...found.map((f) => f.primary))
    const row = found.filter((f) => f.primary <= nearest + a.height / 2)
    best = row.reduce((x, y) => (y.cross < x.cross ? y : x)).el
  }

  // Entering another row: restore that row's remembered item when it is still on screen.
  const g = groupOf(best)
  if (!horizontal && g && g !== curGroup) {
    const remembered = lastInGroup.get(g)
    if (remembered && remembered.isConnected && list.includes(remembered)) best = remembered
  }
  focusEl(best)
  return true
}

export function initSpatialNav(onBack: () => void) {
  const onFocus = (e: FocusEvent) => {
    const el = e.target as HTMLElement
    const g = groupOf(el)
    if (g && el.hasAttribute?.('data-nav')) lastInGroup.set(g, el)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return
    const dir = dirOf(e)
    if (dir) {
      const t = e.target as HTMLElement
      if ((t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && (dir === 'left' || dir === 'right')) return
      // Always swallow the key, even with no target in that direction: otherwise the TV's own
      // focus search takes over and jumps to whatever is above, usually the sticky top bar.
      e.preventDefault()
      move(dir)
      return
    }
    const typing = ['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)
    if (e.key === 'Escape' || (e.key === 'Backspace' && !typing) || e.key === 'GoBack' || e.key === 'BrowserBack') {
      e.preventDefault()
      onBack()
    }
  }
  window.addEventListener('keydown', onKey)
  document.addEventListener('focusin', onFocus)
  return () => {
    window.removeEventListener('keydown', onKey)
    document.removeEventListener('focusin', onFocus)
  }
}
