import { TMP } from './setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const { jpegBytes, pruneCamera, cameraLook, cameraSet, cameraOn, cameraContextNote, routeCameraPost, brainCamera } = await import('../hud/server/camera.mjs')
const { openStream } = await import('../hud/server/sse.mjs')
const { allowedTools } = await import('../hud/server/brain.mjs')
const { toolMeta } = await import('../hud/server/tools-meta.mjs')

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)])
const dataUrl = (buf) => `data:image/jpeg;base64,${buf.toString('base64')}`

/** A window listening to the events of the HUD: the lines it has been sent so far. */
function listen() {
  const req = new EventEmitter()
  req.headers = {}
  req.socket = { setTimeout() {}, setNoDelay() {}, setKeepAlive() {} }
  const lines = []
  const res = { writeHead() {}, write: (chunk) => lines.push(String(chunk)), end() {}, on() {}, flushHeaders() {} }
  openStream(req, res, { role: 'browser' })
  const events = (name) =>
    lines
      .filter((l) => l.includes(`event: ${name}\n`))
      .map((l) => JSON.parse(/data: (.*)\n/.exec(l)[1]))
  return { events, close: () => req.emit('close') }
}

/** A POST of the page as the route sees it. */
function post(path, body) {
  const req = new EventEmitter()
  const out = {}
  const res = { writeHead: (status) => (out.status = status), end: (text) => (out.body = JSON.parse(text)) }
  const done = routeCameraPost(req, res, path).then((handled) => ({ handled, ...out }))
  queueMicrotask(() => {
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
  return done
}

test('only a real JPEG from the page is taken as a picture', () => {
  assert.equal(jpegBytes(dataUrl(JPEG)).length, JPEG.length)
  assert.equal(jpegBytes(`data:image/png;base64,${JPEG.toString('base64')}`), null)
  assert.equal(jpegBytes(dataUrl(Buffer.alloc(300, 1))), null, 'no JPEG header')
  assert.equal(jpegBytes(dataUrl(JPEG.subarray(0, 20))), null, 'too small to be a picture')
  assert.equal(jpegBytes('data:image/jpeg;base64,../../etc/passwd'), null)
  assert.equal(jpegBytes(undefined), null)
  assert.equal(jpegBytes(dataUrl(Buffer.concat([JPEG, Buffer.alloc(1_600_000)]))), null, 'over the limit')
})

test('a look asks the window, takes its pictures and hands the files to the brain', async () => {
  const win = listen()
  const pending = cameraLook({ timeoutMs: 3000 })
  const [asked] = win.events('camera')
  assert.match(asked.look, /^[0-9a-f]{12}$/)
  const r = await post('/api/camera/shot', { id: asked.look, now: dataUrl(JPEG), strip: dataUrl(JPEG), width: 1280, height: 720, frames: 8, seconds: 8, started: true })
  assert.deepEqual([r.handled, r.status, r.body.ok], [true, 200, true])
  const look = await pending
  assert.equal(look.ok, true)
  assert.deepEqual([look.width, look.height, look.frames, look.seconds, look.started], [1280, 720, 8, 8, true])
  assert.ok(look.file.startsWith(join(TMP, 'data', 'cache', 'camera')))
  assert.deepEqual(readFileSync(look.file), JPEG)
  assert.deepEqual(readFileSync(look.strip), JPEG)
  // the camera is known to be on now, and the brain is told
  assert.equal(cameraOn(), true)
  assert.match(cameraContextNote(), /camera_look/)
  // a second answer to the same look is nobody's
  assert.equal((await post('/api/camera/shot', { id: asked.look, now: dataUrl(JPEG) })).status, 404)
  win.close()
})

test('a look without the strip, a refused camera and a silent window all end with a clear answer', async () => {
  const win = listen()
  let pending = cameraLook({ timeoutMs: 3000 })
  await post('/api/camera/shot', { id: win.events('camera').at(-1).look, now: dataUrl(JPEG), width: 640, height: 480, frames: 5, seconds: 5 })
  let look = await pending
  assert.deepEqual([look.ok, look.strip, look.frames, look.seconds, look.started], [true, null, 0, 0, false])

  pending = cameraLook({ timeoutMs: 3000 })
  await post('/api/camera/shot', { id: win.events('camera').at(-1).look, error: 'Kamera je zamietnutá.' })
  assert.deepEqual(await pending, { ok: false, error: 'Kamera je zamietnutá.' })

  pending = cameraLook({ timeoutMs: 3000 })
  const bad = await post('/api/camera/shot', { id: win.events('camera').at(-1).look, now: 'data:text/html;base64,PGI+' })
  assert.equal(bad.status, 400)
  assert.equal((await pending).ok, false)

  look = await cameraLook({ timeoutMs: 60 })
  assert.equal(look.ok, false)
  assert.match(look.error, /neodpovedala/)
  win.close()
})

test('the camera goes on and off on the word of the brain, and the page keeps the server posted', async () => {
  const win = listen()
  assert.deepEqual(await brainCamera({ op: 'on' }), { ok: true, on: true })
  assert.deepEqual(await brainCamera({ op: 'off' }), { ok: true, on: false })
  assert.deepEqual(win.events('camera').slice(-2), [{ set: true }, { set: false }])
  assert.equal(cameraOn(), false)
  assert.equal(cameraContextNote(), '')
  assert.equal((await post('/api/camera/state', { on: true })).body.on, true)
  assert.equal(cameraOn(), true)
  assert.equal((await post('/api/camera/state', { on: false })).body.on, false)
  assert.equal(cameraSet(false).on, false)
  assert.equal((await post('/api/camera/other', {})).handled, false)
  win.close()
})

test('the camera folder keeps only the last few pictures', async () => {
  const dir = join(TMP, 'camera-prune')
  mkdirSync(dir, { recursive: true })
  const now = Date.now()
  for (let i = 0; i < 9; i++) {
    const file = join(dir, `look-${i}.jpg`)
    writeFileSync(file, JPEG)
    utimesSync(file, new Date(now - i * 1000), new Date(now - i * 1000))
  }
  const old = join(dir, 'look-old.jpg')
  writeFileSync(old, JPEG)
  utimesSync(old, new Date(now - 11 * 60_000), new Date(now - 11 * 60_000))
  writeFileSync(join(dir, 'notes.txt'), 'not a picture')
  assert.equal(await pruneCamera(dir, now), 4)
  assert.deepEqual(readdirSync(dir).sort(), ['look-0.jpg', 'look-1.jpg', 'look-2.jpg', 'look-3.jpg', 'look-4.jpg', 'look-5.jpg', 'notes.txt'])
  assert.equal(existsSync(old), false)
  assert.equal(await pruneCamera(join(TMP, 'no-such-folder')), 0)
})

test('the brain may use the camera tools and the conversation names them', () => {
  const tools = allowedTools()
  assert.ok(tools.includes('mcp__jarvis-hud__camera_look'))
  assert.ok(tools.includes('mcp__jarvis-hud__camera'))
  assert.equal(toolMeta('mcp__jarvis-hud__camera_look').label, 'Pozerám sa cez kameru')
})
