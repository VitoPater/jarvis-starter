/**
 * The camera: Jarvis looks through it when he is asked to.
 *
 * The camera is read in the page (hud/public/js/hands.js) and the picture stays there. Only when
 * the brain calls `camera_look` does the server ask the page for one look: the page answers with
 * the frame of this moment and a strip of the last seconds, so the model also sees what the user
 * has just done. Both go to the model as pictures. They are kept in data/cache/camera only as long
 * as the brain needs to read them: a handful of files, none older than ten minutes.
 *
 *   POST /api/camera/state   { on }                      the page says whether its camera is on
 *   POST /api/camera/shot    { id, now, strip, … }       the page's answer to one look
 *   brain (server.mjs, /api/brain/hud)   action 'camera', op 'look' | 'on' | 'off'
 *   event `camera`           { look: id } | { set: true | false }
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { DATA_DIR, errMsg, log, readJson, sendJson, writeFileAtomic } from './util.mjs'
import { send } from './sse.mjs'

const DIR = join(DATA_DIR, 'cache', 'camera')
/** A page that has not said "still on" for this long has closed or lost its camera. */
const ALIVE_MS = 45_000
/** Switching the camera on, the permission prompt and the first frames all fit in this. */
const LOOK_MS = 25_000
const KEEP_FILES = 6
const KEEP_MS = 10 * 60_000
const MAX_IMAGE = 1_500_000

let seenOn = 0
/** id → { resolve, timer } of looks the page has not answered yet. */
const waiting = new Map()

/** Is a camera on in some window right now? */
export const cameraOn = () => Date.now() - seenOn < ALIVE_MS

/** One line for the brain's context, only while the camera is on. */
export function cameraContextNote() {
  return cameraOn() ? 'Kamera je zapnutá a používateľ je v zábere. Keď sa pýta, čo drží, čo robí, čo má na sebe alebo čo je okolo neho, pozri sa cez camera_look, neháda sa.' : ''
}

const JPEG = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/

/** A JPEG data URL from the page as bytes, or null when it is anything else. */
export function jpegBytes(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_IMAGE * 1.4) return null
  const m = JPEG.exec(dataUrl)
  if (!m) return null
  const buf = Buffer.from(m[1], 'base64')
  if (buf.length < 64 || buf.length > MAX_IMAGE) return null
  if (buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null
  return buf
}

/** Old pictures go: the camera folder never holds more than the last few looks. */
export async function pruneCamera(dir = DIR, now = Date.now()) {
  let names = []
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.jpg'))
  } catch {
    return 0
  }
  const files = []
  for (const name of names) {
    const s = await stat(join(dir, name)).catch(() => null)
    if (s) files.push({ name, at: s.mtimeMs })
  }
  files.sort((a, b) => b.at - a.at)
  let gone = 0
  for (const [i, f] of files.entries()) {
    if (i < KEEP_FILES && now - f.at < KEEP_MS) continue
    await unlink(join(dir, f.name)).catch(() => {})
    gone++
  }
  return gone
}

/**
 * One look through the camera. The window that has the camera (or the one that owns the voice,
 * which then switches it on) answers. → { ok, file, strip, width, height, seconds, started } | { ok: false, error }
 */
export function cameraLook({ timeoutMs = LOOK_MS } = {}) {
  const id = randomBytes(6).toString('hex')
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id)
      resolve({ ok: false, error: 'Kamera neodpovedala. Okno Jarvisa musí byť otvorené na tomto počítači.' })
    }, timeoutMs)
    waiting.set(id, { resolve, timer })
    send('camera', { look: id })
  })
}

/** Switches the camera window on or off in the window that owns the voice. */
export function cameraSet(on) {
  send('camera', { set: Boolean(on) })
  if (!on) seenOn = 0
  return { ok: true, on: Boolean(on) }
}

/** The brain's side: hud('camera', { op }). */
export async function brainCamera(body = {}) {
  if (body.op === 'on') return cameraSet(true)
  if (body.op === 'off') return cameraSet(false)
  return cameraLook()
}

async function takeShot(body) {
  const id = String(body.id ?? '')
  const look = waiting.get(id)
  if (!look) return { status: 404, body: { ok: false, error: 'na tento pohľad už nikto nečaká' } }
  waiting.delete(id)
  clearTimeout(look.timer)
  if (body.error) {
    look.resolve({ ok: false, error: String(body.error).slice(0, 300) })
    return { status: 200, body: { ok: true } }
  }
  const now = jpegBytes(body.now)
  if (!now) {
    look.resolve({ ok: false, error: 'Kamera neposlala obraz.' })
    return { status: 400, body: { ok: false, error: 'chýba obrázok (JPEG)' } }
  }
  const strip = jpegBytes(body.strip)
  try {
    await mkdir(DIR, { recursive: true, mode: 0o700 })
    const stamp = `${Date.now()}-${id}`
    const file = join(DIR, `look-${stamp}.jpg`)
    await writeFileAtomic(file, now, 0o600)
    let stripFile = null
    if (strip) {
      stripFile = join(DIR, `strip-${stamp}.jpg`)
      await writeFileAtomic(stripFile, strip, 0o600)
    }
    seenOn = Date.now()
    pruneCamera().catch(() => {})
    const num = (v, max) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(0, Math.round(Number(v)))) : 0)
    look.resolve({ ok: true, file, strip: stripFile, width: num(body.width, 8000), height: num(body.height, 8000), frames: stripFile ? num(body.frames, 24) : 0, seconds: stripFile ? num(body.seconds, 120) : 0, started: body.started === true })
    return { status: 200, body: { ok: true } }
  } catch (err) {
    log('camera', errMsg(err))
    look.resolve({ ok: false, error: `Záber sa nepodarilo uložiť: ${errMsg(err)}` })
    return { status: 500, body: { ok: false, error: errMsg(err) } }
  }
}

export async function routeCameraPost(req, res, path) {
  if (path === '/api/camera/state') {
    const body = await readJson(req, 2_000)
    seenOn = body.on === true ? Date.now() : 0
    sendJson(res, 200, { ok: true, on: cameraOn() })
    return true
  }
  if (path === '/api/camera/shot') {
    const r = await takeShot(await readJson(req, 4_500_000))
    sendJson(res, r.status, r.body)
    return true
  }
  return false
}
