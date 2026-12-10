/**
 * One reply, one voice (hud/server/tts.mjs speechQueue, config.mjs): the provider and the voice are
 * chosen at the first sentence and kept to the end. A sentence that fails moves the whole rest of the
 * reply to the next provider, never one sentence alone, and a settings file caught in the middle of
 * a write never swaps the voice for the default one.
 *
 *   node --test test/tts-voice.test.mjs
 */
import { TMP } from './setup.mjs'
import assert from 'node:assert/strict'
import { utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

// The browser's voice: a provider chain without the Edge worker or the network. The sentences themselves come from `make`.
process.env.JARVIS_TTS = 'browser'
const { speechQueue, synthesizeReply, replyVoice } = await import('../hud/server/tts.mjs')
const { getConfig } = await import('../hud/server/config.mjs')

const CHAIN = ['edge', 'say', 'browser']
const EDGE = { id: 'sk-SK-ViktoriaNeural', rate: '+0%', pitch: '+0Hz' }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** Runs one reply through the queue: `make` decides per sentence and provider. Resolves with the emitted clips. */
function reply(texts, make, voice = { chain: CHAIN, edge: EDGE }) {
  return new Promise((resolve) => {
    const out = []
    const q = speechQueue((clip) => {
      out.push(clip)
      if (clip.last) resolve(out)
    }, { voice, make })
    for (const t of texts) q.push(t)
    q.end()
  })
}

const clip = (provider, text) => ({ url: provider === 'browser' ? null : `/tts/${provider}-${text}.mp3`, file: provider === 'browser' ? null : `/tmp/${provider}-${text}.mp3`, provider, ms: 1, durMs: 100, speak: provider === 'browser' })
const spoken = (clips) => clips.filter((c) => c.url || c.speak)

test('tts: a sentence that fails moves the rest of the reply to the next voice, also sentences already made', async () => {
  const texts = ['Prvá veta.', 'Druhá veta.', 'Tretia veta zlyhá.', 'Štvrtá veta.', 'Piata veta.']
  const clips = await reply(texts, async (text, provider) => {
    if (provider === 'edge') {
      if (text.startsWith('Tretia')) {
        await wait(40)
        throw new Error('Edge TTS neodpovedal')
      }
      // The first two are out before the failure, the last two are made by Edge before it, but not yet sent.
      await wait(text.startsWith('Prvá') || text.startsWith('Druhá') ? 2 : 10)
      return clip(provider, text)
    }
    await wait(2)
    return clip(provider, text)
  })
  const said = spoken(clips)
  assert.deepEqual(said.map((c) => c.text), texts, 'every sentence is said, in order')
  assert.deepEqual(said.map((c) => c.provider), ['edge', 'edge', 'say', 'say', 'say'])
  assert.equal(clips.at(-1).last, true)
  assert.equal(clips.filter((c) => c.last).length, 1)
})

test('tts: the voice never goes back and forth, whatever fails when', async () => {
  for (let round = 0; round < 40; round++) {
    const fails = new Set(Array.from({ length: 8 }, (_, i) => i).filter(() => Math.random() < 0.25))
    const texts = Array.from({ length: 8 }, (_, i) => `Veta ${i}.`)
    const clips = await reply(texts, async (text, provider) => {
      await wait(Math.floor(Math.random() * 6))
      const i = Number(text.match(/\d+/)[0])
      if (provider === 'edge' && fails.has(i)) throw new Error('výpadok')
      return clip(provider, text)
    })
    const order = spoken(clips).map((c) => CHAIN.indexOf(c.provider))
    assert.equal(order.length, texts.length, `round ${round}: a sentence went missing`)
    for (let i = 1; i < order.length; i++) assert.ok(order[i] >= order[i - 1], `round ${round}: voice went back (${spoken(clips).map((c) => c.provider).join(' ')})`)
    assert.ok(new Set(order).size <= 2, `round ${round}: more than one switch`)
    if (!fails.size) assert.ok(order.every((x) => x === 0), `round ${round}: switched without a failure`)
  }
})

test('tts: Windows has no Mac voice, the browser reads the rest in order', async () => {
  const clips = await reply(['Jedna.', 'Dva zlyhá.', 'Tri.'], async (text, provider) => {
    if (provider === 'edge' && text.startsWith('Dva')) {
      await wait(20)
      throw new Error('Edge worker skončil')
    }
    return clip(provider, text)
  }, { chain: ['edge', 'browser'], edge: EDGE })
  assert.deepEqual(spoken(clips).map((c) => [c.provider, c.speak]), [['edge', false], ['browser', true], ['browser', true]])
})

test('tts: the voice of a reply is chosen at its first sentence, a settings change waits for the next reply', async () => {
  writeFileSync(process.env.JARVIS_CONFIG, JSON.stringify({ name: 'Test', voice: { id: 'sk-SK-ViktoriaNeural' }, assistant: { gender: 'female' } }))
  const used = []
  let release
  const gate = new Promise((r) => (release = r))
  const done = new Promise((resolve) => {
    const q = speechQueue((c) => c.last && resolve(), {
      make: async (text, provider, edge) => {
        used.push(edge.id)
        await gate
        return clip(provider, text)
      },
    })
    q.push('Prvá veta.')
    // The user (or Jarvis himself) changes the voice while the reply is being said.
    writeFileSync(process.env.JARVIS_CONFIG, JSON.stringify({ name: 'Test', voice: { id: 'sk-SK-LukasNeural' }, assistant: { gender: 'male' } }))
    utimesSync(process.env.JARVIS_CONFIG, new Date(), new Date(Date.now() + 5000))
    q.push('Druhá veta.')
    q.end()
    release()
  })
  await done
  assert.deepEqual(used, ['sk-SK-ViktoriaNeural', 'sk-SK-ViktoriaNeural'])
  assert.equal(replyVoice().edge.id, 'sk-SK-LukasNeural', 'the next reply has the new voice')
})

test('tts: with every voice failing the reply still ends (one closing record, no sound)', async () => {
  const clips = await reply(['A.', 'B.'], async () => {
    throw new Error('nič nejde')
  }, { chain: ['edge', 'say'], edge: EDGE })
  assert.equal(spoken(clips).length, 0)
  assert.equal(clips.filter((c) => c.last).length, 1)
})

test('tts: a cancelled reply emits nothing more', async () => {
  const out = []
  const q = speechQueue((c) => out.push(c), { voice: { chain: CHAIN, edge: EDGE }, make: async (text, provider) => (await wait(10), clip(provider, text)) })
  q.push('Jedna.')
  q.push('Dva.')
  q.cancel()
  q.end()
  await wait(40)
  assert.equal(out.length, 0)
})

test('tts: the speakers get the whole text in one voice too (alarm, reminders)', async () => {
  const clips = await synthesizeReply(['Dobré ráno.', 'Toto zlyhá.', 'Pekný deň.'], {
    voice: { chain: CHAIN, edge: EDGE },
    make: async (text, provider) => {
      if (provider === 'edge' && text.startsWith('Toto')) throw new Error('timeout')
      return clip(provider, text)
    },
  })
  assert.deepEqual(clips.map((c) => c.text), ['Dobré ráno.', 'Toto zlyhá.', 'Pekný deň.'])
  assert.equal(new Set(clips.slice(1).map((c) => c.provider)).size, 1)
})

test('config: a settings file caught in the middle of a write keeps the last good voice and name', () => {
  const file = process.env.JARVIS_CONFIG
  const at = (s) => utimesSync(file, new Date(), new Date(Date.now() + s * 1000))
  writeFileSync(file, JSON.stringify({ name: 'Martin', voice: { id: 'cs-CZ-AntoninNeural' }, assistant: { name: 'Friday', gender: 'male' } }))
  at(20)
  assert.equal(getConfig().voice.id, 'cs-CZ-AntoninNeural')
  // Another process truncated the file and has not written it yet.
  writeFileSync(file, '')
  at(21)
  assert.equal(getConfig().voice.id, 'cs-CZ-AntoninNeural')
  assert.equal(getConfig().assistant.name, 'Friday')
  writeFileSync(file, '{"name": "Martin", "voice": {"id": "cs-CZ-Vla')
  at(22)
  assert.equal(getConfig().voice.id, 'cs-CZ-AntoninNeural')
  // The write is finished: the new settings apply.
  writeFileSync(file, JSON.stringify({ name: 'Martin', voice: { id: 'cs-CZ-VlastaNeural' }, assistant: { name: 'Friday', gender: 'female' } }))
  at(23)
  assert.equal(getConfig().voice.id, 'cs-CZ-VlastaNeural')
  writeFileSync(join(TMP, 'jarvis.json'), JSON.stringify({ name: 'Test' }))
  at(24)
})
