import './setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

const { hudAction } = await import('../hud/server/chat.mjs')
const { openStream } = await import('../hud/server/sse.mjs')
const { allowedTools } = await import('../hud/server/brain.mjs')
const { toolMeta } = await import('../hud/server/tools-meta.mjs')

/** A window listening to the events of the HUD: the `world` events it has been sent so far. */
function listen() {
  const req = new EventEmitter()
  req.headers = {}
  req.socket = { setTimeout() {}, setNoDelay() {}, setKeepAlive() {} }
  const lines = []
  const res = { writeHead() {}, write: (chunk) => lines.push(String(chunk)), end() {}, on() {}, flushHeaders() {} }
  openStream(req, res, { role: 'browser' })
  const worlds = () => lines.filter((l) => l.includes('event: world\n')).map((l) => JSON.parse(/data: (.*)\n/.exec(l)[1]))
  return { worlds, close: () => req.emit('close') }
}

test('hud_open opens a known planet on the screen and closes it again', () => {
  const win = listen()
  try {
    assert.deepEqual(hudAction({ action: 'open', orb: 'posta' }), { ok: true })
    assert.deepEqual(win.worlds().at(-1), { open: 'posta' })
    assert.deepEqual(hudAction({ action: 'open', orb: null }), { ok: true })
    assert.deepEqual(win.worlds().at(-1), { open: null })
  } finally {
    win.close()
  }
})

test('hud_open refuses a planet that does not exist and sends nothing', () => {
  const win = listen()
  try {
    const before = win.worlds().length
    const r = hudAction({ action: 'open', orb: 'neexistuje-xyz' })
    assert.equal(r.ok, false)
    assert.match(r.error, /nepoznám/)
    assert.equal(win.worlds().length, before)
  } finally {
    win.close()
  }
})

test('the brain may call hud_open and its chip has a label', () => {
  assert.ok(allowedTools().includes('mcp__jarvis-hud__hud_open'))
  assert.equal(toolMeta('mcp__jarvis-hud__hud_open').label, 'Otváram planétu')
})
