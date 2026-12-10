// The first minutes of a new installation: the language of the computer, no form of address yet,
// and a login window that Jarvis follows on his own.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'jarvis-first-setup-'))
process.env.JARVIS_CONFIG = join(dir, 'jarvis.json')
process.env.LC_ALL = 'cs_CZ.UTF-8'
delete process.env.JARVIS_LANG
delete process.env.JARVIS_LANG_FROM_CONFIG

const { getConfig, systemLang } = await import('../hud/server/config.mjs')
const { watchLogin } = await import('../hud/server/login-watch.mjs')

// The watch's timers do not hold the server open (unref): the test keeps the process alive itself.
const alive = setInterval(() => {}, 1000)
test.after(() => clearInterval(alive))

test('before the setup the computer decides the language, not the "sk" of the example config', () => {
  assert.equal(systemLang(), 'cs')
  const cfg = getConfig()
  assert.equal(cfg.configured, false)
  assert.equal(cfg.language, 'cs')
})

test('before the setup nobody is called "pane"', () => {
  assert.equal(getConfig().address, '')
})

test('a login window is followed until it goes through, then the brain is told once', async () => {
  let checks = 0
  let told = 0
  const done = new Promise((resolve) => {
    watchLogin('test_login', {
      everyMs: 5,
      check: async () => ++checks >= 3,
      onSignedIn: () => {
        told++
        resolve()
      },
    })
  })
  // A second click on the button while the first watch runs starts nothing new.
  assert.equal(watchLogin('test_login', { everyMs: 5, check: async () => true, onSignedIn: () => told++ }), true)
  await done
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(checks, 3)
  assert.equal(told, 1)
})

test('a login nobody finishes is given up after its time', async () => {
  let told = 0
  watchLogin('slow_login', { everyMs: 5, forMs: 20, check: async () => false, onSignedIn: () => told++ })
  await new Promise((r) => setTimeout(r, 60))
  // The watch is over: a new one may start.
  let again = 0
  await new Promise((resolve) => watchLogin('slow_login', { everyMs: 5, check: async () => true, onSignedIn: () => resolve(again++) }))
  assert.equal(told, 0)
  assert.equal(again, 1)
})

test('an action without a check is not watched', () => {
  assert.equal(watchLogin('garmin_login', { onSignedIn: () => {} }), false)
})
