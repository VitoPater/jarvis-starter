/**
 * The first run on somebody else's computer: Czech instead of Slovak, a man's voice when the natural
 * voices are not there, a Claude login that ran out, another AI in Settings, a login window that
 * finds its program, and a clean end of a script on Windows.
 * Runs against a temporary folder, never the real config or data, and makes no sound.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = mkdtempSync(join(tmpdir(), 'jarvis-first-run-'))
process.env.JARVIS_DATA_DIR = join(dir, 'data')
process.env.JARVIS_MEMORY_DIR = join(dir, 'memory')
process.env.JARVIS_CONFIG = join(dir, 'jarvis.json')
process.env.JARVIS_TTS = 'off'
process.env.JARVIS_STT = 'browser'
delete process.env.JARVIS_LANG
delete process.env.JARVIS_LANG_FROM_CONFIG
delete process.env.JARVIS_AI
delete process.env.JARVIS_EDGE_VOICE
mkdirSync(process.env.JARVIS_DATA_DIR, { recursive: true })
mkdirSync(process.env.JARVIS_MEMORY_DIR, { recursive: true })
const writeConfig = (cfg) => writeFileSync(process.env.JARVIS_CONFIG, JSON.stringify(cfg))
// The config is read again when the file's time changes: two writes in one millisecond would look like one.
const pause = () => new Promise((r) => setTimeout(r, 25))
writeConfig({ name: 'Lumír Novák', address: 'pane', formal: true, city: 'Ostrava', language: 'cs' })
after(() => rmSync(dir, { recursive: true, force: true }))

const { effectiveLang, getConfig } = await import('../hud/server/config.mjs')
const { addressRule, buildPersona, contextLine } = await import('../hud/server/persona.mjs')
const { COMMON_PHRASES, commonPhrases, speakable } = await import('../hud/server/tts.mjs')
const { NOT_SIGNED_IN } = await import('../hud/server/brain.mjs')
const { PROVIDERS, aiOptions, aiProvider, cleanEnv } = await import('../hud/server/provider.mjs')
const { applySettings, settingsBody, validateSettings } = await import('../hud/server/settings.mjs')
const { psEncode, terminalLaunch, WIN_FRONT } = await import('../hud/server/terminal.mjs')
const { agentEnv } = await import('../hud/server/util.mjs')
const { pickBrowserVoice } = await import('../hud/public/js/browser-voice.js')
const { TAP_NOTHING_S, TAP_PAUSE_S, createHearing, tapOver } = await import('../hud/public/js/speech-end.js')

// ── Czech ──────────────────────────────────────────────────────────────

test('a Czech Jarvis is told to speak Czech and nowhere to speak Slovak', () => {
  assert.equal(effectiveLang(), 'cs')
  const persona = buildPersona()
  assert.match(persona, /hovoríš a píšeš PO ČESKY/)
  assert.match(persona, /Hovoríš po česky\./)
  assert.doesNotMatch(persona, /Hovoríš po slovensky/)
  // The ready-made phrases before a tool are the Czech ones.
  assert.match(persona, /„Podívám se do kalendáře\."/)
  assert.doesNotMatch(persona, /„Pozriem kalendár\."/)
  // Every message reminds him, and so does every background job.
  assert.match(contextLine({ via: 'text', film: false }), /odpovedaj po česky/)
  assert.match(addressRule(), /je po česky\.$/)
})

test('a Slovak Jarvis keeps his Slovak', async () => {
  await pause()
  writeConfig({ name: 'Martin', address: 'pane', formal: true, language: 'sk' })
  assert.equal(effectiveLang(), 'sk')
  const persona = buildPersona()
  assert.match(persona, /Hovoríš po slovensky\./)
  assert.doesNotMatch(persona, /Hovoríš po česky\./)
  assert.match(persona, /„Pozriem kalendár\."/)
  assert.doesNotMatch(contextLine({ via: 'text', film: false }), /po česky/)
  assert.doesNotMatch(addressRule(), /po česky/)
})

test('units and abbreviations are read in the language Jarvis speaks', () => {
  assert.equal(speakable('Spali ste 5 h a 20 min, napr. včera.', 'sk'), 'Spali ste 5 hodín a 20 minút, napríklad včera.')
  assert.equal(speakable('Spal jste 5 h a 20 min, např. včera.', 'cs'), 'Spal jste 5 hodin a 20 minut, například včera.')
  assert.equal(speakable('1 h, 2 h, 1 min, 3 min atd.', 'cs'), '1 hodina, 2 hodiny, 1 minuta, 3 minuty a tak dále')
  assert.equal(commonPhrases('cs').length, COMMON_PHRASES.length)
  assert.deepEqual(commonPhrases('sk'), COMMON_PHRASES)
})

test('the language of the status follows the settings, also after a change', async () => {
  const { readFileSync: read } = await import('node:fs')
  // The server reads the language through effectiveLang() for every status (no value fixed at the start).
  const server = read(join(REPO, 'hud', 'server.mjs'), 'utf8')
  assert.match(server, /lang: effectiveLang\(\) === 'cs' \? 'cs-CZ' : 'sk-SK'/)
  assert.doesNotMatch(server, /process\.env\.JARVIS_LANG \|\| 'sk'/)
  await pause()
  const res = await applySettings({ language: 'cs' })
  assert.equal(res.language, 'cs')
  assert.equal(effectiveLang(), 'cs')
  assert.equal(res.voice.id, 'cs-CZ-AntoninNeural')
  await pause()
  assert.equal((await applySettings({ language: 'sk' })).voice.id, 'sk-SK-LukasNeural')
})

test('a config saved with a byte order mark (Notepad, PowerShell) is still read', async () => {
  await pause()
  writeFileSync(process.env.JARVIS_CONFIG, `\uFEFF${JSON.stringify({ name: 'Lumír', language: 'cs', assistant: { gender: 'male' } })}`)
  assert.equal(getConfig().configured, true)
  assert.equal(getConfig().name, 'Lumír')
  assert.equal(effectiveLang(), 'cs')
  // And a change from the screen writes it back without losing what was there.
  await pause()
  const res = await applySettings({ user: { city: 'Brno' } })
  assert.equal(res.language, 'cs')
  assert.equal(JSON.parse(readFileSync(process.env.JARVIS_CONFIG, 'utf8')).name, 'Lumír')
  await pause()
  writeConfig({ name: 'Martin', address: 'pane', formal: true, language: 'sk' })
})

// ── the browser's own voice ────────────────────────────────────────────

const WINDOWS_EDGE = [
  { name: 'Microsoft Vlasta Online (Natural) - Czech (Czech Republic)', lang: 'cs-CZ' },
  { name: 'Microsoft Antonin Online (Natural) - Czech (Czech Republic)', lang: 'cs-CZ' },
  { name: 'Microsoft Jakub - Czech (Czech Republic)', lang: 'cs-CZ' },
  { name: 'Microsoft Viktoria Online (Natural) - Slovak (Slovakia)', lang: 'sk-SK' },
  { name: 'Microsoft Lukas Online (Natural) - Slovak (Slovakia)', lang: 'sk-SK' },
  { name: 'Microsoft Filip - Slovak (Slovakia)', lang: 'sk-SK' },
]

test('the stand-in voice is the man or the woman the user chose', () => {
  assert.match(pickBrowserVoice(WINDOWS_EDGE, 'cs-CZ', 'male').voice.name, /Antonin/)
  assert.match(pickBrowserVoice(WINDOWS_EDGE, 'cs-CZ', 'female').voice.name, /Vlasta/)
  assert.match(pickBrowserVoice(WINDOWS_EDGE, 'sk-SK', 'male').voice.name, /Lukas/)
  assert.match(pickBrowserVoice(WINDOWS_EDGE, 'sk-SK', 'female').voice.name, /Viktoria/)
  // Only the voices Windows itself has, no online ones: still the right one.
  const local = WINDOWS_EDGE.filter((v) => !/Online/.test(v.name))
  assert.deepEqual(pickBrowserVoice(local, 'cs-CZ', 'male'), { voice: local[0], match: true })
})

test('a computer with only the other voice says so, and a missing language is not replaced by another one', () => {
  const chrome = [{ name: 'Google čeština', lang: 'cs-CZ' }, { name: 'Zuzana', lang: 'cs-CZ' }]
  const r = pickBrowserVoice(chrome, 'cs-CZ', 'male')
  assert.equal(r.match, false)
  assert.ok(r.voice)
  assert.equal(pickBrowserVoice(chrome, 'cs-CZ', 'female').match, true)
  assert.deepEqual(pickBrowserVoice(chrome, 'sk-SK', 'male'), { voice: null, match: null })
  assert.equal(pickBrowserVoice([{ name: 'Hlas 1', lang: 'cs_CZ' }], 'cs-CZ', 'male').match, null)
  assert.deepEqual(pickBrowserVoice([], 'cs-CZ', 'male'), { voice: null, match: null })
})

// ── tap to talk ends on its own ────────────────────────────────────────

/** Plays loudness readings every 50 ms and returns the second at which the tapped recording ends (null: never). */
function tapRun(levelAt, seconds, { measured = true } = {}) {
  const hearing = createHearing()
  hearing.reset(0)
  for (let t = 0.05; t <= seconds; t += 0.05) {
    hearing.feed(levelAt(t), t)
    if (tapOver({ t, since: 0, tappedAt: 0.2, heard: { measured, ...hearing.state(t) } })) return Math.round(t * 100) / 100
  }
  return null
}
const ROOM = 0.002
const VOICE = 0.08
/** The recording ended about `pause` seconds after the last loud moment (readings come every 50 ms). */
const endsAfter = (end, lastLoud, pause = TAP_PAUSE_S) => assert.ok(end !== null && Math.abs(end - (lastLoud + pause)) <= 0.15, `ended at ${end}, expected about ${lastLoud + pause}`)

test('a tapped recording ends a moment after the user stops speaking', () => {
  // Two seconds of speech with the small gaps words have (a quarter of a second each), then silence.
  const sentence = (t) => (t > 0.5 && t < 2.5 ? (t % 1 > 0.75 ? ROOM : VOICE) : ROOM)
  endsAfter(tapRun(sentence, 20), 2.5)
  // A pause in the middle shorter than the limit does not cut the sentence in two.
  const withPause = (t) => ((t > 0.5 && t < 2) || (t > 3 && t < 5) ? VOICE : ROOM)
  endsAfter(tapRun(withPause, 20), 5)
})

test('nobody speaks: it gives up, and a loud room is not speech', () => {
  // Counted from the tap (0.2 s into the recording).
  endsAfter(tapRun(() => ROOM, 20), 0.2, TAP_NOTHING_S)
  // A fan that hums steadily at a level a quiet voice would have: still "nobody spoke".
  endsAfter(tapRun((t) => 0.02 + 0.002 * Math.sin(t * 40), 20), 0.2, TAP_NOTHING_S)
  // The same fan with somebody speaking over it: the sentence is heard and its end found.
  endsAfter(tapRun((t) => (t > 1 && t < 3 ? 0.09 : 0.02), 20), 3)
})

test('speech from the first moment, a quiet voice and a missing reading', () => {
  // The user is already speaking when the recording starts: the room is learnt at the first gap.
  endsAfter(tapRun((t) => (t < 2 ? (t > 0.9 && t < 1.1 ? ROOM : VOICE) : ROOM), 20), 2)
  endsAfter(tapRun((t) => (t > 1 && t < 3 ? 0.02 : 0.001), 20), 3)
  // While somebody keeps talking nothing ends (words have gaps, shorter than the pause).
  assert.equal(tapRun((t) => (t % 1 > 0.9 ? ROOM : VOICE), 30), null)
  // A room so loud that speech never stands out of it is not cut after eight seconds: the click ends it, as before.
  assert.equal(tapRun(() => VOICE, 30), null)
  // Without a loudness reading only the limit (or a click) ends it.
  assert.equal(tapRun(() => ROOM, 30, { measured: false }), null)
  assert.equal(tapOver({ t: 91, since: 0, tappedAt: 0.2, heard: { measured: false } }), true)
})

test('with the recogniser of the browser the pause is counted from the last word', () => {
  assert.equal(tapOver({ t: 5, since: 0, tappedAt: 0.2, browser: true, heardAt: 4 }), false)
  assert.equal(tapOver({ t: 6, since: 0, tappedAt: 0.2, browser: true, heardAt: 4 }), true)
  assert.equal(tapOver({ t: 7, since: 0, tappedAt: 0.2, browser: true }), false)
  assert.equal(tapOver({ t: 8.5, since: 0, tappedAt: 0.2, browser: true }), true)
})

// ── a login that ran out ───────────────────────────────────────────────

test('every way the Claude CLI says "not signed in" is recognised', () => {
  for (const text of [
    'Invalid API key · Please run /login',
    'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}}',
    '401 OAuth access token has expired',
    'OAuth access token has expired',
    'Not logged in · Please run /login',
    'API Error: 401 Unauthorized',
    'Failed to authenticate: OAuth session expired and could not be refreshed',
  ]) assert.match(text, NOT_SIGNED_IN, text)
  for (const text of ['Mozog neodpovedal včas.', 'API Error: 529 Overloaded', 'rate limit reached, resets at 4010', 'File has 401 lines']) assert.doesNotMatch(text, NOT_SIGNED_IN, text)
})

test('the brain tries once more on a fresh process before it bothers the user', async () => {
  const { Brain } = await import('../hud/server/brain.mjs')
  const brain = new Brain({ hudUrl: 'http://127.0.0.1:1', token: 'x', warmup: false })
  const written = []
  let restarts = 0
  brain.proc = { stdin: { writable: true, write: (line) => written.push(JSON.parse(line)) } }
  brain.restart = async () => {
    restarts++
  }
  const events = []
  const sink = { error: (text, extra) => events.push(['error', text, extra]), done: () => events.push(['done']), delta: () => {}, tool: () => {}, blockBreak: () => {} }
  const turn = brain.run({ text: 'Dobrý den', via: 'text', film: false }, sink)
  await new Promise((r) => setImmediate(r))
  assert.equal(written.length, 1)
  const expired = { type: 'result', subtype: 'error_during_execution', is_error: true, result: '401 OAuth access token has expired' }
  brain.onLine(JSON.stringify(expired))
  await new Promise((r) => setImmediate(r))
  // One quiet restart, the same message again, nothing on the screen yet.
  assert.equal(restarts, 1)
  assert.equal(written.length, 2)
  assert.deepEqual(written[1], written[0])
  assert.deepEqual(events, [])
  // Still not signed in: now the user sees it, with the button that opens the login.
  brain.onLine(JSON.stringify(expired))
  await turn
  assert.equal(restarts, 1)
  assert.deepEqual(events, [['error', 'Claude nie je prihlásený alebo prihlásenie vypršalo.', { fix: 'claude_login' }]])
  assert.equal(brain.authFailed, true)
  // The next message (after the user signed in) starts on a clean process.
  const next = brain.run({ text: 'Jste tam?', via: 'text', film: false }, sink)
  await new Promise((r) => setImmediate(r))
  assert.equal(restarts, 2)
  assert.equal(brain.authFailed, false)
  brain.onLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Ano.' }))
  await next
  assert.deepEqual(events.at(-1), ['done'])
  for (const job of brain.queue) clearTimeout(job.timer)
})

test('a login that is already gone when Jarvis starts is known from the warm-up', async () => {
  const { Brain } = await import('../hud/server/brain.mjs')
  const brain = new Brain({ hudUrl: 'http://127.0.0.1:1', token: 'x', warmup: false })
  let restarts = 0
  const written = []
  brain.proc = { stdin: { writable: true, write: (line) => written.push(line) } }
  brain.restart = async () => {
    restarts++
  }
  brain.state = 'starting'
  brain.queue.push({ warmup: true, t0: Date.now() })
  brain.onLine(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' }))
  assert.equal(brain.authFailed, true)
  assert.equal(brain.status().lastError, 'Claude nie je prihlásený alebo prihlásenie vypršalo.')
  // The first message gets one fresh process (the user may have signed in meanwhile), not two.
  const events = []
  const sink = { error: (text, extra) => events.push([text, extra]), done: () => events.push(['done']), delta: () => {}, tool: () => {}, blockBreak: () => {} }
  const turn = brain.run({ text: 'Dobrý den', via: 'text', film: false }, sink)
  await new Promise((r) => setImmediate(r))
  assert.equal(restarts, 1)
  brain.onLine(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' }))
  await turn
  assert.equal(restarts, 1)
  assert.deepEqual(events, [['Claude nie je prihlásený alebo prihlásenie vypršalo.', { fix: 'claude_login' }]])
})

// ── the environment of the AI's own program ────────────────────────────

test('nothing of the Claude session Jarvis was started from reaches his own Claude', () => {
  const env = agentEnv({
    PATH: '/usr/bin',
    HOME: '/Users/x',
    CLAUDECODE: '1',
    CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
    CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: '1',
    CLAUDE_AGENT_SDK_VERSION: '0.2.0',
    CLAUDE_AGENT_SDK_MCP_NO_PREFIX: '1',
    CLAUDE_PID: '123',
    CLAUDE_EFFORT: 'high',
    CLAUDE_PREVIEW_CLASSIFIER_FLOOR: '1',
    ANTHROPIC_BASE_URL: 'https://example.invalid',
    ANTHROPIC_API_KEY: 'k',
    OPENAI_API_KEY: 'k',
    CLAUDE_CONFIG_DIR: '/Users/x/.claude-work',
    JARVIS_LANG: 'cs',
  })
  assert.deepEqual(Object.keys(env).sort(), ['CLAUDE_CONFIG_DIR', 'HOME', 'JARVIS_LANG', 'PATH'])
  const saved = { ...process.env }
  Object.assign(process.env, { CLAUDECODE: '1', CLAUDE_AGENT_SDK_VERSION: '1', CLAUDE_CODE_SESSION_ID: 's', ANTHROPIC_BASE_URL: 'u' })
  try {
    const clean = cleanEnv()
    for (const key of ['CLAUDECODE', 'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_CODE_SESSION_ID', 'ANTHROPIC_BASE_URL']) assert.equal(clean[key], undefined, key)
    assert.equal(clean.DISABLE_AUTOUPDATER, '1')
  } finally {
    for (const key of ['CLAUDECODE', 'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_CODE_SESSION_ID', 'ANTHROPIC_BASE_URL']) if (saved[key] === undefined) delete process.env[key]
    Object.assign(process.env, saved)
  }
})

// ── the login window ───────────────────────────────────────────────────

test('the login window on Windows runs the program by its full path, in a clean environment', () => {
  const find = (name) => (name === 'claude' ? "C:\\Users\\Ján O'Neil\\.local\\bin\\claude.exe" : null)
  const plan = terminalLaunch('claude_login', { platform: 'win32', repo: 'C:\\Users\\Ján\\Jarvis', env: { SystemRoot: 'C:\\Windows' }, find, childEnv: { Path: 'C:\\Windows' } })
  const script = Buffer.from(plan.args[5], 'base64').toString('utf16le')
  assert.equal(script, `${WIN_FRONT}; $Host.UI.RawUI.WindowTitle = 'Prihlásenie do Claude'; & 'C:\\Users\\Ján O''Neil\\.local\\bin\\claude.exe' auth login`)
  assert.equal(plan.args[5], psEncode(script))
  assert.deepEqual(plan.options.env, { Path: 'C:\\Windows' })
  // A program that is not found keeps its bare name, as before.
  const bare = terminalLaunch('codex_login', { platform: 'win32', repo: 'C:\\J', find: () => null })
  assert.match(Buffer.from(bare.args[5], 'base64').toString('utf16le'), /; codex login$/)
  assert.equal(bare.options.env, undefined)
})

test('the login window on macOS and Linux quotes the full path for the shell', () => {
  const find = (name) => (name === 'claude' ? "/Users/o'neil/.local/bin/claude" : name === 'node' ? '/opt/node dir/bin/node' : null)
  const mac = terminalLaunch('claude_login', { platform: 'darwin', repo: '/Users/x/Jarvis', find })
  assert.equal(mac.args.at(-1), `cd '/Users/x/Jarvis' && clear && '/Users/o'\\''neil/.local/bin/claude' auth login`)
  if (process.platform !== 'win32') {
    const echoed = spawnSync('/bin/sh', ['-c', `printf %s '/Users/o'\\''neil/.local/bin/claude'`], { encoding: 'utf8' })
    assert.equal(echoed.stdout, "/Users/o'neil/.local/bin/claude")
  }
  const linux = terminalLaunch('doctor', { platform: 'linux', repo: '/x', exists: (p) => p === '/usr/bin/xterm', find })
  assert.match(linux.args[3], /^'\/opt\/node dir\/bin\/node' scripts\/doctor\.mjs; exec/)
})

// ── another AI in Settings ─────────────────────────────────────────────

test('Settings list every AI and switch only to one that is installed', async () => {
  const options = settingsBody().brain.options
  assert.deepEqual(options.map((o) => o.id), Object.keys(PROVIDERS))
  assert.deepEqual(options, aiOptions())
  assert.throws(() => validateSettings({ brain: 'gpt' }, []), /brain:/)
  assert.throws(() => validateSettings({ brain: '__proto__' }, []), /brain:/)
  const real = { claude: PROVIDERS.claude.bin, codex: PROVIDERS.codex.bin }
  PROVIDERS.claude.bin = () => '/fake/claude'
  PROVIDERS.codex.bin = () => null
  try {
    assert.throws(() => validateSettings({ brain: 'codex' }, []), (err) => err.status === 409 && /nie je nainštalovaný/.test(err.message))
    PROVIDERS.codex.bin = () => '/fake/codex'
    assert.deepEqual(validateSettings({ brain: 'codex' }, []), { brain: 'codex' })
    await pause()
    const res = await applySettings({ brain: 'codex' })
    assert.deepEqual(res.changed, ['brain'])
    assert.equal(JSON.parse(readFileSync(process.env.JARVIS_CONFIG, 'utf8')).ai, 'codex')
    assert.equal(getConfig().ai, 'codex')
    assert.equal(aiProvider().id, 'codex')
    assert.equal(res.brain.id, 'codex')
    // .env decides before the settings do: then the screen cannot change it.
    process.env.JARVIS_AI = 'claude'
    assert.equal(settingsBody().brain.locked, true)
    assert.throws(() => validateSettings({ brain: 'codex' }, []), (err) => err.status === 409 && /JARVIS_AI/.test(err.message))
  } finally {
    delete process.env.JARVIS_AI
    PROVIDERS.claude.bin = real.claude
    PROVIDERS.codex.bin = real.codex
  }
})

// ── a clean end on Windows ─────────────────────────────────────────────

test('the exit guard is loaded with the environment and only changes Windows', async () => {
  const before = process.exit
  await import('../hud/server/exit-guard.mjs')
  if (process.platform === 'win32') assert.equal(process[Symbol.for('jarvis.exitGuard')], true)
  else assert.equal(process.exit, before)
  assert.match(readFileSync(join(REPO, 'hud', 'server', 'env.mjs'), 'utf8'), /^import '\.\/exit-guard\.mjs'/m)
  assert.match(readFileSync(join(REPO, 'hud', 'server', 'util.mjs'), 'utf8'), /^import '\.\/exit-guard\.mjs'/m)
})

test('on Windows process.exit waits a moment and still ends with the given code', () => {
  // The guard itself, run as Windows would run it: the wait is real, the code is passed on.
  const script = `
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await import(${JSON.stringify(new URL('../hud/server/exit-guard.mjs', import.meta.url).href)})
    const t0 = Date.now()
    process.on('exit', (code) => console.log(JSON.stringify({ code, waited: Date.now() - t0 })))
    process.exit(3)
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
  assert.equal(r.status, 3)
  const out = JSON.parse(r.stdout.trim())
  assert.equal(out.code, 3)
  assert.ok(out.waited >= 150, `waited ${out.waited} ms`)
})

test('no shipped file has a letter outside ASCII in its name (the tar of Windows garbles it and the update is refused)', () => {
  const manifest = JSON.parse(readFileSync(join(REPO, 'jarvis.manifest.json'), 'utf8'))
  const odd = Object.keys(manifest.files).filter((rel) => /[^\x20-\x7e]/.test(rel))
  assert.deepEqual(odd, [])
  // On Windows a new version is unpacked by Node itself, which reads names as UTF-8.
  assert.match(readFileSync(join(REPO, 'scripts', 'update', 'source.mjs'), 'utf8'), /if \(IS_WIN && process\.env\.JARVIS_UPDATE_TAR !== '1'\) \{\s+try \{\s+if \(extractTarGz\(file, dest\) > 0\) return 'node'/)
})

test('the built-in unpacker keeps a file name with diacritics', async () => {
  const { gzipSync } = await import('node:zlib')
  const { existsSync } = await import('node:fs')
  const { extractTarGz } = await import('../scripts/update/untar.mjs')
  // One file in a top folder, its name in a pax header the way GitHub writes names outside ASCII.
  const block = (name, size, type) => {
    const head = Buffer.alloc(512)
    head.write(name, 0, 100, 'utf8')
    head.write('0000644\0', 100, 'ascii')
    head.write('0000000\0', 108, 'ascii')
    head.write('0000000\0', 116, 'ascii')
    head.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii')
    head.write('00000000000\0', 136, 'ascii')
    head.write('        ', 148, 'ascii')
    head.write(type, 156, 'ascii')
    head.write('ustar\0' + '00', 257, 'ascii')
    let sum = 0
    for (const b of head) sum += b
    head.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
    return head
  }
  const padded = (buf) => Buffer.concat([buf, Buffer.alloc((512 - (buf.length % 512)) % 512)])
  const path = 'pkg-1.0/Spustiť Jarvisa.command'
  const record = (text) => {
    let len = Buffer.byteLength(text) + 3
    while (Buffer.byteLength(`${len} ${text}\n`) !== len) len = Buffer.byteLength(`${len} ${text}\n`)
    return Buffer.from(`${len} ${text}\n`)
  }
  const pax = record(`path=${path}`)
  const body = Buffer.from('#!/bin/sh\n')
  const tar = Buffer.concat([block('pkg-1.0/PaxHeader', pax.length, 'x'), padded(pax), block('pkg-1.0/Spusti__ Jarvisa.command', body.length, '0'), padded(body), Buffer.alloc(1024)])
  const file = join(dir, 'named.tar.gz')
  const out = join(dir, 'named')
  writeFileSync(file, gzipSync(tar))
  mkdirSync(out, { recursive: true })
  assert.equal(extractTarGz(file, out), 1)
  assert.ok(existsSync(join(out, 'Spustiť Jarvisa.command')))
})

test('the voice worker reads its requests on a thread (asyncio cannot attach a pipe from Node on Windows)', () => {
  const worker = readFileSync(join(REPO, 'hud', 'server', 'tts', 'edge_worker.py'), 'utf8')
  assert.doesNotMatch(worker, /^\s*await loop\.connect_read_pipe/m)
  assert.match(worker, /threading\.Thread\(target=read_stdin/)
})
