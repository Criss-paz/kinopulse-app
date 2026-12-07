// Abre cada tráiler en el reproductor incrustado de YouTube, como lo hace la app, y dice cuáles no
// se dejan ver dentro de otra página (bloqueos de derechos, "Ver en YouTube", video borrado).
//
//   node scripts/revisar-trailers.mjs ID1 ID2 ...      un resultado por línea: ID<TAB>ok | ID<TAB>motivo
//   node scripts/revisar-trailers.mjs --archivo ids.txt
//
// Necesita Google Chrome instalado. scripts/trailers.py lo usa para descartar los que fallan.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const SITE = 'https://criss-paz.github.io/kinopulse-app/'
const TABS = 4

let ids = process.argv.slice(2)
if (ids[0] === '--archivo') ids = readFileSync(ids[1], 'utf8').split(/\s+/).filter(Boolean)

const port = 9800 + Math.floor(Math.random() * 150)
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${port}`, '--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required',
  `--user-data-dir=${mkdtempSync(join(tmpdir(), 'kptr-'))}`, 'about:blank',
])
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
  let n = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) pending.get(m.id)(m.result ?? {}), pending.delete(m.id)
  }
  const send = (method, params = {}) => new Promise((r) => { const i = ++n; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
  return { send, close: () => ws.close() }
}

let version
for (let i = 0; i < 60 && !version; i++) {
  await sleep(250)
  try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() } catch {}
}

// Qué muestra el reproductor: un error, o el video listo / reproduciéndose.
const PROBE = `(() => {
  const err = document.querySelector('.ytp-error, .ytp-embed-error')
  if (err && err.offsetParent !== null) return 'ERROR ' + err.innerText.replace(/\\s+/g, ' ').trim().slice(0, 160)
  const v = document.querySelector('video')
  if (v && v.readyState >= 2) return 'ok'
  return ''
})()`

async function check(id) {
  const browser = await connect(version.webSocketDebuggerUrl)
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  browser.close()
  const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.id === targetId)
  const page = await connect(t.webSocketDebuggerUrl)
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&hl=es`, referrer: SITE })
  let result = ''
  for (let i = 0; i < 24 && !result; i++) {
    await sleep(500)
    result = (await page.send('Runtime.evaluate', { expression: PROBE, returnByValue: true })).result?.value || ''
  }
  page.close()
  await fetch(`http://127.0.0.1:${port}/json/close/${targetId}`).catch(() => {})
  return result || 'ERROR no cargó'
}

const queue = [...ids]
await Promise.all(
  Array.from({ length: TABS }, async () => {
    while (queue.length) {
      const id = queue.shift()
      let r
      try { r = await check(id) } catch (e) { r = 'ERROR ' + e.message }
      console.log(`${id}\t${r}`)
    }
  }),
)
chrome.kill()
process.exit(0)
