// KinoPulse usage stats (Cloudflare Worker + D1).
//
//   POST /ping   {id, platform, version, watching}   anonymous heartbeat, one per minute while the app is open
//   POST /play   {id, movie}                         a movie was actually watched (not just opened)
//   POST /report {id, movie, kind, platform}         a movie failed to play, or the viewer reported a problem with it
//   GET  /top                                        ids of the most watched movies of the last 30 days (public, no counts)
//   POST /suggest {id, text}  (Bearer <token>)       a movie a signed-in viewer would like added (a few per device and day)
//   POST /suggest/done {sid}  (admin password)       mark a suggestion as handled, so it leaves the list
//   POST /rate   {id, movie, stars}                  this device's 1-5 stars for a movie (0 takes them back)
//   GET  /ratings                                    average and count of every rated movie (public)
//   GET  /movie?id=kp_x&device=UUID                  a movie's rating, this device's stars and its comments
//   POST /comment {id, movie, name, text}            a comment; goes up at once unless the word filter hides it
//   POST /comment/delete {id, cid}                   the author takes down their own comment
//   POST /comment/moderate {cid, action, text?, reason?}  (admin password) remove, restore or edit-and-restore
//   POST /account/code {email}                       send a 6-digit code to confirm the email (Brevo)
//   POST /account/verify {email, code}               with the right code: a session token and the profile
//   GET  /account   POST /account {name, avatar, photo?, genres, favorites, notify}   (Authorization: Bearer <token>)
//   POST /account/logout   POST /account/delete       (Bearer <token>)
//   POST /account/watch {device, movie|null}  (Bearer <token>)  this player is open (every minute) or closed;
//        409 when the profile already has another player open, 403 when its permissions leave that out
//   GET  /admin/accounts                 (admin password)  every profile: state, permissions, devices, what it watches
//   POST /admin/account {uid, disabled?, perms?}  (admin password)  turn a profile off/on or change what it may use
//   POST /admin/session/revoke {uid, sid?}  (admin password)  sign out one device (sid) or all of them
//   GET  /photo?u=UID&v=N                            a profile photo (public, cached)
//   GET  /unsubscribe?u=TOKEN&t=requests|weekly|new|all   the link at the bottom of every mail
//   POST /account/photo/remove {uid}  (admin password)  take down a profile photo
//   cron (wrangler.toml): daily, mails new releases to whoever asked, and the weekly digest to a seventh of the profiles
//   POST /sync   {id, code?, data}                   save a device's progress and list; without code, makes a new one
//   GET  /sync?code=XXXXXXXX                         what was saved under that code
//   POST /party/create {movie}  (Bearer <token>)    a "Ver juntos" room for that movie: its 6-character code
//   GET  /party/info?code=XXXXXX                    the room's movie and how many are in it
//   GET  /party/ws?code=XXXXXX[&kids=1&name=&avatar=]   the room's live connection (WebSocket, see party.js);
//        the session token goes as the WebSocket subprotocol ['kp', token], never in the URL
//   GET  /stats?from=YYYY-MM-DD&to=YYYY-MM-DD        everything the admin panel shows, for that range of days
//        Authorization: Bearer <password>             (default: the last 7 days)
//
// Days are counted in local time, TZ_OFFSET_MIN minutes from UTC (wrangler.toml; -360 = Central America).
// Before that setting existed they were UTC days, so the oldest history may be shifted by those hours.
//
// The device id is a random UUID the app makes up on first launch: it identifies an install, not a
// person. No IP, name or account is stored. The admin password lives only here, as the
// ADMIN_PASSWORD secret — the app's code is public, so it must never be checked on the client.

const ONLINE_WINDOW_S = 150 // a device is "online" if it pinged within this many seconds (pings come every 60)
const MAX_FAILS = 10 // wrong passwords allowed per IP...
const FAIL_WINDOW_S = 15 * 60 // ...in this window
const DAY_S = 86400

import { PartyRoom, ROOM_CODE } from './party.js'
export { PartyRoom }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MOVIE = /^kp_\d{1,6}$/
const PLATFORMS = ['tv', 'android', 'pwa', 'web']
// err_* are sent by the player on its own when a movie fails; the rest are picked by the viewer.
const REPORT_KINDS = ['err_network', 'err_decode', 'err_format', 'no_carga', 'tirones', 'audio', 'subtitulos', 'otro']
// Sync codes: 8 characters, without the ones that get confused when read aloud or typed (0/O, 1/I).
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE = /^[A-HJ-NP-Z2-9]{8}$/
const MAX_SYNC_CHARS = 200000
const MAX_RANGE_DAYS = 120
const MAX_SUGGESTION_CHARS = 200
const MAX_SUGGESTIONS_PER_DAY = 5 // per device
const DAY = /^\d{4}-\d{2}-\d{2}$/

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS devices (
     id TEXT PRIMARY KEY, platform TEXT NOT NULL, version TEXT NOT NULL,
     first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, watching TEXT)`,
  `CREATE INDEX IF NOT EXISTS devices_last_seen ON devices (last_seen)`,
  `CREATE TABLE IF NOT EXISTS daily (day TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (day, id)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS plays (movie TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (movie, day)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS auth_fails (ip TEXT NOT NULL, ts INTEGER NOT NULL)`,
  // One row per device, movie, kind and day: the same device repeating a report does not inflate the count.
  `CREATE TABLE IF NOT EXISTS reports (day TEXT NOT NULL, id TEXT NOT NULL, movie TEXT NOT NULL, kind TEXT NOT NULL, platform TEXT NOT NULL,
     PRIMARY KEY (day, id, movie, kind)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS sync (code TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL)`,
  // Who came each day and from what: kind of device (phone, tablet, tv, pc) and browser (or the app).
  `CREATE TABLE IF NOT EXISTS suggestions (sid INTEGER PRIMARY KEY, day TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL,
     created INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS suggestions_day_id ON suggestions (day, id)`,
  `CREATE TABLE IF NOT EXISTS visits (day TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, browser TEXT NOT NULL,
     PRIMARY KEY (day, id)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS ratings (movie TEXT NOT NULL, id TEXT NOT NULL, stars INTEGER NOT NULL, updated INTEGER NOT NULL,
     PRIMARY KEY (movie, id)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS comments (cid INTEGER PRIMARY KEY, movie TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL,
     created INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0, original TEXT,
     removed INTEGER NOT NULL DEFAULT 0, removed_by TEXT, reason TEXT, removed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS comments_movie ON comments (movie, removed, created)`,
  `CREATE INDEX IF NOT EXISTS comments_id ON comments (id, created)`,
  // Ver juntos: one row per room, for the admin panel. `members` is who is in it now, `peak` the most at once.
  `CREATE TABLE IF NOT EXISTS parties (code TEXT PRIMARY KEY, movie TEXT NOT NULL, day TEXT NOT NULL, host TEXT NOT NULL,
     created INTEGER NOT NULL, members INTEGER NOT NULL DEFAULT 0, peak INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL, ended INTEGER)`,
  `CREATE INDEX IF NOT EXISTS parties_day ON parties (day)`,
]
// Columns added after the first deploy. ALTER fails once the column exists, and that is fine.
const MIGRATIONS = [`ALTER TABLE devices ADD COLUMN kind TEXT`, `ALTER TABLE devices ADD COLUMN browser TEXT`]

// Tables are created on the first request of each isolate, so deploying needs no migration step.
let ready
const ensureSchema = (db) =>
  (ready ??= db
    .batch([...SCHEMA, ...ACCOUNT_SCHEMA].map((q) => db.prepare(q)))
    .then(() => Promise.all([...MIGRATIONS, ...ACCOUNT_MIGRATIONS].map((q) => db.prepare(q).run().catch(() => undefined))))
    .catch((e) => ((ready = undefined), Promise.reject(e))))

const now = () => Math.floor(Date.now() / 1000)
let offsetS = 0 // set from env.TZ_OFFSET_MIN on every request
const dayOf = (ts) => new Date((ts + offsetS) * 1000).toISOString().slice(0, 10)
// Seconds since the epoch at the local midnight that starts that day.
const startOf = (day) => Date.parse(`${day}T00:00:00Z`) / 1000 - offsetS
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_S * 1000).toISOString().slice(0, 10)

// The app inside a TV or phone reports its platform; in a browser, the user agent says the rest.
function kindOf(platform, ua) {
  if (platform === 'tv') return 'tv'
  if (platform === 'android') return 'phone'
  if (/SmartTV|SMART-TV|Tizen|Web0S|webOS|HbbTV|BRAVIA|AFT\w|CrKey/i.test(ua)) return 'tv'
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet'
  if (/Mobi|iPhone|iPod|Android/i.test(ua)) return 'phone'
  return 'pc'
}

function browserOf(platform, ua) {
  if (platform === 'tv' || platform === 'android') return 'App KinoPulse'
  if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet'
  if (/Edg(e|A|iOS)?\//i.test(ua)) return 'Edge'
  if (/OPR\/|Opera/i.test(ua)) return 'Opera'
  if (/Firefox|FxiOS/i.test(ua)) return 'Firefox'
  if (/CriOS|Chrome\//i.test(ua)) return 'Chrome'
  if (/Safari\//i.test(ua)) return 'Safari'
  return 'Otro'
}

function cors(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim())
  if (!allowed.includes('*') && !allowed.includes(origin)) return null
  return {
    'Access-Control-Allow-Origin': allowed.includes('*') ? '*' : origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

async function sameSecret(a, b) {
  // Compare digests, not the strings: the time taken must not reveal how many characters matched.
  const enc = new TextEncoder()
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))])
  const u = new Uint8Array(x)
  const v = new Uint8Array(y)
  let diff = 0
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i]
  return diff === 0
}

async function readBody(request, maxChars = 500) {
  // The app sends JSON as text/plain so the browser skips the CORS preflight on every heartbeat.
  const text = await request.text()
  if (text.length > maxChars) return null
  try {
    const body = JSON.parse(text)
    return body && typeof body === 'object' ? body : null
  } catch {
    return null
  }
}

async function ping(db, body, ua) {
  const { id, platform, version, watching } = body
  if (!UUID.test(id) || !PLATFORMS.includes(platform)) return false
  const ver = String(version ?? '').slice(0, 20)
  const movie = typeof watching === 'string' && MOVIE.test(watching) ? watching : null
  const kind = kindOf(platform, ua)
  const browser = browserOf(platform, ua)
  const ts = now()
  await db.batch([
    db
      .prepare(
        `INSERT INTO devices (id, platform, version, first_seen, last_seen, watching, kind, browser) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7)
         ON CONFLICT (id) DO UPDATE SET platform = ?2, version = ?3, last_seen = ?4, watching = ?5, kind = ?6, browser = ?7`,
      )
      .bind(id, platform, ver, ts, movie, kind, browser),
    db.prepare(`INSERT OR IGNORE INTO daily (day, id) VALUES (?1, ?2)`).bind(dayOf(ts), id),
    db
      .prepare(`INSERT INTO visits (day, id, kind, browser) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (day, id) DO UPDATE SET kind = ?3, browser = ?4`)
      .bind(dayOf(ts), id, kind, browser),
  ])
  return true
}

async function play(db, body) {
  const { id, movie } = body
  if (!UUID.test(id) || !MOVIE.test(movie)) return false
  await db
    .prepare(`INSERT INTO plays (movie, day, n) VALUES (?1, ?2, 1) ON CONFLICT (movie, day) DO UPDATE SET n = n + 1`)
    .bind(movie, dayOf(now()))
    .run()
  return true
}

async function report(db, body) {
  const { id, movie, kind, platform } = body
  if (!UUID.test(id) || !MOVIE.test(movie) || !REPORT_KINDS.includes(kind) || !PLATFORMS.includes(platform)) return false
  await db.prepare(`INSERT OR IGNORE INTO reports (day, id, movie, kind, platform) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(dayOf(now()), id, movie, kind, platform).run()
  return true
}

async function suggest(db, body, ua, request) {
  const { id, text } = body
  if (!UUID.test(id) || typeof text !== 'string') return false
  // Plain text only: control characters out, spaces collapsed.
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SUGGESTION_CHARS)
  if (clean.length < 2) return false
  // Only profiles with an email may ask for movies.
  const account = await accountFrom(request, db)
  if (!account || !parsePerms(account.perms).requests) return false
  const ts = now()
  const day = dayOf(ts)
  const { n } = await db.prepare(`SELECT COUNT(*) AS n FROM suggestions WHERE day = ?1 AND id = ?2`).bind(day, id).first()
  if (n >= MAX_SUGGESTIONS_PER_DAY) return false
  await db.prepare(`INSERT INTO suggestions (day, id, text, created, uid) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(day, id, clean, ts, account.uid).run()
  return true
}

async function top(db) {
  const { results } = await db
    .prepare(`SELECT movie FROM plays WHERE day >= ?1 GROUP BY movie ORDER BY SUM(n) DESC LIMIT 20`)
    .bind(dayOf(now() - 29 * DAY_S))
    .all()
  return results.map((r) => r.movie)
}

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('')
}

// Returns the code the data was saved under, or null if the request is invalid or the code unknown.
async function syncSave(db, body) {
  const { id, code, data } = body
  if (!UUID.test(id) || !data || typeof data !== 'object') return null
  const text = JSON.stringify(data)
  const ts = now()
  if (code !== undefined) {
    if (!CODE.test(code)) return null
    const done = await db.prepare(`UPDATE sync SET data = ?2, updated = ?3 WHERE code = ?1`).bind(code, text, ts).run()
    return done.meta.changes ? code : null
  }
  const fresh = newCode()
  await db.batch([
    // A device owns one code at a time, and codes nobody has used in a year are dropped.
    db.prepare(`DELETE FROM sync WHERE owner = ?1 OR updated < ?2`).bind(id, ts - 365 * DAY_S),
    db.prepare(`INSERT INTO sync (code, owner, data, updated) VALUES (?1, ?2, ?3, ?4)`).bind(fresh, id, text, ts),
  ])
  return fresh
}

// The profile's sync code: the one it already has, or else the one this device offers (adopted if it
// exists). null = neither: the device makes one and offers it.
async function accountSync(db, account, body) {
  const exists = async (code) => CODE.test(code || '') && !!(await db.prepare(`SELECT 1 FROM sync WHERE code = ?1`).bind(code).first())
  if (await exists(account.sync_code)) return account.sync_code
  if (!(await exists(body?.code))) return null
  await db.prepare(`UPDATE accounts SET sync_code = ?2 WHERE uid = ?1`).bind(account.uid, body.code).run()
  return body.code
}

async function syncLoad(db, code) {
  if (!CODE.test(code || '')) return null
  const row = await db.prepare(`SELECT data, updated FROM sync WHERE code = ?1`).bind(code).first()
  return row ? { data: JSON.parse(row.data), updated: row.updated } : null
}

// ---- Ratings and comments ----
//
// Comments go up at once. The only check is a word filter: a comment with an insult is kept but
// hidden, with who hid it and why, so the admin panel can restore it as it was or with the word fixed.

// Whole words, compared without accents, case or repeated letters, and with the usual digit swaps
// (put0, p3ndejo). A trailing * matches any ending (pendej* = pendejo, pendejos, pendejada). Words that
// are also movie titles or ordinary speech (idiota, estúpido, retrasado, vergüenza) stay out on purpose.
const BAD_WORDS = [
  'puta', 'putas', 'puto', 'putos', 'putita', 'putito', 'putazo', 'hijueput*', 'hijodeput*', 'hdp', 'hdps', 'hpta', 'ptm', 'ctm', 'csm', 'cdtm', 'alv',
  'mierd*', 'verga', 'vergas', 'vergon', 'vergazo', 'vergaz*', 'vergueo', 'verguer*', 'pija', 'pijas', 'culer*', 'culo', 'culos', 'pendej*', 'cabron*', 'chingad*', 'chingar', 'chingue', 'chinguen', 'chingo',
  'joder', 'jodete', 'jodan', 'coño', 'malparid*', 'gonorrea', 'marica', 'maricas', 'maricon*', 'mariconad*', 'mamaguev*', 'mamahuev*', 'mamaverg*', 'cerot*', 'zorra', 'zorras',
  'perra', 'perras', 'cagad*', 'imbecil*', 'naco', 'nacos',
  'follar', 'follen', 'cojer', 'pene', 'tetas', 'semen', 'porno', 'mamada', 'mamadas', 'pajer*', 'malnacid*', 'webon*', 'huevon*', 'guevon*',
  'fuck*', 'shit', 'bitch*', 'asshole', 'nigga*', 'nigger*', 'motherfuck*', 'cunt',
]

const LEET = { 0: 'o', '@': 'a', 4: 'a', $: 's', 5: 's', 3: 'e', 1: 'i', 7: 't' }
const normalizeWord = (w) =>
  w
    .toLowerCase()
    .replace(/ñ/g, '\u0001')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\u0001/g, 'ñ')
    .replace(/[0@4$5317]/g, (c) => LEET[c])
    .replace(/(.)\1+/g, '$1')

const BAD_EXACT = new Set(BAD_WORDS.filter((w) => !w.endsWith('*')).map(normalizeWord))
const BAD_STEMS = BAD_WORDS.filter((w) => w.endsWith('*')).map((w) => normalizeWord(w.slice(0, -1)))

// The insults found in a text, as written; empty when it is clean.
function badWordsIn(text) {
  const found = []
  for (const raw of text.split(/[^\p{L}\p{N}@$]+/u)) {
    if (!raw) continue
    const w = normalizeWord(raw)
    if (BAD_EXACT.has(w) || BAD_STEMS.some((s) => w.startsWith(s))) found.push(raw)
  }
  return [...new Set(found)]
}

const MAX_COMMENT_CHARS = 500
const MAX_NAME_CHARS = 30
const MAX_COMMENTS_PER_DAY = 15 // per device
const cleanText = (s, max) =>
  String(s ?? '')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max)

async function rate(db, body) {
  const { id, movie, stars } = body
  if (!UUID.test(id) || !MOVIE.test(movie) || !Number.isInteger(stars) || stars < 0 || stars > 5) return false
  if (stars === 0) await db.prepare(`DELETE FROM ratings WHERE movie = ?1 AND id = ?2`).bind(movie, id).run()
  else
    await db
      .prepare(`INSERT INTO ratings (movie, id, stars, updated) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (movie, id) DO UPDATE SET stars = ?3, updated = ?4`)
      .bind(movie, id, stars, now())
      .run()
  return true
}

// Average and count of every rated movie, for the cards and the "best rated" row.
async function ratings(db) {
  const { results } = await db.prepare(`SELECT movie, ROUND(AVG(stars), 2) AS avg, COUNT(*) AS n FROM ratings GROUP BY movie`).all()
  return results
}

// A movie's page: its rating, this device's own stars, and the visible comments (newest first).
// Device ids are never sent back: "mine" tells the app which comments it may delete.
async function movieInfo(db, movie, device, env) {
  if (!MOVIE.test(movie)) return null
  const me = UUID.test(device ?? '') ? device : ''
  const [summary, mine, comments] = await db.batch([
    db.prepare(`SELECT ROUND(AVG(stars), 2) AS avg, COUNT(*) AS n FROM ratings WHERE movie = ?1`).bind(movie),
    db.prepare(`SELECT stars FROM ratings WHERE movie = ?1 AND id = ?2`).bind(movie, me),
    db
      .prepare(
        `SELECT c.cid, c.name, c.text, c.created, c.edited, c.id = ?2 AS mine, r.stars, a.uid, a.avatar, a.photo_v, a.photo IS NOT NULL AS has_photo
         FROM comments c
         LEFT JOIN ratings r ON r.movie = c.movie AND r.id = c.id
         LEFT JOIN accounts a ON a.uid = c.uid
         WHERE c.movie = ?1 AND c.removed = 0 ORDER BY c.created DESC LIMIT 200`,
      )
      .bind(movie, me),
  ])
  return {
    avg: summary.results[0].avg ?? 0,
    n: summary.results[0].n ?? 0,
    mine: mine.results[0]?.stars ?? 0,
    comments: comments.results.map(({ uid, avatar, photo_v, has_photo, ...c }) => ({
      ...c,
      mine: !!c.mine,
      edited: !!c.edited,
      avatar: avatar ?? null,
      photo: has_photo ? photoUrl(env, uid, photo_v) : null,
    })),
  }
}

// {cid} when it went up, {blocked: [words]} when the filter hid it, {limit} when this device wrote
// too many today, or null if the request is invalid.
async function comment(db, body, account) {
  const { id, movie } = body
  if (!UUID.test(id) || !MOVIE.test(movie)) return null
  const name = account ? account.name : cleanText(body.name, MAX_NAME_CHARS).replace(/\n/g, ' ')
  const text = cleanText(body.text, MAX_COMMENT_CHARS)
  if (name.length < 2 || text.length < 2) return null
  const ts = now()
  const { n } = await db.prepare(`SELECT COUNT(*) AS n FROM comments WHERE id = ?1 AND created >= ?2`).bind(id, ts - DAY_S).first()
  if (n >= MAX_COMMENTS_PER_DAY) return { limit: true }
  const bad = badWordsIn(`${name} ${text}`)
  const removed = bad.length > 0
  const row = await db
    .prepare(
      `INSERT INTO comments (movie, id, name, text, created, removed, removed_by, reason, removed_at, uid)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) RETURNING cid`,
    )
    .bind(movie, id, name, text, ts, removed ? 1 : 0, removed ? 'Filtro automático' : null, removed ? `Groserías: ${bad.join(', ')}` : null, removed ? ts : null, account?.uid ?? null)
    .first()
  return removed ? { blocked: bad } : { cid: row.cid }
}

// The author takes down their own comment.
async function uncomment(db, body) {
  const { id, cid } = body
  if (!UUID.test(id) || !Number.isInteger(cid)) return false
  await db
    .prepare(
      `UPDATE comments SET removed = 1, removed_by = 'El autor', reason = 'Lo borró quien lo escribió', removed_at = ?3
       WHERE cid = ?1 AND id = ?2 AND removed = 0`,
    )
    .bind(cid, id, now())
    .run()
  return true
}

// Admin: hide a comment, bring it back as it was, or bring it back with the text fixed (the original
// is kept the first time it is edited).
async function moderate(db, body) {
  const { cid, action } = body
  if (!Number.isInteger(cid)) return false
  if (action === 'remove') {
    const reason = cleanText(body.reason, 200) || 'Sin motivo'
    await db
      .prepare(`UPDATE comments SET removed = 1, removed_by = 'Administrador', reason = ?2, removed_at = ?3 WHERE cid = ?1`)
      .bind(cid, reason, now())
      .run()
  } else if (action === 'restore') {
    await db.prepare(`UPDATE comments SET removed = 0 WHERE cid = ?1`).bind(cid).run()
  } else if (action === 'edit') {
    const text = cleanText(body.text, MAX_COMMENT_CHARS)
    if (text.length < 2) return false
    await db.prepare(`UPDATE comments SET original = COALESCE(original, text), text = ?2, edited = 1, removed = 0 WHERE cid = ?1`).bind(cid, text).run()
  } else return false
  return true
}

// For the admin panel: every email that asked for a code, confirmed or not, with its profile today.
async function emailsForAdmin(db) {
  // Profiles made before this list existed enter it with their creation date.
  await db.prepare(`INSERT OR IGNORE INTO email_log (email, first_requested, last_requested, verified_at) SELECT email, created, created, created FROM accounts`).run()
  const { results } = await db
    .prepare(
      `SELECT l.email, l.first_requested, l.verified_at, a.name, a.created, a.n_requests, a.n_weekly, a.n_new,
              (SELECT COUNT(*) FROM sessions s WHERE s.uid = a.uid) AS sessions
       FROM email_log l LEFT JOIN accounts a ON a.email = l.email ORDER BY COALESCE(l.verified_at, l.first_requested) DESC LIMIT 500`,
    )
    .all()
  return results
}

// For the admin panel: the hidden comments (with who hid them and why) and the latest visible ones.
async function commentsForAdmin(db) {
  const cols = `cid, movie, name, text, original, created, edited, removed_by, reason, removed_at, uid`
  const [removed, recent, totals] = await db.batch([
    db.prepare(`SELECT ${cols} FROM comments WHERE removed = 1 ORDER BY removed_at DESC LIMIT 100`),
    db.prepare(`SELECT ${cols} FROM comments WHERE removed = 0 ORDER BY created DESC LIMIT 60`),
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM comments WHERE removed = 0) AS visible, (SELECT COUNT(*) FROM comments WHERE removed = 1) AS hidden,
              (SELECT COUNT(*) FROM ratings) AS ratings`,
    ),
  ])
  return { removed: removed.results, recent: recent.results, ...totals.results[0] }
}

// ---- Profiles ----
//
// A profile is optional and hangs off a verified email: the app asks for a 6-digit code sent by mail
// (Brevo) and, with the right one, gets a session token it keeps. The token is stored here only as
// its SHA-256, like the codes. The email is used for the notices the person turned on, nothing else,
// and every mail carries a link that turns them off without signing in.

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i
const CODE_TTL_S = 15 * 60
const MAX_CODES_PER_HOUR = 5 // per email and per IP
const MAX_CODE_TRIES = 5
const MAX_PHOTO_CHARS = 150000 // the app sends a 256 px JPEG, about 20-40 KB as a data URL
const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/
const AVATAR = /^[a-z]{2,20}$/
const GENRE = /^[a-z_]{2,30}$/
const MAX_GENRES = 12
const MAX_FAVORITES = 20

const ACCOUNT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (uid TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT 'perro',
     photo TEXT, photo_v INTEGER NOT NULL DEFAULT 0, genres TEXT NOT NULL DEFAULT '[]', favorites TEXT NOT NULL DEFAULT '[]',
     n_requests INTEGER NOT NULL DEFAULT 1, n_weekly INTEGER NOT NULL DEFAULT 1, n_new INTEGER NOT NULL DEFAULT 1,
     unsub TEXT NOT NULL UNIQUE, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, uid TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_uid ON sessions (uid)`,
  `CREATE TABLE IF NOT EXISTS email_codes (email TEXT NOT NULL, ip TEXT NOT NULL, code_hash TEXT NOT NULL, expires INTEGER NOT NULL,
     tries INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS email_codes_email ON email_codes (email, created)`,
  // Every movie the catalog has had, with when it first showed up: what the notices are made from.
  `CREATE TABLE IF NOT EXISTS known_movies (id TEXT PRIMARY KEY, title TEXT NOT NULL, year INTEGER NOT NULL, poster TEXT,
     first_seen INTEGER NOT NULL, announced INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS mail_log (ts INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, ok INTEGER NOT NULL)`,
  // Every email that asked for a code, and when it was confirmed. It stays after signing out or turning
  // the notices off; only deleting the profile removes it.
  `CREATE TABLE IF NOT EXISTS email_log (email TEXT PRIMARY KEY, first_requested INTEGER NOT NULL, last_requested INTEGER NOT NULL,
     verified_at INTEGER)`,
  // The players open now with each profile, one row per device: at most MAX_SCREENS at once.
  `CREATE TABLE IF NOT EXISTS screens (uid TEXT NOT NULL, device TEXT NOT NULL, movie TEXT NOT NULL, last INTEGER NOT NULL,
     PRIMARY KEY (uid, device)) WITHOUT ROWID`,
]
const ACCOUNT_MIGRATIONS = [
  `ALTER TABLE comments ADD COLUMN uid TEXT`,
  `ALTER TABLE suggestions ADD COLUMN uid TEXT`,
  // Appearance and how the app opens: {accent, background, welcome, pin}. pin is the SHA-256 of uid:PIN.
  `ALTER TABLE accounts ADD COLUMN prefs TEXT NOT NULL DEFAULT '{}'`,
  // The sync code (progress, "Mi lista", seen) that goes with the profile to every device it signs in on.
  `ALTER TABLE accounts ADD COLUMN sync_code TEXT`,
  // When this profile last got the weekly digest (each one has its own day of the week).
  `ALTER TABLE accounts ADD COLUMN weekly_last INTEGER`,
  // The admin can turn a profile off (it can't sign in or use its sessions) and choose what it may use.
  `ALTER TABLE accounts ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE accounts ADD COLUMN perms TEXT NOT NULL DEFAULT '{}'`,
  // Which device each session is on, what kind it is, and when it was last used (for the admin panel).
  `ALTER TABLE sessions ADD COLUMN device TEXT`,
  `ALTER TABLE sessions ADD COLUMN label TEXT`,
  `ALTER TABLE sessions ADD COLUMN last INTEGER`,
]

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(24)))
const sixDigits = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0')
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const parseList = (s) => {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

// The profile as the app sees it (the email is the person's own, so it is sent back to them).
function profileOf(a, env) {
  return {
    uid: a.uid,
    email: a.email,
    name: a.name,
    avatar: a.avatar,
    photo: a.photo ? photoUrl(env, a.uid, a.photo_v) : null,
    genres: parseList(a.genres),
    favorites: parseList(a.favorites),
    notify: { requests: !!a.n_requests, weekly: !!a.n_weekly, new: !!a.n_new },
    prefs: parsePrefs(a.prefs),
    perms: parsePerms(a.perms),
  }
}

const PREF_ID = /^[a-z]{2,20}$/
const WELCOME = ['splash', 'screen']
function parsePrefs(raw) {
  let p = {}
  try {
    p = typeof raw === 'string' ? JSON.parse(raw) : raw ?? {}
  } catch {
    p = {}
  }
  return {
    accent: PREF_ID.test(p.accent ?? '') ? p.accent : 'cian',
    background: PREF_ID.test(p.background ?? '') ? p.background : 'default',
    welcome: WELCOME.includes(p.welcome) ? p.welcome : 'splash',
    pin: /^[0-9a-f]{64}$/.test(p.pin ?? '') ? p.pin : null,
    // +18 movies ask for the PIN before playing (only meaningful with a PIN).
    adultLock: !!p.adultLock && /^[0-9a-f]{64}$/.test(p.pin ?? ''),
  }
}

// What a profile may use. Everything is on unless the admin turned it off.
const PERMS = ['movies', 'series', 'parties', 'customize', 'requests']
function parsePerms(raw) {
  let p = {}
  try {
    p = typeof raw === 'string' ? JSON.parse(raw) : raw ?? {}
  } catch {
    p = {}
  }
  return Object.fromEntries(PERMS.map((k) => [k, p?.[k] !== false]))
}

const workerUrl = (env) => (env.WORKER_URL || 'https://kinopulse-stats.kinopulse.workers.dev').replace(/\/$/, '')
const photoUrl = (env, uid, v) => `${workerUrl(env)}/photo?u=${uid}&v=${v}`

const accountFrom = (request, db) => accountByToken(db, (request.headers.get('Authorization') || '').replace(/^Bearer /, ''))

// A turned-off profile's sessions stop working at once (and work again if it is turned back on).
async function accountByToken(db, token) {
  if (!/^[0-9a-f]{48}$/.test(token)) return null
  const hash = await sha256(token)
  const a = await db
    .prepare(`SELECT a.*, s.last AS session_last FROM sessions s JOIN accounts a ON a.uid = s.uid WHERE s.token_hash = ?1 AND a.disabled = 0`)
    .bind(hash)
    .first()
  // When the device last used it, for the admin panel: at most one write an hour per session.
  const ts = now()
  if (a && (a.session_last ?? 0) < ts - 3600) await db.prepare(`UPDATE sessions SET last = ?2 WHERE token_hash = ?1`).bind(hash, ts).run()
  return a
}

// ---- Mail (Brevo) ----

const MAIL_STYLE = `font-family:Arial,Helvetica,sans-serif;color:#1c2230;line-height:1.5`

function mailPage(env, title, body, unsubKind) {
  const app = env.APP_URL || 'https://kinopulse.vercel.app'
  const unsub = unsubKind
    ? `<p style="font-size:12px;color:#7a8394;margin-top:28px">¿No quieres recibir estos correos?
       <a href="${workerUrl(env)}/unsubscribe?u={{params.unsub}}&t=${unsubKind}" style="color:#7a8394">Darse de baja</a></p>`
    : ''
  return `<!doctype html><html><body style="margin:0;background:#f4f5f8">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f8"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;${MAIL_STYLE}">
  <tr><td style="background:#090a0f;border-radius:16px 16px 0 0;padding:18px 24px">
    <a href="${app}" style="text-decoration:none;font-size:22px;font-weight:900;color:#ffffff">
      <img src="${app}/pwa-192x192.png" width="36" height="36" alt="" style="vertical-align:middle;border-radius:8px;margin-right:10px;border:0">Kino<span style="color:#00f0ff">Pulse</span></a></td></tr>
  <tr><td style="padding:24px">
    <h1 style="font-size:22px;margin:0 0 12px">${title}</h1>
    ${body}
    ${unsub}
  </td></tr></table></td></tr></table></body></html>`
}

function movieList(env, movies) {
  const app = env.APP_URL || 'https://kinopulse.vercel.app'
  return movies
    .map(
      (m) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:10px 0"><tr>
        ${m.poster ? `<td style="padding-right:12px"><img src="${escapeHtml(m.poster.replace('/w780/', '/w154/'))}" width="64" style="border-radius:8px;display:block" alt=""></td>` : ''}
        <td style="vertical-align:middle"><b>${escapeHtml(m.title)}</b><br><span style="color:#7a8394">${m.year}</span></td></tr></table>`,
    )
    .join('') + `<p><a href="${app}" style="display:inline-block;background:#e0263a;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:999px">Ver en KinoPulse</a></p>`
}

// Second provider (Resend), used when Brevo refuses a send (e.g. the account paused for review).
// Same mail, one per person; the unsubscribe link Brevo fills in is filled in here.
async function sendResend(env, to, subject, html) {
  let ok = true
  for (let i = 0; i < to.length; i += 100) {
    const res = await fetch('https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(
        to.slice(i, i + 100).map((r) => ({
          from: `KinoPulse <${env.MAIL_FROM}>`,
          to: [r.email],
          ...(env.MAIL_REPLY_TO ? { reply_to: env.MAIL_REPLY_TO } : {}),
          subject,
          html: html.replaceAll('{{params.unsub}}', encodeURIComponent(r.unsub || '')),
        })),
      ),
    })
    if (!res.ok) {
      ok = false
      console.error('resend', res.status, await res.text())
    }
  }
  return ok
}

// MAIL_KINDS = "weekly": the sign-in codes plus the kinds listed (request, new, weekly). Without it,
// MAIL_ONLY_CODES = "1" sends only the codes, and with neither, everything goes out.
function mailAllowed(env, kind) {
  if (kind === 'code') return true
  if (env.MAIL_KINDS !== undefined) return env.MAIL_KINDS.split(',').map((k) => k.trim()).includes(kind)
  return env.MAIL_ONLY_CODES !== '1'
}

// to: [{email, unsub}] — one message per person, each with their own unsubscribe link.
async function sendMail(env, db, kind, to, subject, html) {
  if (!env.MAIL_FROM || !to.length) return false
  if (!mailAllowed(env, kind)) return false
  // MAIL_PROVIDER = "resend": skip Brevo altogether (if it accepts mails but doesn't deliver them).
  let ok = !!env.BREVO_API_KEY && env.MAIL_PROVIDER !== 'resend'
  for (let i = 0; ok && i < to.length; i += 500) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: 'KinoPulse', email: env.MAIL_FROM },
        ...(env.MAIL_REPLY_TO ? { replyTo: { email: env.MAIL_REPLY_TO } } : {}),
        subject,
        htmlContent: html,
        messageVersions: to.slice(i, i + 500).map((r) => ({ to: [{ email: r.email }], params: { unsub: r.unsub || '' } })),
      }),
    })
    if (!res.ok) {
      ok = false
      console.error('brevo', res.status, await res.text())
    }
  }
  // Resend: the provider (MAIL_PROVIDER = "resend"), or the backup for the sign-in codes when Brevo
  // fails. (Only the codes as backup: a half-sent notice would go out twice to the ones Brevo reached.)
  const viaResend = env.MAIL_PROVIDER === 'resend' || (!ok && kind === 'code')
  if (viaResend && env.RESEND_API_KEY) ok = await sendResend(env, to, subject, html)
  await db.prepare(`INSERT INTO mail_log (ts, kind, n, ok) VALUES (?1, ?2, ?3, ?4)`).bind(now(), kind, to.length, ok ? 1 : 0).run()
  return ok
}

// ---- Endpoints ----

// {sent: true}, or {error} with the HTTP status to answer.
async function requestCode(db, env, body, ip) {
  const email = String(body.email ?? '').trim().toLowerCase()
  if (!EMAIL.test(email)) return { status: 400, error: 'email' }
  if (!env.BREVO_API_KEY || !env.MAIL_FROM) return { status: 503, error: 'mail' }
  const ts = now()
  const { byEmail, byIp } = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM email_codes WHERE email = ?1 AND created >= ?3) AS byEmail,
              (SELECT COUNT(*) FROM email_codes WHERE ip = ?2 AND created >= ?3) AS byIp`,
    )
    .bind(email, ip, ts - 3600)
    .first()
  if (byEmail >= MAX_CODES_PER_HOUR || byIp >= MAX_CODES_PER_HOUR * 2) return { status: 429, error: 'limit' }
  const code = sixDigits()
  await db.batch([
    db.prepare(`DELETE FROM email_codes WHERE created < ?1`).bind(ts - 86400),
    db.prepare(`INSERT INTO email_codes (email, ip, code_hash, expires, created) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(email, ip, await sha256(`${email}:${code}`), ts + CODE_TTL_S, ts),
    db
      .prepare(`INSERT INTO email_log (email, first_requested, last_requested) VALUES (?1, ?2, ?2) ON CONFLICT (email) DO UPDATE SET last_requested = ?2`)
      .bind(email, ts),
  ])
  const html = mailPage(
    env,
    'Tu código de KinoPulse',
    `<p>Escribe este código en la app para confirmar tu correo:</p>
     <p style="font-size:34px;font-weight:900;letter-spacing:8px;margin:18px 0;color:#090a0f">${code}</p>
     <p style="color:#7a8394">Vence en 15 minutos. Si no lo pediste tú, ignora este correo: sin el código nadie puede usarlo.</p>`,
  )
  const ok = await sendMail(env, db, 'code', [{ email }], `${code} es tu código de KinoPulse`, html)
  return ok ? { status: 200, sent: true } : { status: 502, error: 'mail' }
}

// At most this many devices signed in with one profile; the admin can sign any of them out.
const MAX_DEVICES = 4
const KIND_LABEL = { tv: 'TV', phone: 'Celular', tablet: 'Tablet', pc: 'Computadora' }

async function verifyCode(db, env, body, ua) {
  const email = String(body.email ?? '').trim().toLowerCase()
  const code = String(body.code ?? '').replace(/\D/g, '')
  if (!EMAIL.test(email) || code.length !== 6) return { status: 400, error: 'code' }
  const ts = now()
  const row = await db.prepare(`SELECT rowid, code_hash, tries FROM email_codes WHERE email = ?1 AND expires >= ?2 ORDER BY created DESC LIMIT 1`).bind(email, ts).first()
  if (!row) return { status: 410, error: 'expired' }
  if (row.tries >= MAX_CODE_TRIES) return { status: 429, error: 'tries' }
  if (!(await sameSecret(row.code_hash, await sha256(`${email}:${code}`)))) {
    await db.prepare(`UPDATE email_codes SET tries = tries + 1 WHERE rowid = ?1`).bind(row.rowid).run()
    return { status: 400, error: 'code', left: MAX_CODE_TRIES - row.tries - 1 }
  }
  let account = await db.prepare(`SELECT * FROM accounts WHERE email = ?1`).bind(email).first()
  if (account?.disabled) return { status: 403, error: 'disabled' }
  // The same device signing in again takes its old session's place instead of counting twice.
  const device = UUID.test(body.device ?? '') ? body.device : null
  if (account) {
    const { n } = await db
      .prepare(`SELECT COUNT(*) AS n FROM sessions WHERE uid = ?1 AND (?2 IS NULL OR device IS NULL OR device != ?2)`)
      .bind(account.uid, device)
      .first()
    if (n >= MAX_DEVICES) return { status: 409, error: 'devices', max: MAX_DEVICES }
  }
  if (!account) {
    const name = cleanText(email.split('@')[0].replace(/[._-]+/g, ' '), MAX_NAME_CHARS) || 'Cinéfilo'
    await db
      .prepare(`INSERT INTO accounts (uid, email, name, unsub, created) VALUES (?1, ?2, ?3, ?4, ?5)`)
      .bind(randomToken().slice(0, 16), email, badWordsIn(name).length ? 'Cinéfilo' : name, randomToken(), ts)
      .run()
    account = await db.prepare(`SELECT * FROM accounts WHERE email = ?1`).bind(email).first()
  }
  const token = randomToken()
  await db.batch([
    db.prepare(`DELETE FROM email_codes WHERE email = ?1`).bind(email),
    db.prepare(`DELETE FROM sessions WHERE uid = ?1 AND device = ?2`).bind(account.uid, device ?? ''),
    db
      .prepare(`INSERT INTO sessions (token_hash, uid, created, device, label, last) VALUES (?1, ?2, ?3, ?4, ?5, ?3)`)
      .bind(await sha256(token), account.uid, ts, device, `${KIND_LABEL[kindOf(body.platform, ua)]} · ${browserOf(body.platform, ua)}`),
    db
      .prepare(
        `INSERT INTO email_log (email, first_requested, last_requested, verified_at) VALUES (?1, ?2, ?2, ?2)
         ON CONFLICT (email) DO UPDATE SET verified_at = COALESCE(verified_at, ?2)`,
      )
      .bind(email, ts),
  ])
  return { status: 200, token, profile: profileOf(account, env), created: account.created === ts }
}

async function saveProfile(db, env, account, body) {
  // Without "customize", the name, avatar, photo and colors stay as they are; the rest can change.
  if (!parsePerms(account.perms).customize) {
    const prefs = parsePrefs(account.prefs)
    body = { ...body, name: account.name, avatar: account.avatar, photo: undefined, prefs: { ...parsePrefs(body.prefs ?? account.prefs), accent: prefs.accent, background: prefs.background } }
  }
  const name = cleanText(body.name, MAX_NAME_CHARS).replace(/\n/g, ' ')
  if (name.length < 2) return { status: 400, error: 'name' }
  const bad = badWordsIn(name)
  if (bad.length) return { status: 422, error: 'name', blocked: bad }
  const avatar = AVATAR.test(body.avatar ?? '') ? body.avatar : account.avatar
  const genres = Array.isArray(body.genres) ? [...new Set(body.genres.filter((g) => GENRE.test(g)))].slice(0, MAX_GENRES) : parseList(account.genres)
  const favorites = Array.isArray(body.favorites) ? [...new Set(body.favorites.filter((m) => MOVIE.test(m)))].slice(0, MAX_FAVORITES) : parseList(account.favorites)
  const n = body.notify ?? {}
  const prefs = body.prefs && typeof body.prefs === 'object' ? parsePrefs(body.prefs) : parsePrefs(account.prefs)
  // photo: a new data URL replaces it, null removes it, missing keeps it.
  let photo = account.photo
  let photoV = account.photo_v
  if (body.photo === null) photo = null
  else if (typeof body.photo === 'string') {
    if (body.photo.length > MAX_PHOTO_CHARS || !PHOTO.test(body.photo)) return { status: 400, error: 'photo' }
    photo = body.photo
    photoV += 1
  }
  await db
    .prepare(
      `UPDATE accounts SET name = ?2, avatar = ?3, photo = ?4, photo_v = ?5, genres = ?6, favorites = ?7,
         n_requests = ?8, n_weekly = ?9, n_new = ?10, prefs = ?11 WHERE uid = ?1`,
    )
    .bind(account.uid, name, avatar, photo, photoV, JSON.stringify(genres), JSON.stringify(favorites),
      n.requests === false ? 0 : 1, n.weekly === false ? 0 : 1, n.new === false ? 0 : 1, JSON.stringify(prefs))
    .run()
  // Comments show the current name.
  await db.prepare(`UPDATE comments SET name = ?2 WHERE uid = ?1`).bind(account.uid, name).run()
  const saved = await db.prepare(`SELECT * FROM accounts WHERE uid = ?1`).bind(account.uid).first()
  return { status: 200, profile: profileOf(saved, env) }
}

async function deleteAccount(db, uid) {
  const a = await db.prepare(`SELECT email FROM accounts WHERE uid = ?1`).bind(uid).first()
  await db.batch([
    // Deleting the profile also forgets the email, as the privacy note promises.
    db.prepare(`DELETE FROM email_log WHERE email = ?1`).bind(a?.email ?? ''),
    db.prepare(`DELETE FROM sessions WHERE uid = ?1`).bind(uid),
    db.prepare(`DELETE FROM screens WHERE uid = ?1`).bind(uid),
    db.prepare(`UPDATE comments SET uid = NULL WHERE uid = ?1`).bind(uid),
    db.prepare(`UPDATE suggestions SET uid = NULL WHERE uid = ?1`).bind(uid),
    db.prepare(`DELETE FROM accounts WHERE uid = ?1`).bind(uid),
  ])
}

// One player open at a time per profile (a movie, an episode or a "Ver juntos" room), however many
// devices are signed in. Each player renews its claim every minute while open; a closed one stops
// counting after SCREEN_TTL_S.
const MAX_SCREENS = 1
const SCREEN_TTL_S = 150
const SCREEN_ITEM = /^kps?_\d{1,6}(_s\d{1,3}e\d{1,4})?$/

async function claimScreen(db, account, body) {
  const device = body.device
  if (!UUID.test(device ?? '')) return { status: 400, error: 'device' }
  if (body.movie === null) {
    await db.prepare(`DELETE FROM screens WHERE uid = ?1 AND device = ?2`).bind(account.uid, device).run()
    return { status: 204 }
  }
  if (!SCREEN_ITEM.test(body.movie ?? '')) return { status: 400, error: 'movie' }
  const kind = body.movie.startsWith('kps_') ? 'series' : 'movies'
  if (!parsePerms(account.perms)[kind]) return { status: 403, error: kind }
  const ts = now()
  const { n } = await db
    .prepare(`SELECT COUNT(*) AS n FROM screens WHERE uid = ?1 AND device != ?2 AND last >= ?3`)
    .bind(account.uid, device, ts - SCREEN_TTL_S)
    .first()
  if (n >= MAX_SCREENS) return { status: 409, error: 'screens', max: MAX_SCREENS }
  await db.batch([
    db.prepare(`DELETE FROM screens WHERE uid = ?1 AND last < ?2`).bind(account.uid, ts - SCREEN_TTL_S),
    db
      .prepare(`INSERT INTO screens (uid, device, movie, last) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (uid, device) DO UPDATE SET movie = ?3, last = ?4`)
      .bind(account.uid, device, body.movie, ts),
  ])
  return { status: 200, ok: true }
}

async function photo(db, uid) {
  if (!/^[0-9a-f]{16}$/.test(uid ?? '')) return null
  const row = await db.prepare(`SELECT photo FROM accounts WHERE uid = ?1`).bind(uid).first()
  const m = row?.photo && /^data:(image\/[a-z]+);base64,(.*)$/.exec(row.photo)
  if (!m) return null
  return { type: m[1], bytes: Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)) }
}

const UNSUB_KINDS = { requests: 'n_requests', weekly: 'n_weekly', new: 'n_new' }
const UNSUB_LABEL = { requests: 'los avisos de las películas que pediste', weekly: 'el resumen semanal', new: 'los avisos de estrenos', all: 'todos los correos' }

async function unsubscribe(db, env, unsub, kind) {
  const ok = /^[0-9a-f]{48}$/.test(unsub ?? '') && (kind === 'all' || UNSUB_KINDS[kind])
  if (ok) {
    const cols = kind === 'all' ? Object.values(UNSUB_KINDS) : [UNSUB_KINDS[kind]]
    await db.prepare(`UPDATE accounts SET ${cols.map((c) => `${c} = 0`).join(', ')} WHERE unsub = ?1`).bind(unsub).run()
  }
  const app = env.APP_URL || 'https://kinopulse.vercel.app'
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>KinoPulse</title></head>
  <body style="margin:0;background:#090a0f;color:#fff;font-family:Arial,Helvetica,sans-serif;display:grid;place-items:center;min-height:100vh;padding:16px">
  <div style="max-width:440px;text-align:center"><p style="font-size:26px;font-weight:900">Kino<span style="color:#00f0ff">Pulse</span></p>
  <p style="font-size:18px">${ok ? `Listo, ya no recibirás ${UNSUB_LABEL[kind]}.` : 'Este enlace no es válido.'}</p>
  <p style="color:#9aa3b4">Puedes volver a activarlos cuando quieras en la app, en Más → Mi perfil.</p>
  <p><a href="${app}" style="color:#00f0ff">Ir a KinoPulse</a></p></div></body></html>`
}

// A suggestion was marked as handled: tell whoever asked for it, if they want to know.
async function notifyRequest(db, env, sid) {
  const row = await db
    .prepare(`SELECT s.text, a.email, a.unsub, a.name FROM suggestions s JOIN accounts a ON a.uid = s.uid WHERE s.sid = ?1 AND a.n_requests = 1`)
    .bind(sid)
    .first()
  if (!row) return false
  const app = env.APP_URL || 'https://kinopulse.vercel.app'
  const html = mailPage(
    env,
    '¡Ya está la película que pediste!',
    `<p>Hola ${escapeHtml(row.name)}, pediste <b>«${escapeHtml(row.text)}»</b> y ya la agregamos a KinoPulse.</p>
     <p><a href="${app}" style="display:inline-block;background:#e0263a;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:999px">Verla ahora</a></p>`,
    'requests',
  )
  return sendMail(env, db, 'request', [{ email: row.email, unsub: row.unsub }], `Ya está en KinoPulse: ${row.text.slice(0, 60)}`, html)
}

// ---- Scheduled notices (cron, once a day) ----

async function dailyNotices(db, env) {
  await ensureSchema(db)
  offsetS = (Number(env.TZ_OFFSET_MIN) || 0) * 60
  const res = await fetch(`https://raw.githubusercontent.com/${env.REPO || 'Criss-paz/kinopulse-app'}/main/src/data/catalog.json?t=${Date.now()}`)
  if (!res.ok) return
  const catalog = await res.json()
  const visible = (catalog.movies || []).filter((m) => m.stream && !m.draft && !m.legacyNotice && MOVIE.test(m.id))
  const ts = now()
  const { n } = await db.prepare(`SELECT COUNT(*) AS n FROM known_movies`).first()
  // The first run only takes note of what is already there: those are not news.
  const first = n === 0
  const stmts = visible.map((m) =>
    db
      .prepare(`INSERT OR IGNORE INTO known_movies (id, title, year, poster, first_seen, announced) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
      .bind(m.id, m.title, m.year || 0, m.poster || null, ts, first ? 1 : 0),
  )
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100))
  if (first) return

  // Releases: new movies from this year or last, the same day they arrive.
  const year = new Date((ts + offsetS) * 1000).getUTCFullYear()
  const fresh = (await db.prepare(`SELECT * FROM known_movies WHERE announced = 0 ORDER BY year DESC, first_seen DESC`).all()).results
  const releases = fresh.filter((m) => m.year >= year - 1)
  if (releases.length) {
    const to = (await db.prepare(`SELECT email, unsub FROM accounts WHERE n_new = 1`).all()).results
    const subject = releases.length === 1 ? `Estreno en KinoPulse: ${releases[0].title}` : `${releases.length} estrenos nuevos en KinoPulse`
    await sendMail(env, db, 'new', to, subject, mailPage(env, 'Estrenos recién llegados', `<p>Ya puedes ver:</p>${movieList(env, releases.slice(0, 12))}`, 'new'))
  }
  if (fresh.length) await db.prepare(`UPDATE known_movies SET announced = 1 WHERE announced = 0`).run()

  await weeklyDigest(db, env, ts)
}

// The mail provider's daily allowance (Resend free plan: 100), sign-in codes included.
const MAIL_PER_DAY = 100
// Kept free for the sign-in codes of the next 24 hours.
const MAIL_KEEP_FOR_CODES = 20
// After this long without the digest, a profile is due for it again.
const WEEKLY_DUE_S = 6.5 * DAY_S
// Missed their day by up to this much (the split moved as profiles joined, or the day was full): sent the next day.
const WEEKLY_LATE_S = 10 * DAY_S

// Weekly digest, a seventh of the profiles each day: sorted by email, A… on Sunday through …Z on
// Saturday, so nobody's inbox and no day's mail allowance gets it all at once. Each one gets what
// arrived in the seven days before their own day.
async function weeklyDigest(db, env, ts) {
  if (!mailAllowed(env, 'weekly')) return
  const week = (await db.prepare(`SELECT * FROM known_movies WHERE first_seen >= ?1 ORDER BY first_seen DESC`).bind(ts - 7 * DAY_S).all()).results
  if (!week.length) return
  // email is UNIQUE and always stored lowercase: one mail per address.
  const all = (await db.prepare(`SELECT uid, email, unsub, weekly_last FROM accounts WHERE n_weekly = 1 ORDER BY email`).all()).results
  const today = new Date((ts + offsetS) * 1000).getUTCDay()
  const dayOfIndex = (i) => Math.floor((i * 7) / all.length)
  const due = (a) => !a.weekly_last || a.weekly_last < ts - WEEKLY_DUE_S
  const mine = all.filter((a, i) => dayOfIndex(i) === today && due(a))
  const late = all.filter((a, i) => dayOfIndex(i) !== today && a.weekly_last && a.weekly_last >= ts - WEEKLY_LATE_S && due(a))
  const { sent } = await db.prepare(`SELECT COALESCE(SUM(n), 0) AS sent FROM mail_log WHERE ts >= ?1 AND ok = 1`).bind(ts - DAY_S).first()
  const room = Math.max(0, MAIL_PER_DAY - MAIL_KEEP_FOR_CODES - sent)
  const to = [...mine, ...late].slice(0, room)
  if (!to.length) return
  const html = mailPage(env, `Esta semana llegaron ${week.length} películas`, `<p>Lo nuevo en KinoPulse:</p>${movieList(env, week.slice(0, 20))}${week.length > 20 ? `<p>…y ${week.length - 20} más en la app.</p>` : ''}`, 'weekly')
  if (!(await sendMail(env, db, 'weekly', to, `Lo nuevo de la semana en KinoPulse (${week.length})`, html))) return
  const stmts = to.map((a) => db.prepare(`UPDATE accounts SET weekly_last = ?2 WHERE uid = ?1`).bind(a.uid, ts))
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100))
}

async function stats(db) {
  const ts = now()
  const today = dayOf(ts)
  const since = (days) => dayOf(ts - (days - 1) * DAY_S)
  const online = ts - ONLINE_WINDOW_S
  const [totals, platforms, versions, watching, days, topWeek, topAll, problems] = await db.batch([
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM devices) AS devices,
           (SELECT COUNT(*) FROM devices WHERE last_seen >= ?1) AS online,
           (SELECT COUNT(*) FROM devices WHERE last_seen >= ?1 AND watching IS NOT NULL) AS watching,
           (SELECT COUNT(*) FROM devices WHERE first_seen >= ?2) AS new_today,
           (SELECT COUNT(*) FROM daily WHERE day = ?3) AS active_today,
           (SELECT COUNT(DISTINCT id) FROM daily WHERE day >= ?4) AS active_7d,
           (SELECT COUNT(DISTINCT id) FROM daily WHERE day >= ?5) AS active_30d,
           (SELECT COALESCE(SUM(n), 0) FROM plays WHERE day = ?3) AS plays_today,
           (SELECT COALESCE(SUM(n), 0) FROM plays) AS plays_total`,
      )
      .bind(online, ts - (ts % DAY_S), today, since(7), since(30)),
    // Platform and version describe installs still in use, so they count the last 30 days only.
    db
      .prepare(
        `SELECT platform, COUNT(*) AS devices, SUM(last_seen >= ?1) AS online FROM devices WHERE last_seen >= ?2 GROUP BY platform ORDER BY devices DESC`,
      )
      .bind(online, ts - 30 * DAY_S),
    db
      .prepare(`SELECT version, COUNT(*) AS devices FROM devices WHERE last_seen >= ?1 AND platform IN ('tv', 'android') GROUP BY version ORDER BY devices DESC LIMIT 10`)
      .bind(ts - 30 * DAY_S),
    db.prepare(`SELECT watching AS movie, COUNT(*) AS devices FROM devices WHERE last_seen >= ?1 AND watching IS NOT NULL GROUP BY watching ORDER BY devices DESC LIMIT 20`).bind(online),
    db.prepare(`SELECT day, COUNT(*) AS devices FROM daily WHERE day >= ?1 GROUP BY day ORDER BY day DESC`).bind(since(14)),
    db.prepare(`SELECT movie, SUM(n) AS plays FROM plays WHERE day >= ?1 GROUP BY movie ORDER BY plays DESC LIMIT 10`).bind(since(7)),
    db.prepare(`SELECT movie, SUM(n) AS plays FROM plays GROUP BY movie ORDER BY plays DESC LIMIT 10`),
    db.prepare(`SELECT movie, kind, platform, COUNT(*) AS n FROM reports WHERE day >= ?1 GROUP BY movie, kind, platform ORDER BY n DESC, movie LIMIT 40`).bind(since(30)),
  ])
  return {
    at: ts,
    ...totals.results[0],
    platforms: platforms.results,
    versions: versions.results,
    watchingNow: watching.results,
    days: days.results,
    topWeek: topWeek.results,
    topAll: topAll.results,
    problems: problems.results,
  }
}

// What the panel shows for the days from..to (both included), plus what is happening right now.
async function rangeStats(db, from, to) {
  const ts = now()
  const online = ts - ONLINE_WINDOW_S
  const t0 = startOf(from)
  const t1 = startOf(addDays(to, 1))
  // Installs: the app on a TV or phone, or the web app installed on a computer or phone (PWA). A device
  // that uninstalls never says so; "active" means it opened the app in the last 30 days.
  const kindSql = `COALESCE(kind, CASE platform WHEN 'tv' THEN 'tv' WHEN 'android' THEN 'phone' ELSE 'pc' END)`
  const [live, liveKinds, watching, installs, totals, perDay, newPerDay, playsPerDay, kinds, browsers, top, problems, first, suggestions] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS online, SUM(watching IS NOT NULL) AS watching FROM devices WHERE last_seen >= ?1`).bind(online),
    db.prepare(`SELECT ${kindSql} AS kind, COUNT(*) AS n FROM devices WHERE last_seen >= ?1 GROUP BY 1 ORDER BY n DESC`).bind(online),
    db
      .prepare(`SELECT watching AS movie, COUNT(*) AS devices FROM devices WHERE last_seen >= ?1 AND watching IS NOT NULL GROUP BY watching ORDER BY devices DESC LIMIT 20`)
      .bind(online),
    db
      .prepare(
        `SELECT ${kindSql} AS kind, COUNT(*) AS total, SUM(last_seen >= ?1) AS active FROM devices
         WHERE platform IN ('tv', 'android', 'pwa') GROUP BY 1 ORDER BY total DESC`,
      )
      .bind(ts - 30 * DAY_S),
    db
      .prepare(
        `SELECT
           (SELECT COUNT(DISTINCT id) FROM daily WHERE day BETWEEN ?1 AND ?2) AS users,
           (SELECT COUNT(*) FROM devices WHERE first_seen >= ?3 AND first_seen < ?4) AS new_devices,
           (SELECT COALESCE(SUM(n), 0) FROM plays WHERE day BETWEEN ?1 AND ?2) AS plays,
           (SELECT COUNT(*) FROM devices) AS devices_total,
           (SELECT COALESCE(SUM(n), 0) FROM plays) AS plays_total`,
      )
      .bind(from, to, t0, t1),
    db.prepare(`SELECT day, COUNT(*) AS users FROM daily WHERE day BETWEEN ?1 AND ?2 GROUP BY day`).bind(from, to),
    db
      .prepare(`SELECT date(first_seen + ?3, 'unixepoch') AS day, COUNT(*) AS n FROM devices WHERE first_seen >= ?1 AND first_seen < ?2 GROUP BY 1`)
      .bind(t0, t1, offsetS),
    db.prepare(`SELECT day, SUM(n) AS plays FROM plays WHERE day BETWEEN ?1 AND ?2 GROUP BY day`).bind(from, to),
    db.prepare(`SELECT kind, COUNT(DISTINCT id) AS users FROM visits WHERE day BETWEEN ?1 AND ?2 GROUP BY kind ORDER BY users DESC`).bind(from, to),
    db.prepare(`SELECT browser, COUNT(DISTINCT id) AS users FROM visits WHERE day BETWEEN ?1 AND ?2 GROUP BY browser ORDER BY users DESC`).bind(from, to),
    db.prepare(`SELECT movie, SUM(n) AS plays FROM plays WHERE day BETWEEN ?1 AND ?2 GROUP BY movie ORDER BY plays DESC LIMIT 15`).bind(from, to),
    db
      .prepare(`SELECT movie, kind, platform, COUNT(*) AS n FROM reports WHERE day BETWEEN ?1 AND ?2 GROUP BY movie, kind, platform ORDER BY n DESC, movie LIMIT 40`)
      .bind(from, to),
    db.prepare(`SELECT MIN(day) AS daily, (SELECT MIN(day) FROM visits) AS visits FROM daily`),
    db.prepare(
      `SELECT s.sid, s.text, s.created, a.uid IS NOT NULL AND a.n_requests = 1 AS notify, a.email, a.name FROM suggestions s
       LEFT JOIN accounts a ON a.uid = s.uid WHERE s.done = 0 ORDER BY s.created DESC LIMIT 100`,
    ),
  ])
  // Every day of the range, zeros included, so the chart has no gaps.
  const users = new Map(perDay.results.map((r) => [r.day, r.users]))
  const fresh = new Map(newPerDay.results.map((r) => [r.day, r.n]))
  const plays = new Map(playsPerDay.results.map((r) => [r.day, r.plays]))
  const days = []
  for (let d = from; d <= to; d = addDays(d, 1)) days.push({ day: d, users: users.get(d) ?? 0, new: fresh.get(d) ?? 0, plays: plays.get(d) ?? 0 })
  const sum = (rows, key) => rows.reduce((s, r) => s + (r[key] ?? 0), 0)
  return {
    from,
    to,
    today: dayOf(ts),
    firstDay: first.results[0].daily,
    detailSince: first.results[0].visits,
    live: { online: live.results[0].online ?? 0, watching: live.results[0].watching ?? 0, byKind: liveKinds.results, watchingNow: watching.results },
    installs: { total: sum(installs.results, 'total'), active: sum(installs.results, 'active'), byKind: installs.results },
    range: { ...totals.results[0], days, byKind: kinds.results, byBrowser: browsers.results, top: top.results, problems: problems.results },
    suggestions: suggestions.results,
  }
}

async function authorize(request, env, db) {
  if (!env.ADMIN_PASSWORD) return 503
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  const ts = now()
  const { n } = await db.prepare(`SELECT COUNT(*) AS n FROM auth_fails WHERE ip = ?1 AND ts >= ?2`).bind(ip, ts - FAIL_WINDOW_S).first()
  if (n >= MAX_FAILS) return 429
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer /, '')
  if (given && (await sameSecret(given, env.ADMIN_PASSWORD))) return 200
  await db.batch([
    db.prepare(`INSERT INTO auth_fails (ip, ts) VALUES (?1, ?2)`).bind(ip, ts),
    db.prepare(`DELETE FROM auth_fails WHERE ts < ?1`).bind(ts - FAIL_WINDOW_S),
  ])
  return 401
}

// ---- Ver juntos (party.js does the rooms themselves) ----

const partyRoom = (env, code) => env.PARTY.get(env.PARTY.idFromName(code))

async function createParty(env, account, body) {
  if (!account) return { status: 401 }
  if (!parsePerms(account.perms).parties) return { status: 403, error: 'parties' }
  if (!MOVIE.test(body?.movie ?? '')) return { status: 400 }
  for (let i = 0; i < 5; i++) {
    const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('')
    const res = await partyRoom(env, code).fetch('https://party/init', { method: 'POST', body: JSON.stringify({ movie: body.movie, uid: account.uid, code }) })
    if (res.status === 204) {
      const ts = now()
      await env.DB.prepare(`INSERT OR REPLACE INTO parties (code, movie, day, host, created, last) VALUES (?1, ?2, ?3, ?4, ?5, ?5)`)
        .bind(code, body.movie, dayOf(ts), account.uid, ts)
        .run()
        .catch((e) => console.error(e))
      return { status: 200, code }
    }
  }
  return { status: 503 }
}

async function joinParty(request, env, searchParams) {
  if (request.headers.get('Upgrade') !== 'websocket') return null
  const code = searchParams.get('code') || ''
  const protocols = (request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map((s) => s.trim())
  const account = protocols[0] === 'kp' ? await accountByToken(env.DB, protocols[1] || '') : null
  if (!ROOM_CODE.test(code) || !account || !parsePerms(account.perms).parties) return null
  // A kids profile has no account of its own: it comes in with the grown-up's session on that device,
  // under its own name and drawing, and the room keeps it out of the chat.
  const kids = searchParams.get('kids') === '1'
  const user = kids
    ? { uid: `${account.uid}:kids`, name: cleanText(searchParams.get('name'), MAX_NAME_CHARS) || 'Peque', avatar: AVATAR.test(searchParams.get('avatar') || '') ? searchParams.get('avatar') : 'panda', photo: null, kids: true }
    : { uid: account.uid, name: account.name, avatar: account.avatar, photo: account.photo ? photoUrl(env, account.uid, account.photo_v) : null, kids: false }
  const headers = new Headers(request.headers)
  headers.set('X-Party-User', JSON.stringify(user))
  return partyRoom(env, code).fetch(new Request('https://party/ws', { headers }))
}

// The admin panel's "Ver juntos": rooms with people in them now, rooms per day of the range, the latest.
async function partiesForAdmin(db, from, to) {
  const ts = now()
  const [live, perDay, recent] = await db.batch([
    // A room whose last news is over 12 h old was left behind by a crash: not counted as live.
    db.prepare(
      `SELECT p.code, p.movie, p.members, p.peak, p.created, a.name AS host FROM parties p LEFT JOIN accounts a ON a.uid = p.host
       WHERE p.ended IS NULL AND p.members > 0 AND p.last > ?1 ORDER BY p.created DESC`,
    ).bind(ts - 12 * 3600),
    db.prepare(`SELECT day, COUNT(*) AS rooms, SUM(peak >= 2) AS together, SUM(peak) AS people FROM parties WHERE day BETWEEN ?1 AND ?2 GROUP BY day ORDER BY day`).bind(from, to),
    db.prepare(
      `SELECT p.code, p.movie, p.peak, p.created, p.last - p.created AS seconds, p.ended IS NULL AND p.members > 0 AS live, a.name AS host
       FROM parties p LEFT JOIN accounts a ON a.uid = p.host WHERE p.day BETWEEN ?1 AND ?2 ORDER BY p.created DESC LIMIT 30`,
    ).bind(from, to),
  ])
  return { live: live.results, perDay: perDay.results, recent: recent.results }
}

// ---- Accounts, for the admin panel ----

async function accountsForAdmin(db) {
  const ts = now()
  const [accounts, sessions, screens] = await db.batch([
    db.prepare(`SELECT uid, email, name, avatar, created, disabled, perms FROM accounts ORDER BY created DESC LIMIT 1000`),
    db.prepare(`SELECT uid, substr(token_hash, 1, 12) AS sid, label, created, last FROM sessions ORDER BY COALESCE(last, created) DESC`),
    db.prepare(`SELECT uid, movie FROM screens WHERE last >= ?1`).bind(ts - SCREEN_TTL_S),
  ])
  const byUid = (rows) => rows.reduce((m, r) => m.set(r.uid, [...(m.get(r.uid) ?? []), r]), new Map())
  const sessionsOf = byUid(sessions.results)
  const watchingOf = byUid(screens.results)
  return {
    maxDevices: MAX_DEVICES,
    accounts: accounts.results.map((a) => {
      const own = sessionsOf.get(a.uid) ?? []
      return {
        uid: a.uid,
        email: a.email,
        name: a.name,
        avatar: a.avatar,
        created: a.created,
        disabled: !!a.disabled,
        perms: parsePerms(a.perms),
        lastSeen: own.reduce((t, s) => Math.max(t, s.last ?? s.created), 0) || null,
        sessions: own.map(({ sid, label, created, last }) => ({ sid, label, created, last })),
        watching: (watchingOf.get(a.uid) ?? []).map((w) => w.movie),
      }
    }),
  }
}

async function updateAccount(db, body) {
  if (!/^[0-9a-f]{16}$/.test(body.uid ?? '')) return false
  const a = await db.prepare(`SELECT perms FROM accounts WHERE uid = ?1`).bind(body.uid).first()
  if (!a) return false
  const stmts = []
  if (typeof body.disabled === 'boolean') {
    stmts.push(db.prepare(`UPDATE accounts SET disabled = ?2 WHERE uid = ?1`).bind(body.uid, body.disabled ? 1 : 0))
    // Turned off: whatever it is watching stops counting now (the player notices on its next minute).
    if (body.disabled) stmts.push(db.prepare(`DELETE FROM screens WHERE uid = ?1`).bind(body.uid))
  }
  if (body.perms && typeof body.perms === 'object') {
    const changed = PERMS.filter((k) => typeof body.perms[k] === 'boolean').map((k) => [k, body.perms[k]])
    stmts.push(db.prepare(`UPDATE accounts SET perms = ?2 WHERE uid = ?1`).bind(body.uid, JSON.stringify({ ...parsePerms(a.perms), ...Object.fromEntries(changed) })))
  }
  if (!stmts.length) return false
  await db.batch(stmts)
  return true
}

// sid: the first 12 characters of the session's hash (what the panel lists); without it, every session.
async function revokeSessions(db, body) {
  if (!/^[0-9a-f]{16}$/.test(body.uid ?? '')) return false
  if (body.sid !== undefined && !/^[0-9a-f]{12}$/.test(body.sid)) return false
  await db.batch(
    body.sid
      ? [db.prepare(`DELETE FROM sessions WHERE uid = ?1 AND substr(token_hash, 1, 12) = ?2`).bind(body.uid, body.sid)]
      : [db.prepare(`DELETE FROM sessions WHERE uid = ?1`).bind(body.uid), db.prepare(`DELETE FROM screens WHERE uid = ?1`).bind(body.uid)],
  )
  return true
}

// Answers that many clients ask for, kept at Cloudflare's edge for a while: the database has a daily
// read limit, and the admin panel left open was spending it in a few hours.
async function cached(key, seconds, compute) {
  const req = new Request(`https://cache.kinopulse.internal/${key}`)
  const hit = await caches.default.match(req)
  if (hit) return hit.json()
  const value = await compute()
  await caches.default.put(req, new Response(JSON.stringify(value), { headers: { 'Cache-Control': `max-age=${seconds}` } }))
  return value
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(dailyNotices(env.DB, env).catch((e) => console.error(e)))
  },
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || ''
    const headers = cors(origin, env)
    const open = ['/unsubscribe', '/photo'].includes(new URL(request.url).pathname)
    if (origin && !headers && !open) return new Response('Origin not allowed', { status: 403 })
    const reply = (status, body, cache = 'no-store') =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' },
      })
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })

    const { pathname, searchParams } = new URL(request.url)
    try {
      if (pathname === '/party/ws') return (await joinParty(request, env, searchParams)) ?? new Response('Bad request', { status: 400 })
      if (request.method === 'GET' && pathname === '/party/info') {
        const code = searchParams.get('code') || ''
        if (!ROOM_CODE.test(code)) return reply(404, { error: 404 })
        const res = await partyRoom(env, code).fetch('https://party/info')
        return res.ok ? reply(200, await res.json()) : reply(404, { error: 404 })
      }
      if (request.method === 'POST' && pathname === '/party/create') {
        const body = await readBody(request)
        const r = await createParty(env, await accountFrom(request, env.DB), body)
        return reply(r.status, r)
      }
      await ensureSchema(env.DB)
      offsetS = (Number(env.TZ_OFFSET_MIN) || 0) * 60
      const write = request.method === 'POST' && new Map([['/ping', ping], ['/play', play], ['/report', report], ['/suggest', suggest], ['/rate', rate], ['/comment/delete', uncomment]]).get(pathname)
      if (write) {
        const body = await readBody(request)
        const ok = body && (await write(env.DB, body, request.headers.get('User-Agent') || '', request))
        return reply(ok ? 204 : 400)
      }
      if (request.method === 'GET' && pathname === '/ratings') return reply(200, await cached('ratings', 300, () => ratings(env.DB)), 'public, max-age=300')
      if (request.method === 'GET' && pathname === '/movie') {
        const info = await movieInfo(env.DB, searchParams.get('id') || '', searchParams.get('device'), env)
        return info ? reply(200, info) : reply(400, { error: 400 })
      }
      if (request.method === 'POST' && pathname === '/comment') {
        const body = await readBody(request, 2000)
        const result = body && (await comment(env.DB, body, await accountFrom(request, env.DB)))
        return result ? reply(result.limit ? 429 : 200, result) : reply(400, { error: 400 })
      }
      if (request.method === 'POST' && pathname === '/comment/moderate') {
        const status = await authorize(request, env, env.DB)
        if (status !== 200) return reply(status, { error: status })
        const body = await readBody(request, 2000)
        return reply(body && (await moderate(env.DB, body)) ? 204 : 400)
      }
      if (request.method === 'POST' && pathname === '/account/code') {
        const body = await readBody(request)
        const r = body ? await requestCode(env.DB, env, body, request.headers.get('CF-Connecting-IP') || 'unknown') : { status: 400 }
        return reply(r.status, r)
      }
      if (request.method === 'POST' && pathname === '/account/verify') {
        const body = await readBody(request)
        const r = body ? await verifyCode(env.DB, env, body, request.headers.get('User-Agent') || '') : { status: 400 }
        return reply(r.status, r)
      }
      if (pathname === '/account' || pathname === '/account/logout' || pathname === '/account/delete' || pathname === '/account/sync' || pathname === '/account/watch') {
        const account = await accountFrom(request, env.DB)
        if (!account) return reply(401, { error: 401 })
        if (request.method === 'POST' && pathname === '/account/watch') {
          const body = await readBody(request)
          const r = body ? await claimScreen(env.DB, account, body) : { status: 400 }
          return reply(r.status, r.status === 204 ? undefined : r)
        }
        if (request.method === 'GET' && pathname === '/account') return reply(200, { profile: profileOf(account, env) })
        if (request.method === 'POST' && pathname === '/account') {
          const body = await readBody(request, MAX_PHOTO_CHARS + 5000)
          const r = body ? await saveProfile(env.DB, env, account, body) : { status: 400 }
          return reply(r.status, r)
        }
        if (request.method === 'POST' && pathname === '/account/sync') {
          return reply(200, { code: await accountSync(env.DB, account, await readBody(request)) })
        }
        if (request.method === 'POST' && pathname === '/account/logout') {
          const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '')
          await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?1`).bind(await sha256(token)).run()
          return reply(204)
        }
        if (request.method === 'POST' && pathname === '/account/delete') {
          await deleteAccount(env.DB, account.uid)
          return reply(204)
        }
      }
      if (request.method === 'GET' && pathname === '/photo') {
        const img = await photo(env.DB, searchParams.get('u'))
        if (!img) return reply(404, { error: 404 })
        return new Response(img.bytes, { headers: { ...headers, 'Content-Type': img.type, 'Cache-Control': 'public, max-age=31536000, immutable' } })
      }
      if (request.method === 'GET' && pathname === '/unsubscribe') {
        const html = await unsubscribe(env.DB, env, searchParams.get('u'), searchParams.get('t'))
        return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
      }
      if (request.method === 'POST' && pathname === '/account/photo/remove') {
        const status = await authorize(request, env, env.DB)
        if (status !== 200) return reply(status, { error: status })
        const body = await readBody(request)
        if (!body || !/^[0-9a-f]{16}$/.test(body.uid ?? '')) return reply(400)
        await env.DB.prepare(`UPDATE accounts SET photo = NULL WHERE uid = ?1`).bind(body.uid).run()
        return reply(204)
      }
      if (pathname === '/admin/accounts' || pathname === '/admin/account' || pathname === '/admin/session/revoke') {
        const status = await authorize(request, env, env.DB)
        if (status !== 200) return reply(status, { error: status })
        if (request.method === 'GET' && pathname === '/admin/accounts') return reply(200, await accountsForAdmin(env.DB))
        const body = request.method === 'POST' ? await readBody(request) : null
        if (!body) return reply(400)
        const ok = pathname === '/admin/account' ? await updateAccount(env.DB, body) : await revokeSessions(env.DB, body)
        return reply(ok ? 204 : 400)
      }
      if (request.method === 'GET' && pathname === '/top') return reply(200, await cached('top', 1800, () => top(env.DB)), 'public, max-age=600')
      if (pathname === '/sync' && request.method === 'POST') {
        const body = await readBody(request, MAX_SYNC_CHARS)
        if (!body) return reply(400)
        const code = await syncSave(env.DB, body)
        return code ? reply(200, { code }) : reply(404, { error: 404 })
      }
      if (pathname === '/sync' && request.method === 'GET') {
        const saved = await syncLoad(env.DB, searchParams.get('code'))
        return saved ? reply(200, saved) : reply(404, { error: 404 })
      }
      if (request.method === 'POST' && pathname === '/suggest/done') {
        const status = await authorize(request, env, env.DB)
        if (status !== 200) return reply(status, { error: status })
        const body = await readBody(request)
        if (!body || !Number.isInteger(body.sid)) return reply(400)
        await env.DB.prepare(`UPDATE suggestions SET done = 1 WHERE sid = ?1`).bind(body.sid).run()
        await notifyRequest(env.DB, env, body.sid).catch((e) => console.error(e))
        return reply(204)
      }
      if (request.method === 'GET' && pathname === '/stats') {
        const status = await authorize(request, env, env.DB)
        if (status !== 200) return reply(status, { error: status })
        const today = dayOf(now())
        let to = searchParams.get('to') || today
        let from = searchParams.get('from') || addDays(to, -6)
        if (!DAY.test(from) || !DAY.test(to) || from > to) return reply(400, { error: 400 })
        if (to > today) to = today
        if (from > to) from = to
        if (from < addDays(to, -(MAX_RANGE_DAYS - 1))) from = addDays(to, -(MAX_RANGE_DAYS - 1))
        // The older fields stay for installed apps whose admin panel still reads them.
        // The heavy totals are shared for 5 min; comments stay live so moderation shows at once.
        const [summary, comments, emails, parties] = await Promise.all([
          cached(`stats-${from}-${to}`, 300, async () => {
            const [legacy, range] = await Promise.all([stats(env.DB), rangeStats(env.DB, from, to)])
            return { ...legacy, ...range }
          }),
          commentsForAdmin(env.DB),
          emailsForAdmin(env.DB),
          partiesForAdmin(env.DB, from, to).catch(() => null),
        ])
        return reply(200, { ...summary, comments, emails, parties })
      }
      return reply(404, { error: 404 })
    } catch (e) {
      console.error(e)
      return reply(500, { error: 500 })
    }
  },
}
