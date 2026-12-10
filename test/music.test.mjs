/**
 * Music on one sentence (hud/server/music.mjs, the computer MCP tools play_music and media): which
 * player is meant, which Spotify and YouTube addresses are accepted, which video of a search plays,
 * that YouTube never opens on a page with nothing to play, and that the scripts stay static.
 *
 *   node --test test/music.test.mjs
 */
import './setup.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const { SCRIPTS, pickVideo, playMusic, playerOf, resultsUrl, spotifyUri, watchUrl, youtubeId } = await import('../hud/server/music.mjs')
const { allowedTools } = await import('../hud/server/brain.mjs')
const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..')

test('music: Spotify links and URIs, nothing else', () => {
  assert.equal(spotifyUri('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc'), 'spotify:track:4uLU6hMCjMI75M1A2tKUQC')
  assert.equal(spotifyUri('https://open.spotify.com/intl-sk/playlist/37i9dQZF1DXcBWIGoYBM5M'), 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(spotifyUri('spotify:album:1ATL5GLyefJaxhQzSPVrLX'), 'spotify:album:1ATL5GLyefJaxhQzSPVrLX')
  for (const bad of ['Daft Punk', 'spotify:track:short', 'http://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', 'https://evil.com/track/4uLU6hMCjMI75M1A2tKUQC', 'spotify:track:4uLU6hMCjMI75M1A2tKUQC" & do shell script "x', '']) {
    assert.equal(spotifyUri(bad), null, bad)
  }
})

test('music: YouTube video ids from every kind of link', () => {
  assert.equal(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ?si=x'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeId('https://www.youtube.com/'), null)
  assert.equal(youtubeId('lofi hip hop'), null)
  assert.equal(youtubeId('javascript:alert(1)'), null)
  assert.match(watchUrl('dQw4w9WgXcQ'), /^https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ&autoplay=1$/)
  assert.equal(resultsUrl('AC/DC & Queen'), 'https://www.youtube.com/results?search_query=AC%2FDC%20%26%20Queen')
})

test('music: the player the user means', () => {
  assert.equal(playerOf('Spotify'), 'spotify')
  assert.equal(playerOf('youtube'), 'youtube')
  assert.equal(playerOf('YouTube Music'), 'youtube')
  assert.equal(playerOf('Hudba'), 'music')
  assert.equal(playerOf(''), null)
  assert.equal(playerOf('winamp'), null)
})

test('music: a song from the search plays, not a live stream or a ten hour loop', () => {
  const found = [
    { id: 'aaaaaaaaaaa', title: 'live', duration: null, live: true },
    { id: 'bbbbbbbbbbb', title: '10 hours', duration: 36_000, live: false },
    { id: 'ccccccccccc', title: 'the song', duration: 215, live: false },
  ]
  assert.equal(pickVideo(found).id, 'ccccccccccc')
  assert.equal(pickVideo([found[0]]).id, 'aaaaaaaaaaa', 'only a stream: better than nothing')
  assert.equal(pickVideo([]), null)
  assert.equal(pickVideo([{ id: '../../etc', duration: 200 }]), null)
})

test('music: YouTube opens a video that starts by itself, never the front page', async () => {
  const opened = []
  const deps = { openUrl: async (u) => (opened.push(u), { ok: true }), search: async () => [{ id: 'ccccccccccc', title: 'Get Lucky', duration: 248, live: false }] }
  const r = await playMusic({ app: 'youtube', query: 'Daft Punk Get Lucky' }, deps)
  assert.equal(r.ok, true)
  assert.match(r.text, /Get Lucky/)
  assert.deepEqual(opened, ['https://www.youtube.com/watch?v=ccccccccccc&autoplay=1'])

  // Without words there is nothing to search: Jarvis asks instead of opening youtube.com.
  opened.length = 0
  const empty = await playMusic({ app: 'youtube' }, deps)
  assert.equal(empty.ok, false)
  assert.equal(opened.length, 0)

  // The search does not work (no uv, no network): the results page, and Jarvis says a click is needed.
  const fallback = await playMusic({ app: 'youtube', query: 'lofi' }, { ...deps, search: async () => Promise.reject(new Error('bez siete')) })
  assert.equal(fallback.ok, true)
  assert.match(fallback.text, /klikne/)
  assert.deepEqual(opened, ['https://www.youtube.com/results?search_query=lofi'])

  // A YouTube link plays as it is, with or without app.
  opened.length = 0
  await playMusic({ query: 'https://youtu.be/dQw4w9WgXcQ' }, deps)
  assert.deepEqual(opened, ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1'])
})

test('music: Spotify cannot search by name, Jarvis says so instead of playing something else', async () => {
  const opened = []
  const r = await playMusic({ app: 'spotify', query: 'Daft Punk' }, { openUrl: async (u) => (opened.push(u), { ok: true }), search: async () => [] })
  assert.equal(r.ok, false)
  assert.match(r.text, /YouTube/)
  assert.equal(opened.length, 0)
})

test('music: the scripts are static, input only through arguments and the environment', () => {
  const mac = SCRIPTS.MAC_SPOTIFY.join('\n')
  assert.match(mac, /on run argv/)
  assert.match(mac, /player state is playing/, 'waits until Spotify really plays')
  assert.doesNotMatch(mac, /\$\{/)
  const win = SCRIPTS.WIN_MEDIA
  assert.match(win, /TryPlayAsync/, 'Play, not the play/pause toggle')
  assert.match(win, /PlaybackStatus/, 'checks that it plays')
  assert.match(win, /\$env:J_LAUNCH/)
  assert.doesNotMatch(win, /\$\{/)
  // The tool is wired: the server offers it and the voice brain may call it.
  const computer = readFileSync(join(REPO, 'hud', 'server', 'mcp', 'computer.mjs'), 'utf8')
  assert.match(computer, /name: 'play_music'/)
  assert.ok(allowedTools().includes('mcp__computer__play_music'))
})
