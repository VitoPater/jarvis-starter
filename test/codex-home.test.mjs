/** Codex that cannot write into its own folder (hud/server/codex-home.mjs). A stand-in folder, the real one is never touched. */
import { TMP } from './setup.mjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { codexHomeProblem, codexHomeText, explainCodexExit, inCodexSandbox } from '../hud/server/codex-home.mjs'

const REPO = join(import.meta.dirname, '..')
const RAW = 'Reading additional input from stdin...\nError: failed to initialize in-process app-server client: Access is denied. (os error 5)\n'
const home = (name) => {
  const dir = join(TMP, name)
  mkdirSync(dir, { recursive: true })
  return dir
}
const POSIX = process.platform === 'win32' || process.getuid?.() === 0 ? 'needs POSIX permissions and an ordinary user' : false

test('a writable folder is fine and nothing is left in it', () => {
  const dir = home('cx-ok')
  writeFileSync(join(dir, 'installation_id'), 'abc')
  assert.equal(codexHomeProblem({ CODEX_HOME: dir }), null)
  assert.deepEqual(readdirSync(dir), ['installation_id'])
})

test('a folder that is not there is a problem, not a crash', () => {
  assert.equal(codexHomeProblem({ CODEX_HOME: join(TMP, 'cx-none') }).code, 'ENOENT')
})

test('a folder or an installation id that cannot be written', { skip: POSIX }, () => {
  const ro = home('cx-ro')
  chmodSync(ro, 0o500)
  assert.equal(codexHomeProblem({ CODEX_HOME: ro }).code, 'EACCES')
  chmodSync(ro, 0o700)
  const file = home('cx-file')
  writeFileSync(join(file, 'installation_id'), 'abc')
  chmodSync(join(file, 'installation_id'), 0o400)
  assert.equal(codexHomeProblem({ CODEX_HOME: file }).code, 'EACCES')
})

test('the raw end of Codex becomes a reason with what to do', () => {
  const env = { CODEX_HOME: join(TMP, 'cx-none') }
  assert.match(explainCodexExit(RAW, env), /nemôže zapisovať do svojho priečinka/)
  assert.match(explainCodexExit(RAW, { ...env, CODEX_SANDBOX: 'seatbelt' }), /zvnútra Codexu/)
  // Jarvis can write there and Codex still could not: what Codex says counts.
  const fine = { CODEX_HOME: home('cx-fine') }
  assert.match(explainCodexExit(RAW, fine), /nemôže zapisovať do svojho priečinka .*Access is denied/)
  assert.match(explainCodexExit('failed to initialize in-process app-server client: timed out', fine), /nepodarilo spustiť \(timed out\)/)
  assert.equal(explainCodexExit('Error: something else', env), null)
  assert.equal(inCodexSandbox({ CODEX_SANDBOX: 'seatbelt' }), true)
  assert.doesNotMatch(codexHomeText({ home: 'x', code: 'EPERM', sandbox: true }), /[–—]/)
})

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => resolve(port))
  })
})

test('hud.mjs replaces a server that sits where Codex cannot work', { skip: POSIX, timeout: 90_000 }, async () => {
  const port = await freePort()
  const good = home('cx-live')
  const data = home('cx-data')
  const cfg = join(TMP, 'cx-jarvis.json')
  writeFileSync(cfg, JSON.stringify({ name: 'Test', ai: 'codex', surface: 'browser' }))
  const bin = join(TMP, 'codex')
  writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const env = { ...process.env, PORT: String(port), JARVIS_AI: 'codex', JARVIS_CODEX_BIN: bin, JARVIS_DATA_DIR: data, JARVIS_CONFIG: cfg, JARVIS_SCHEDULE_DRY: '1', JARVIS_NO_AUTOSTART: '1', JARVIS_TELEMETRY: '0', JARVIS_LOCAL_VOICE: '0', JARVIS_TTS: 'off', JARVIS_PREPARE: '0' }
  const info = async () => {
    try {
      return await (await fetch(`http://localhost:${port}/api/setup`, { signal: AbortSignal.timeout(2000) })).json()
    } catch {
      return null
    }
  }
  const old = spawn(process.execPath, [join(REPO, 'hud', 'server.mjs')], { cwd: REPO, env: { ...env, CODEX_HOME: join(TMP, 'cx-none') }, stdio: 'ignore' })
  try {
    let i = null
    for (let n = 0; n < 60 && !i; n++) {
      await new Promise((r) => setTimeout(r, 250))
      i = await info()
    }
    assert.equal(i?.codexBlocked, true)
    const r = spawnSync(process.execPath, [join(REPO, 'scripts', 'hud.mjs'), '--server'], { cwd: REPO, env: { ...env, CODEX_HOME: good }, encoding: 'utf8', timeout: 60_000 })
    assert.match(r.stdout, /Spúšťam ho znova/, r.stdout + r.stderr)
    assert.equal((await info())?.codexBlocked, false)
  } finally {
    spawnSync(process.execPath, [join(REPO, 'scripts', 'hud.mjs'), '--stop'], { cwd: REPO, env, timeout: 30_000 })
    old.kill('SIGKILL')
  }
})

test('the arguments of the voice brain fit into a Windows command line however long PATH is', async () => {
  const bin = join(TMP, process.platform === 'win32' ? 'codex.cmd' : 'codex')
  writeFileSync(bin, process.platform === 'win32' ? '@exit /b 1\r\n' : '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const saved = { bin: process.env.JARVIS_CODEX_BIN, path: process.env.PATH }
  process.env.JARVIS_CODEX_BIN = bin
  process.env.PATH = `${saved.path}${process.platform === 'win32' ? ';' : ':'}${'x'.repeat(5000)}`
  try {
    const { CodexBrain } = await import('../hud/server/brain-codex.mjs')
    const brain = new CodexBrain({ hudUrl: 'http://localhost:1', token: 't' })
    await brain.start('test')
    assert.ok(brain.mcpArgs.join(' ').length < 4000, String(brain.mcpArgs.join(' ').length))
    assert.ok(brain.mcpArgs.some((a) => a.includes('env_vars') && a.includes('HUD_BRAIN_TOKEN_FILE')))
    assert.equal(brain.env.HUD_URL, 'http://localhost:1')
    brain.stop()
  } finally {
    process.env.PATH = saved.path
    if (saved.bin === undefined) delete process.env.JARVIS_CODEX_BIN
    else process.env.JARVIS_CODEX_BIN = saved.bin
  }
})
