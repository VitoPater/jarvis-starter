/**
 * Music on one sentence (computer MCP: play_music and media): the music really starts, it is not
 * enough that the player opened. Before, Jarvis opened Spotify and sent the play key right away:
 * the app was still starting, the key went nowhere (on Windows it toggled whatever else was playing)
 * and YouTube opened on its front page, where there is nothing to play.
 *
 *   Spotify, macOS    AppleScript `play` (it starts the app itself), then the state is read until it
 *                     says `playing`, and `play` is sent again while the app is still waking up.
 *                     A Spotify link or URI plays through `play track`.
 *   Spotify, Windows  the app starts through its spotify: address, then Jarvis waits for its session
 *                     in the Windows media controls (GlobalSystemMediaTransportControls) and sends it
 *                     Play, not the play/pause toggle, until it reports Playing. Without those
 *                     controls (very old Windows) the play key once the Spotify window is up.
 *   Hudba (Music)     macOS: play, and when nothing is queued, the whole library.
 *   YouTube           the first video of a search (yt-dlp, server/media.mjs) opens in the browser on
 *                     its own address, where it starts by itself. Without a search: the results page.
 *
 * Every script is static: names come from fixed tables, a Spotify URI is checked by a pattern and
 * reaches AppleScript as an argument and PowerShell as an environment variable.
 */
import { spawn } from 'node:child_process'

const IS_WIN = process.platform === 'win32'
const IS_MAC = process.platform === 'darwin'
const SYS32 = IS_WIN ? `${process.env.SystemRoot || 'C:\\Windows'}\\System32` : ''
const POWERSHELL = IS_WIN ? `${SYS32}\\WindowsPowerShell\\v1.0\\powershell.exe` : ''
const OSA = '/usr/bin/osascript'

/** How long Jarvis waits for a player that is just starting to report that it plays. */
const START_WAIT_MS = 15_000

// ── pure helpers ──────────────────────────────────────────────────────────

const SPOTIFY_KINDS = 'track|album|playlist|artist|episode|show'

/**
 * A Spotify link (open.spotify.com, also with /intl-xx/ and ?si=) or URI as a spotify: URI, else null.
 *   https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=x  →  spotify:track:4uLU6hMCjMI75M1A2tKUQC
 */
export function spotifyUri(input) {
  const raw = String(input ?? '').trim()
  const uri = new RegExp(`^spotify:(${SPOTIFY_KINDS}):([A-Za-z0-9]{22})$`).exec(raw)
  if (uri) return `spotify:${uri[1]}:${uri[2]}`
  const link = new RegExp(`^https://open\\.spotify\\.com/(?:intl-[a-z]{2}(?:-[A-Za-z]{2})?/)?(${SPOTIFY_KINDS})/([A-Za-z0-9]{22})(?:[/?#].*)?$`).exec(raw)
  return link ? `spotify:${link[1]}:${link[2]}` : null
}

/** A YouTube video id from a link (watch, youtu.be, shorts, music.youtube), else null. */
export function youtubeId(input) {
  const raw = String(input ?? '').trim()
  let url
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '')
  let id = null
  if (host === 'youtube.com') id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/?#]+)/.exec(url.pathname)?.[1] ?? null
  else if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0]
  return id && /^[\w-]{11}$/.test(id) ? id : null
}

/** The address of a video that starts by itself when it opens. */
export const watchUrl = (id) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}&autoplay=1`
export const resultsUrl = (query) => `https://www.youtube.com/results?search_query=${encodeURIComponent(String(query ?? '').trim().slice(0, 200))}`

/**
 * The video to play from search results: the first one that is not a live stream and is a song or
 * a mix (30 s to 3 h), else simply the first one.
 */
export function pickVideo(entries) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && /^[\w-]{11}$/.test(String(e.id ?? '')))
  return list.find((e) => !e.live && (e.duration === null || e.duration === undefined || (e.duration >= 30 && e.duration <= 10_800))) ?? list[0] ?? null
}

/** Which app the user means: spotify, music (Apple Music, Hudba) or youtube. Unknown → null. */
export function playerOf(app) {
  const a = String(app ?? '').trim().toLowerCase()
  if (/spotify/.test(a)) return 'spotify'
  if (/youtube|^yt$/.test(a)) return 'youtube'
  if (/^(music|apple music|hudba|itunes)$/.test(a)) return 'music'
  return null
}

// ── running programs ──────────────────────────────────────────────────────

/** Runs a program to its end: { code, out, err }. Never throws. */
function exec(bin, args, { env = null, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...(env ? { env: { ...process.env, ...env } } : {}) })
    } catch (e) {
      return resolve({ code: 1, out: '', err: String(e?.message ?? e) })
    }
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout.on('data', (d) => (out = `${out}${d}`.slice(-8000)))
    child.stderr.on('data', (d) => (err = `${err}${d}`.slice(-2000)))
    child.on('error', (e) => (clearTimeout(timer), resolve({ code: 1, out: out.trim(), err: e.message })))
    child.on('exit', (code) => (clearTimeout(timer), resolve({ code: code ?? 1, out: out.trim(), err: err.trim() })))
  })
}

const osa = (lines, args = [], opts) => exec(OSA, [...lines.flatMap((l) => ['-e', l]), ...args], opts)

/** macOS refused Jarvis the control of another app (Automation permission). */
const automationDenied = (err) => /-1743|not authori[sz]ed|nie je povolen/i.test(String(err ?? ''))
const AUTOMATION_HINT = 'macOS nepovolil Jarvisovi ovládať prehrávač. Povoľ to v Nastaveniach systému → Súkromie a bezpečnosť → Automatizácia (pri appke, v ktorej Jarvis beží) a skús to znova.'

// ── macOS ─────────────────────────────────────────────────────────────────

/** Is the app installed? `open -Ra` only looks it up, it starts nothing. */
const macInstalled = async (app) => (await exec('/usr/bin/open', ['-Ra', app], { timeoutMs: 8000 })).code === 0
/** Is the app running? Asked without Apple Events (no Automation permission needed, nothing starts). */
const macRunning = async (app) => (await exec('/usr/bin/pgrep', ['-x', app], { timeoutMs: 8000 })).code === 0

/**
 * Spotify on macOS: play (or play `uri`) and wait until it reports `playing`. While the app is still
 * starting, `play` is sent again every two seconds. Prints the last state.
 */
const MAC_SPOTIFY = [
  'on run argv',
  '  set u to ""',
  '  if (count of argv) > 0 then set u to item 1 of argv',
  '  set waitSteps to 30',
  '  tell application "Spotify"',
  '    if u is "" then',
  '      play',
  '    else',
  '      play track u',
  '    end if',
  '  end tell',
  '  repeat with i from 1 to waitSteps',
  '    delay 0.5',
  '    tell application "Spotify"',
  '      if player state is playing then return "playing"',
  '      if i mod 4 is 0 then',
  '        if u is "" then',
  '          play',
  '        else',
  '          play track u',
  '        end if',
  '      end if',
  '    end tell',
  '  end repeat',
  '  tell application "Spotify" to return (player state as text)',
  'end run',
]

/** Apple Music: play; with nothing queued, the whole library. Prints the last state. */
const MAC_MUSIC = [
  'tell application "Music"',
  '  play',
  '  repeat 6 times',
  '    delay 0.5',
  '    if player state is playing then return "playing"',
  '  end repeat',
  '  if (count of tracks of library playlist 1) > 0 then play library playlist 1',
  '  repeat 6 times',
  '    delay 0.5',
  '    if player state is playing then return "playing"',
  '  end repeat',
  '  return (player state as text)',
  'end tell',
]

async function macPlay(player, uri) {
  const app = player === 'music' ? 'Music' : 'Spotify'
  if (!(await macInstalled(app))) return { ok: false, error: player === 'music' ? 'appka Hudba sa nenašla' : 'Spotify nie je nainštalovaný' }
  const r = player === 'music' ? await osa(MAC_MUSIC, [], { timeoutMs: 30_000 }) : await osa(MAC_SPOTIFY, uri ? [uri] : [], { timeoutMs: START_WAIT_MS + 20_000 })
  if (r.code !== 0) return { ok: false, error: automationDenied(r.err) ? AUTOMATION_HINT : r.err || 'prehrávač neodpovedá' }
  if (r.out === 'playing') return { ok: true, state: 'playing', app }
  return { ok: false, state: r.out, error: `${app === 'Music' ? 'Hudba' : app} sa otvoril, ale nehrá (stav: ${r.out || 'neznámy'}). Nemá čo pustiť: povedz konkrétnu pieseň alebo playlist.` }
}

const MAC_VERB = { play_pause: 'playpause', play: 'play', pause: 'pause', next: 'next track', previous: 'previous track' }

/** media(action) on macOS: the running player (Spotify before Music) gets the command; `play` is checked. */
async function macMedia(action) {
  let app = null
  for (const name of ['Spotify', 'Music']) {
    if (await macRunning(name)) {
      app = name
      break
    }
  }
  if (!app) {
    if (action === 'play' || action === 'play_pause') return macPlay((await macInstalled('Spotify')) ? 'spotify' : 'music', null)
    return { ok: false, error: 'nehrá Spotify ani Hudba' }
  }
  if (action === 'play') return macPlay(app === 'Music' ? 'music' : 'spotify', null)
  const r = await osa([`tell application "${app}" to ${MAC_VERB[action]}`], [], { timeoutMs: 15_000 })
  return r.code === 0 ? { ok: true, app } : { ok: false, error: automationDenied(r.err) ? AUTOMATION_HINT : r.err || 'prehrávač neodpovedá' }
}

// ── Windows ───────────────────────────────────────────────────────────────

/**
 * Windows media controls from PowerShell 5.1. Environment:
 *   J_ACTION   play | pause | play_pause | next | previous
 *   J_APP      the session's app (spotify) or empty for the session Windows considers current
 *   J_PROC     process name of that app, J_LAUNCH the address that starts it (spotify: or a spotify: URI)
 *   J_OPEN     1 = open J_LAUNCH even when the app runs (a link to play)
 *   J_WAIT_MS  how long to wait for the app's session and for Playing
 *   J_KEY      the virtual key to press when the media controls are not available
 * Prints one JSON line: { ok, state, via, error }.
 */
const WIN_MEDIA = [
  "$ErrorActionPreference = 'Stop'",
  'function Done($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); exit 0 }',
  'function Key([int]$code) {',
  "  $k = Add-Type -PassThru -Name K -Namespace JarvisMusic -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'",
  '  $k::keybd_event([byte]$code, 0, 0, [UIntPtr]::Zero); $k::keybd_event([byte]$code, 0, 2, [UIntPtr]::Zero)',
  '}',
  '$mgr = $null',
  'try {',
  '  Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]',
  "  $script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  // A WinRT call that fails (no desktop session, the player went away) gives null, it never ends the script.
  '  function Await($op, [Type]$type) { try { $t = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op)); if ($t.Wait(5000)) { $t.Result } else { $null } } catch { $null } }',
  '  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])',
  '} catch { $mgr = $null }',
  'function Session {',
  '  if (-not $mgr) { return $null }',
  "  if ($env:J_APP) { return $mgr.GetSessions() | Where-Object { $_.SourceAppUserModelId -match $env:J_APP } | Select-Object -First 1 }",
  '  return $mgr.GetCurrentSession()',
  '}',
  "function State($s) { try { return \"$($s.GetPlaybackInfo().PlaybackStatus)\" } catch { return 'Unknown' } }",
  '$wait = [int]$env:J_WAIT_MS',
  '$deadline = [DateTime]::Now.AddMilliseconds($wait)',
  '$started = $false',
  'if ($env:J_LAUNCH) {',
  "  $running = $env:J_PROC -and (Get-Process -Name $env:J_PROC -ErrorAction SilentlyContinue)",
  "  if (-not $running -or $env:J_OPEN -eq '1') {",
  "    try { Start-Process $env:J_LAUNCH } catch { Done @{ ok = $false; error = 'not-installed' } }",
  '    $started = -not $running',
  '  }',
  '}',
  'if (-not $mgr) {',
  '  if ($env:J_PROC) {',
  '    while ([DateTime]::Now -lt $deadline) {',
  '      $p = Get-Process -Name $env:J_PROC -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1',
  '      if ($p) { break }',
  '      Start-Sleep -Milliseconds 400',
  '    }',
  "    if (-not $p) { Done @{ ok = $false; error = 'not-started' } }",
  '    if ($started) { Start-Sleep -Milliseconds 2500 }',
  '  }',
  '  Key ([int]$env:J_KEY)',
  "  Done @{ ok = $true; state = 'unknown'; via = 'key' }",
  '}',
  '$tries = 0',
  'do {',
  '  $s = Session',
  '  if ($s) {',
  "    if ($env:J_ACTION -ne 'play') {",
  '      $op = switch ($env:J_ACTION) { "pause" { $s.TryPauseAsync() } "next" { $s.TrySkipNextAsync() } "previous" { $s.TrySkipPreviousAsync() } default { $s.TryTogglePlayPauseAsync() } }',
  '      $r = Await $op ([bool])',
  "      Done @{ ok = [bool]$r; state = (State $s); via = 'session'; error = $(if ($r) { $null } else { 'refused' }) }",
  '    }',
  "    if ((State $s) -eq 'Playing') { Done @{ ok = $true; state = 'Playing'; via = 'session' } }",
  '    if ($tries -lt 6) { $null = Await ($s.TryPlayAsync()) ([bool]); $tries++ }',
  '  }',
  '  Start-Sleep -Milliseconds 700',
  '} while ([DateTime]::Now -lt $deadline)',
  '$s = Session',
  "if ($s) { Done @{ ok = $false; state = (State $s); via = 'session'; error = 'not-playing' } }",
  // The app never showed up in the media controls (some versions do only once they play): its window
  // gets the play key, unless another player is playing now (the key would stop that one instead).
  'if ($env:J_APP) {',
  '  $cur = $mgr.GetCurrentSession()',
  "  if ($cur -and (State $cur) -eq 'Playing') { Done @{ ok = $false; via = 'session'; error = 'no-session' } }",
  '  $p = Get-Process -Name $env:J_PROC -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1',
  "  if (-not $p) { Done @{ ok = $false; error = 'not-started' } }",
  '}',
  'Key ([int]$env:J_KEY)',
  "Done @{ ok = $true; state = 'unknown'; via = 'key' }",
].join('\n')

/** Windows virtual keys of the media buttons. */
const WIN_KEYS = { play_pause: 179, play: 179, pause: 179, next: 176, previous: 177 }

async function winMedia({ action, app = '', proc = '', launch = '', open = false, waitMs = 4000 }) {
  const r = await exec(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN_MEDIA], {
    env: { J_ACTION: action, J_APP: app, J_PROC: proc, J_LAUNCH: launch, J_OPEN: open ? '1' : '0', J_WAIT_MS: String(waitMs), J_KEY: String(WIN_KEYS[action] ?? 179) },
    timeoutMs: waitMs + 30_000,
  })
  const line = r.out.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'))
  try {
    return JSON.parse(line)
  } catch {
    return { ok: false, error: r.err || `PowerShell skončil ${r.code}` }
  }
}

const WIN_ERRORS = {
  'not-installed': 'Spotify sa nepodarilo spustiť, asi nie je nainštalovaný.',
  'not-started': 'Spotify sa nespustil včas.',
  'no-session': 'Spotify sa otvoril, ale Windows o ňom ešte nevie ako o prehrávači. Skús to o chvíľu znova.',
  'not-playing': 'Spotify sa otvoril, ale nehrá. Nemá čo pustiť: povedz konkrétnu pieseň alebo playlist.',
  refused: 'Prehrávač príkaz odmietol.',
}

async function winSpotify(uri) {
  const r = await winMedia({ action: 'play', app: 'spotify', proc: 'Spotify', launch: uri || 'spotify:', open: Boolean(uri), waitMs: START_WAIT_MS })
  if (r.ok) return { ok: true, state: r.state, app: 'Spotify', via: r.via }
  return { ok: false, error: WIN_ERRORS[r.error] ?? r.error ?? 'Spotify neodpovedá' }
}

// ── public ────────────────────────────────────────────────────────────────

/**
 * play_music: { app, query } → { ok, text } (text is what Jarvis is told, in Slovak).
 * `openUrl` opens a web address in the default browser, `search` finds YouTube videos
 * (server/media.mjs searchYoutube): both come from the caller, so this module stays testable.
 */
export async function playMusic({ app, query = '' } = {}, { openUrl, search }) {
  const words = String(query ?? '').trim().slice(0, 200)
  const player = playerOf(app) ?? (youtubeId(words) ? 'youtube' : 'spotify')

  if (player === 'youtube') {
    const linked = youtubeId(words)
    if (linked) {
      const r = await openUrl(watchUrl(linked))
      return r.ok ? { ok: true, text: 'Video je otvorené v prehliadači a spustí sa samo.' } : { ok: false, text: `Nepodarilo sa otvoriť: ${r.error}` }
    }
    if (!words) return { ok: false, text: 'Na YouTube potrebujem vedieť, čo pustiť: pieseň, interpreta alebo žáner. Spýtaj sa ho jednou vetou.' }
    let video = null
    let why = ''
    try {
      video = pickVideo(await search(words))
    } catch (err) {
      why = err?.message ?? String(err)
    }
    if (!video) {
      const r = await openUrl(resultsUrl(words))
      if (!r.ok) return { ok: false, text: `Nepodarilo sa otvoriť YouTube: ${r.error}` }
      return { ok: true, text: `Video sa nepodarilo vyhľadať${why ? ` (${why})` : ''}, otvoril som výsledky hľadania „${words}" na YouTube. Povedz mu, nech klikne na video, samo sa nespustí.` }
    }
    const r = await openUrl(watchUrl(video.id))
    if (!r.ok) return { ok: false, text: `Nepodarilo sa otvoriť YouTube: ${r.error}` }
    return { ok: true, text: `Hrá na YouTube v prehliadači: ${video.title || words}. Keby prehliadač zablokoval automatické spustenie, stačí kliknúť na video.` }
  }

  if (player === 'music') {
    if (!IS_MAC) return { ok: false, text: 'Apple Music viem pustiť len na Macu. Na tomto počítači použi Spotify alebo YouTube.' }
    if (words) return { ok: false, text: 'V appke Hudba neviem hľadať podľa názvu. Pustím to na YouTube alebo v Spotify?' }
    const r = await macPlay('music', null)
    return r.ok ? { ok: true, text: 'Hudba hrá.' } : { ok: false, text: r.error }
  }

  // Spotify. A link or URI is played exactly; plain words Spotify cannot search without the user's
  // Spotify login (its Web API), so Jarvis says it and offers YouTube rather than playing something else.
  const uri = words ? spotifyUri(words) : null
  if (words && !uri) {
    return {
      ok: false,
      text: 'Konkrétnu pieseň podľa názvu v Spotify pustiť neviem (Spotify to dovolí len cez jeho prihlásenie pre vývojárov). Ponúkni: pustím ju na YouTube, alebo v Spotify pustím, čo hral naposledy, alebo pošli odkaz zo Spotify.',
    }
  }
  if (IS_MAC) {
    const r = await macPlay('spotify', uri)
    return r.ok ? { ok: true, text: 'Spotify hrá.' } : { ok: false, text: r.error }
  }
  if (IS_WIN) {
    const r = await winSpotify(uri)
    if (!r.ok) return { ok: false, text: r.error }
    return { ok: true, text: r.via === 'key' ? 'Spotify je spustený a poslal som mu Play. Či hrá, tento Windows nepovie: keby nie, povedz mu, nech skúsi „pusti hudbu" znova.' : 'Spotify hrá.' }
  }
  return { ok: false, text: 'Na tomto systéme hudbu zatiaľ pustiť neviem.' }
}

/** media(action): play_pause, play, pause, next, previous on the player that runs. { ok, error? } */
export async function mediaAction(action) {
  if (!MAC_VERB[action]) return { ok: false, error: 'neznáma akcia' }
  if (IS_MAC) return macMedia(action)
  if (IS_WIN) {
    // `play` waits a moment for the player to report Playing; Play, not the toggle, so music that plays keeps playing.
    const r = await winMedia({ action, waitMs: action === 'play' ? 4000 : 0 })
    if (r.ok) return { ok: true }
    return { ok: false, error: r.error === 'not-playing' ? 'prehrávač nehrá, asi nemá čo pustiť. Povedz, čo pustiť (play_music).' : WIN_ERRORS[r.error] ?? r.error ?? 'nepodarilo sa' }
  }
  return { ok: false, error: 'na tomto systéme to zatiaľ neviem' }
}

/** The scripts, for the tests (they must stay static). */
export const SCRIPTS = { MAC_SPOTIFY, MAC_MUSIC, WIN_MEDIA }
