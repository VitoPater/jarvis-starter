/**
 * Jarvis's voice: a chain of providers, a cache keyed by hash and a per-turn sentence queue.
 *
 *   edge        Microsoft Edge neural voices, persistent Python worker started through uv. Free,
 *               works on macOS and Windows. The voice comes from the settings (server/voices.mjs)
 *               and is read again for every reply, so a change applies without a restart.
 *   elevenlabs  only with JARVIS_TTS=elevenlabs and ELEVENLABS_API_KEY in .env
 *   say         macOS `say`, offline fallback
 *   browser     no audio file: the page speaks the sentence with the browser's own voice
 *               (last resort when uv is missing or the network is down)
 *
 * Files: data/tts/<sha1>.mp3 (say: .m4a). The hash covers provider, voice, rate, pitch and text, so
 * every voice has its own clips and content never changes for a hash (the browser may cache it).
 *
 * One reply, one voice: the provider and the voice are chosen once, at the first sentence of a reply
 * (replyVoice), and every sentence of it is made with them. A sentence the voice cannot make even on
 * a second try moves the whole rest of the reply to the next provider, never one sentence alone.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { effectiveLang, getConfig } from './config.mjs'
import { errMsg, findBin, IS_MAC, log, ROOT, spawnBin, TTS_DIR, workerEnv } from './util.mjs'
import { resolveVoice } from './voices.mjs'

const UV = findBin('uv', { override: process.env.UV_BIN })
/** The Edge voice of this moment: { id, rate, pitch } from the config, .env or the default. */
const edgeVoice = () => resolveVoice(getConfig())
/** The Mac's own voice, the offline fallback: Laura speaks Slovak, Zuzana Czech. Read for every sentence, the language can change. */
const sayVoice = () => process.env.JARVIS_SAY_VOICE || (effectiveLang() === 'cs' ? 'Zuzana' : 'Laura')
const WANT = (process.env.JARVIS_TTS || 'edge').toLowerCase()
const CACHE_MAX_FILES = 1500

// ── text na reč ──────────────────────────────────────────────────────────

const plural = (n, one, few, many) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many)

/** Words the voice says instead of abbreviations, in the language Jarvis speaks. */
const SPOKEN = {
  sk: { hour: ['hodina', 'hodiny', 'hodín'], minute: ['minúta', 'minúty', 'minút'], link: 'odkaz', abbr: [[/\bnapr\./g, 'napríklad'], [/\batď\./g, 'a tak ďalej'], [/\btzn\./g, 'to znamená']] },
  cs: { hour: ['hodina', 'hodiny', 'hodin'], minute: ['minuta', 'minuty', 'minut'], link: 'odkaz', abbr: [[/\bnapř\./g, 'například'], [/\batd\./g, 'a tak dále'], [/\btzn\./g, 'to znamená'], [/\btj\./g, 'to je']] },
}

/**
 * Text odpovede → text na vyslovenie. Markdown, emoji a URL by Edge čítal doslova
 * („hviezdička hviezdička"), skratky jednotiek v jazyku, ktorým Jarvis hovorí, so správnym tvarom.
 */
export function speakable(text, lang = effectiveLang()) {
  const w = SPOKEN[lang === 'cs' ? 'cs' : 'sk']
  let out = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\((?:https?:)?[^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, w.link)
    .replace(/(\*\*|__|\*|_)(?=\S)([^*_]+?)\1/g, '$2')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/gm, ' ')
    .replace(/^\s*>+\s?/gm, '')
    .replace(/^\s*\|\s*|\s*\|\s*$/gm, '')
    .replace(/\s*\|\s*/g, ', ')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+[–—]\s+/g, ', ')
    .replace(/\b(\d+)\s*h\b/g, (_, n) => `${n} ${plural(Number(n), ...w.hour)}`)
    .replace(/\b(\d+)\s*min\b\.?/g, (_, n) => `${n} ${plural(Number(n), ...w.minute)}`)
  for (const [re, word] of w.abbr) out = out.replace(re, word)
  return (
    out
      // Whatever markup is left (an unclosed **, a stray #, ~~, a backtick) would be read out as "hviezdička".
      .replace(/[*~#`]+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, ' ')
      .replace(/\s+([,.!?])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

const ABBREV = new Set(['napr', 'např', 'tzn', 'atď', 'atd', 'resp', 'cca', 'č', 'str', 'sv', 'p', 'prof', 'doc', 'ing', 'mgr', 'bc', 'tj', 'príp', 'příp', 'odd', 'ul', 'tr', 'vs', 'min'])

/**
 * Seká streamovaný text na vety pre TTS. Prvá veta ide von hneď, aby prvý zvuk
 * zaznel čo najskôr, kratučké vety v strede sa lepia k ďalšej (menej požiadaviek).
 */
export class SentenceSplitter {
  constructor(onSentence) {
    this.onSentence = onSentence
    this.buf = ''
    this.held = ''
    this.count = 0
  }

  push(delta) {
    this.buf += delta
    this.drain(false)
    clearTimeout(this.timer)
    // Veta skončila bodkou a nič ďalšie nechodí (Claude volá nástroj): po chvíli ju pošli.
    if (/[.!?…]["“”')»]*$/.test(this.buf.trimEnd())) this.timer = setTimeout(() => this.softFlush(), 140)
  }

  /** Pošle hotové vety hneď (začiatok nástroja, koniec bloku). Nedokončenú vetu nechá. */
  softFlush() {
    clearTimeout(this.timer)
    const trimmed = this.buf.trimEnd()
    if (!/[.!?…:]["“”')»]*$/.test(trimmed)) return
    this.buf += ' '
    this.drain(false)
    const rest = this.buf.trim()
    if (rest && /[.!?…:]["“”')»]*$/.test(rest)) {
      this.buf = ''
      this.emit(rest)
    }
  }

  flush() {
    clearTimeout(this.timer)
    this.drain(true)
    const rest = `${this.held} ${this.buf}`.trim()
    this.buf = ''
    this.held = ''
    if (rest) this.emit(rest, true)
  }

  emit(sentence, final = false) {
    const text = speakable(sentence)
    if (!/[\p{L}\p{N}]/u.test(text)) return
    if (!final && this.count > 0 && text.length < 22 && !this.held) {
      this.held = text
      return
    }
    const joined = this.held ? `${this.held} ${text}` : text
    this.held = ''
    // Dlhá veta = dlhá syntéza (Edge ~3x rýchlejšie než reálny čas): rozdeliť pri čiarke v strede,
    // prvý kúsok zaznie skôr a pauza pri čiarke je prirodzená.
    if (joined.length > 110) {
      const lo = Math.floor(joined.length * 0.3)
      const hi = Math.floor(joined.length * 0.7)
      let cut = -1
      for (let i = lo; i <= hi; i++) if (joined[i] === ',' && joined[i + 1] === ' ' && (cut < 0 || Math.abs(i - joined.length / 2) < Math.abs(cut - joined.length / 2))) cut = i
      if (cut > 0) {
        this.count += 2
        this.onSentence(joined.slice(0, cut + 1))
        this.onSentence(joined.slice(cut + 2))
        return
      }
    }
    this.count++
    this.onSentence(joined)
  }

  boundary(final) {
    const s = this.buf
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (ch === '\n') {
        if (s.slice(0, i).trim()) return i + 1
        continue
      }
      if (!'.!?…'.includes(ch)) continue
      let j = i + 1
      while (j < s.length && '.!?…"“”\')»'.includes(s[j])) j++
      if (j >= s.length) return final ? j : -1
      if (!/\s/.test(s[j])) continue
      if (ch === '.') {
        const before = s.slice(0, i)
        const word = /([\p{L}\p{N}]+)$/u.exec(before)?.[1] ?? ''
        const after = s.slice(j).trimStart()
        const nextLower = /^[\p{Ll}\d]/u.test(after)
        if (/^\d+$/.test(word) && /^\d/.test(after)) continue // 9. 11. 2026
        if (/^\d+$/.test(word) && nextLower) continue // 1. semester
        if (ABBREV.has(word.toLowerCase()) && nextLower) continue
        if (/^\p{Lu}$/u.test(word)) continue // iniciála
      }
      return j
    }
    if (s.length > 240) {
      const cut = Math.max(s.lastIndexOf(', ', 200), s.lastIndexOf('; ', 200))
      if (cut > 60) return cut + 2
      const space = s.lastIndexOf(' ', 220)
      if (space > 60) return space + 1
    }
    return -1
  }

  drain(final) {
    for (;;) {
      const at = this.boundary(final)
      if (at <= 0) return
      const sentence = this.buf.slice(0, at).trim()
      this.buf = this.buf.slice(at)
      if (sentence) this.emit(sentence)
    }
  }
}

// ── poskytovatelia ───────────────────────────────────────────────────────

/** Odhad dĺžky klipu: Edge MP3 je CBR 48 kbps mono. */
const mp3DurMs = (bytes) => Math.round((bytes * 8) / 48)

class EdgeWorker {
  constructor() {
    this.proc = null
    this.ready = null
    this.waiting = new Map()
    this.seq = 0
    this.failures = 0
    this.disabledUntil = 0
  }

  start() {
    if (this.ready) return this.ready
    if (!UV) return (this.ready = Promise.reject(new Error('uv sa nenašiel (Edge TTS)')))
    this.ready = new Promise((resolve, reject) => {
      const proc = spawnBin(UV, ['run', '--quiet', join(ROOT, 'server/tts/edge_worker.py')], {
        cwd: ROOT,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: workerEnv({ PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' }),
      })
      this.proc = proc
      // The very first start downloads Python packages, later starts take about a second.
      const timer = setTimeout(() => reject(new Error('Edge worker nenaštartoval do 4 minút')), 240_000)
      createInterface({ input: proc.stdout }).on('line', (line) => {
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          return
        }
        if (msg.ready) {
          clearTimeout(timer)
          resolve()
          return
        }
        const job = this.waiting.get(msg.id)
        if (!job) return
        this.waiting.delete(msg.id)
        if (msg.ok) job.resolve(msg)
        else job.reject(new Error(msg.error || 'Edge TTS zlyhal'))
      })
      createInterface({ input: proc.stderr }).on('line', (line) => {
        if (!/DeprecationWarning|ws_connect\(/.test(line)) log('tts', `edge: ${line.slice(0, 200)}`)
      })
      proc.on('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`Edge worker skončil (${code})`))
        for (const job of this.waiting.values()) job.reject(Object.assign(new Error('Edge worker skončil'), { retry: true }))
        this.waiting.clear()
        this.proc = null
        this.ready = null
      })
      proc.on('error', (err) => reject(err))
      // The worker can die between two sentences: writing to its closed stdin (EPIPE) must not take the server down,
      // the exit handler above already fails the waiting sentences and the next one starts a fresh worker.
      proc.stdin.on('error', (err) => log('tts', `edge stdin: ${err.message}`))
    })
    this.ready.catch(() => {})
    return this.ready
  }

  warm() {
    this.start()
      .then(() => this.proc?.stdin.write('{"warm":true}\n'))
      .catch(() => {})
  }

  /**
   * Jedna veta do súboru `out`. Chyba s `retry: true` (nestihol to, worker spadol) stojí za druhý
   * pokus; chybu, ktorú vrátil worker sám, už skúšal znova na novom spojení.
   */
  async synth(text, out, voice, timeoutMs = 20_000) {
    await this.start()
    const id = `e${++this.seq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(Object.assign(new Error(`Edge TTS neodpovedal do ${Math.round(timeoutMs / 1000)} s`), { retry: true }))
      }, timeoutMs)
      this.waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      })
      this.proc.stdin.write(JSON.stringify({ id, text, voice: voice.id, rate: voice.rate, pitch: voice.pitch, out }) + '\n')
    })
  }

  stop() {
    this.proc?.kill('SIGTERM')
  }
}

const edge = new EdgeWorker()

/** ElevenLabs key and voice from .env, used only with JARVIS_TTS=elevenlabs. */
function elevenConfig() {
  return {
    key: process.env.ELEVENLABS_API_KEY || '',
    voice: process.env.ELEVENLABS_VOICE_ID || 'onwK4e9ZLuTAKqWW03F9',
    model: process.env.ELEVENLABS_MODEL_ID || 'eleven_flash_v2_5',
  }
}

async function synthEleven(text, out) {
  const cfg = elevenConfig()
  if (!cfg.key) throw new Error('ElevenLabs kľúč chýba')
  const t0 = Date.now()
  const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${cfg.voice}`)
  url.searchParams.set('output_format', 'mp3_44100_128')
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'xi-api-key': cfg.key, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({
      text,
      model_id: cfg.model,
      language_code: effectiveLang(),
      voice_settings: { stability: 0.55, similarity_boost: 0.8, style: 0.1, use_speaker_boost: true, speed: 1.1 },
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  await writeFile(`${out}.part`, buf)
  await rename(`${out}.part`, out)
  return { ms: Date.now() - t0, bytes: buf.length, durMs: Math.round((buf.length * 8) / 128) }
}

function synthSay(text, out, voice = sayVoice()) {
  if (!IS_MAC) return Promise.reject(new Error('say je len na macOS'))
  const t0 = Date.now()
  return new Promise((resolve, reject) => {
    const tmp = `${out}.part.m4a`
    const child = spawn('/usr/bin/say', ['-v', voice, '-r', '200', '-o', tmp, '--file-format=m4af', '--data-format=aac', '--', text], { stdio: 'ignore' })
    child.on('error', reject)
    child.on('exit', async (code) => {
      if (code !== 0) return reject(new Error(`say skončil ${code}`))
      try {
        await rename(tmp, out)
        resolve({ ms: Date.now() - t0, durMs: Math.round(text.length * 62) })
      } catch (err) {
        reject(err)
      }
    })
  })
}

// ── verejné API ──────────────────────────────────────────────────────────

const FALLBACK = IS_MAC ? 'say' : 'browser'
const edgeUsable = () => Boolean(UV) && WANT !== 'say' && WANT !== 'browser' && edge.disabledUntil < Date.now()

export const ttsInfo = () => {
  const provider = WANT === 'off' ? 'off' : WANT === 'elevenlabs' ? 'elevenlabs' : edgeUsable() ? 'edge' : WANT === 'browser' ? 'browser' : FALLBACK
  return { provider, voice: provider === 'edge' ? edgeVoice().id : provider === 'say' ? sayVoice() : provider }
}

/** Can the Edge voices be used right now (uv installed, not turned off, the service answering)? */
export const edgeAvailable = () => WANT !== 'off' && edgeUsable()

const keyOf = (provider, voice, edge, text) => createHash('sha1').update(`${provider}|${voice}|${edge.rate}|${edge.pitch}|${text}`).digest('hex')

/** Poradie poskytovateľov pre jednu odpoveď. ElevenLabs len na výslovné želanie. */
function chain() {
  if (WANT === 'off') return []
  const list = []
  if (WANT === 'elevenlabs') list.push('elevenlabs')
  if (edgeUsable()) list.push('edge')
  if (IS_MAC && WANT !== 'browser') list.push('say')
  list.push('browser')
  return list
}

/**
 * Hlas jednej odpovede: { chain, edge, say }. Vyberá sa raz, pri jej prvej vete, a platí pre všetky jej vety.
 * Keby sa čítal pri každej vete, zmena nastavení alebo výpadok Edge by zmenil hlas uprostred odpovede.
 */
export const replyVoice = () => ({ chain: chain(), edge: edgeVoice(), say: sayVoice() })

/** Čakanie na Edge pri prvom a druhom pokuse. Druhý ide len po timeoute alebo páde workera. */
const EDGE_TRIES_MS = [20_000, 15_000]

async function synthEdge(text, file, voice) {
  let lastErr = null
  for (const wait of EDGE_TRIES_MS) {
    try {
      const r = await edge.synth(text, file, voice, wait)
      edge.failures = 0
      return r
    } catch (err) {
      lastErr = err
      if (!err?.retry) break
      log('tts', `edge: ${errMsg(err)}, skúšam znova`)
    }
  }
  if (++edge.failures >= 3) {
    // Edge dlhšie nejde (sieť): na 2 minúty rovno ďalší poskytovateľ, nech každá odpoveď nečaká na timeout.
    edge.disabledUntil = Date.now() + 120_000
    edge.failures = 0
  }
  throw lastErr
}

/**
 * Jedna veta jedným poskytovateľom (z cache, ak je). Vráti { url, file, provider, ms, durMs, cached }.
 * Keď to ten poskytovateľ nevie, hodí chybu: ďalšieho poskytovateľa vyberá volajúci.
 */
async function clipWith(text, provider, edgeNow, sayNow = sayVoice()) {
  // No file: the page reads the sentence itself with speechSynthesis.
  if (provider === 'browser') return { url: null, file: null, provider, ms: 0, durMs: Math.round(text.length * 70), cached: false, speak: true }
  await mkdir(TTS_DIR, { recursive: true })
  const voice = provider === 'edge' ? edgeNow.id : provider === 'say' ? sayNow : elevenConfig().voice
  const ext = provider === 'say' ? 'm4a' : 'mp3'
  const hash = keyOf(provider, voice, edgeNow, text)
  const file = join(TTS_DIR, `${hash}.${ext}`)
  const url = `/tts/${hash}.${ext}`
  try {
    const info = await stat(file)
    return { url, file, provider, ms: 0, durMs: ext === 'mp3' && provider === 'edge' ? mp3DurMs(info.size) : Math.round(text.length * 62), cached: true }
  } catch {
    // nie je v cache
  }
  try {
    const t0 = Date.now()
    if (provider === 'edge') {
      const r = await synthEdge(text, file, edgeNow)
      return { url, file, provider, ms: Date.now() - t0, firstMs: r.first_ms, durMs: mp3DurMs(r.bytes), cached: false }
    }
    if (provider === 'elevenlabs') return { url, file, provider, cached: false, ...(await synthEleven(text, file)) }
    return { url, file, provider, cached: false, ...(await synthSay(text, file, sayNow)) }
  } catch (err) {
    log('tts', `${provider} zlyhal: ${errMsg(err)}`)
    throw err
  }
}

/**
 * Syntetizuje jednu samostatnú vetu (z cache, ak je). Vráti { url, file, provider, ms, durMs, cached }.
 * `voice` ({ id, rate?, pitch? }) asks for one Edge voice instead of the current one (a preview in
 * the settings): then only Edge is tried, another provider would answer with a different voice.
 * Viac viet jednej odpovede ide cez speechQueue alebo synthesizeReply, nech majú jeden hlas.
 */
export async function synthesize(text, { voice: asked = null } = {}) {
  const current = edgeVoice()
  const edgeNow = asked ? { id: asked.id, rate: asked.rate ?? current.rate, pitch: asked.pitch ?? current.pitch } : current
  let lastErr = null
  for (const provider of asked ? ['edge'] : chain()) {
    try {
      return await clipWith(text, provider, edgeNow)
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr ?? new Error('žiadny TTS poskytovateľ')
}

/** Vety, ktoré Jarvis hovorí najčastejšie (úvod pred nástrojom). Sú v cache, zaznejú bez čakania. */
export const COMMON_PHRASES = ['Pozriem kalendár.', 'Pozriem úlohy.', 'Pozriem ciele.', 'Pozriem počasie.', 'Pozriem pamäť.', 'Pozriem to.', 'Hneď to bude.', 'Zapíšem si to.', 'Rozumiem.', 'Hotovo.']
const COMMON_PHRASES_CS = ['Podívám se do kalendáře.', 'Podívám se na úkoly.', 'Podívám se na cíle.', 'Podívám se na počasí.', 'Podívám se do paměti.', 'Podívám se na to.', 'Hned to bude.', 'Zapíšu si to.', 'Rozumím.', 'Hotovo.']
/** The same sentences in the language Jarvis speaks right now. */
export const commonPhrases = (lang = effectiveLang()) => (lang === 'cs' ? COMMON_PHRASES_CS : COMMON_PHRASES)

/** Pri štarte servera nahrá bežné vety do cache (Edge je zadarmo, ElevenLabs sa tu nevolá nikdy). */
export async function warmCommonPhrases() {
  if (chain()[0] !== 'edge') return
  let made = 0
  const voice = edgeVoice()
  for (const text of commonPhrases()) {
    const hash = keyOf('edge', voice.id, voice, text)
    try {
      await stat(join(TTS_DIR, `${hash}.mp3`))
      continue
    } catch {
      // treba vyrobiť
    }
    try {
      await synthesize(text)
      made++
    } catch {
      return
    }
  }
  if (made) log('tts', `${made} bežných viet nahratých do cache`)
}

/** Otvorí Edge spojenia vopred, volá sa na začiatku turnu, kým Claude ešte myslí. */
export function warmTts() {
  if (chain()[0] === 'edge') edge.warm()
}

export function stopTts() {
  edge.stop()
}

/**
 * Fronta viet jednej odpovede. Syntéza beží súbežne, udalosti `tts` odchádzajú presne v poradí seq.
 * `emit(clip)` dostane { seq, url, file, text, last, ms, durMs, provider, speak }.
 *
 * Hlas (poskytovateľ aj konkrétny hlas) sa vyberie pri prvej vete a drží sa do konca odpovede. Keď
 * veta zlyhá aj na druhý pokus, prejde na ďalšieho poskytovateľa celý zvyšok odpovede: aj vety, ktoré
 * už boli hotové starým hlasom, no ešte neodišli, sa vyrobia znova. Hlas sa tak v jednej odpovedi
 * zmení najviac raz, na hranici vety, a nikdy nestriedajú dva hlasy.
 *
 * opts.voice  hlas odpovede ({ chain, edge, say } ako z replyVoice), inak sa vyberie pri prvej vete
 * opts.make   (text, provider, edge, say) → klip, namiesto skutočnej syntézy (testy)
 */
export function speechQueue(emit, { voice = null, make = clipWith } = {}) {
  let plan = voice
  let tier = 0
  let nextSeq = 0
  let emitted = 0
  let ended = false
  let cancelled = false
  let closed = false
  const jobs = []
  const results = new Map()
  const out = (clip) => {
    if (clip.last) closed = true
    emit(clip)
  }

  const pump = () => {
    if (cancelled || closed) return
    while (results.has(emitted)) {
      const r = results.get(emitted)
      results.delete(emitted)
      const isLast = ended && emitted === nextSeq - 1
      if (r) out({ seq: emitted, url: r.url, file: r.file, text: r.text, last: isLast, ms: r.ms, durMs: r.durMs, provider: r.provider, speak: r.speak === true })
      else if (isLast) out({ seq: emitted, url: null, text: '', last: true, durMs: 0 })
      emitted++
    }
    // Posledná veta odišla skôr, než sme vedeli, že je posledná (alebo turn bol bez reči):
    // ukončovací záznam bez zvuku.
    if (ended && emitted === nextSeq && !closed) out({ seq: nextSeq, url: null, text: '', last: true, durMs: 0 })
  }

  /** Vyrobí vetu `seq` poskytovateľom, ktorým práve hovorí celá odpoveď. */
  const run = (seq) => {
    const job = jobs[seq]
    const at = tier
    job.tier = at
    const provider = plan.chain[at]
    if (!provider) {
      results.set(seq, null)
      return pump()
    }
    Promise.resolve()
      .then(() => make(job.text, provider, plan.edge, plan.say))
      .then(
        (r) => {
          if (cancelled || job.tier !== at) return
          results.set(seq, { ...r, text: job.text })
        },
        (err) => {
          if (cancelled || job.tier !== at) return
          log('tts', `veta ${seq} (${provider}): ${errMsg(err)}`)
          if (at < tier) return run(seq)
          if (at + 1 >= plan.chain.length) return results.set(seq, null)
          tier = at + 1
          log('tts', `${provider} nejde, zvyšok odpovede hovorí ${plan.chain[tier]}`)
          // Všetko, čo ešte neodišlo, ide novým hlasom, aj vety, ktoré už starý hlas stihol vyrobiť.
          for (let s = emitted; s < nextSeq; s++) {
            if (jobs[s].tier >= tier) continue
            results.delete(s)
            run(s)
          }
        },
      )
      .finally(pump)
  }

  return {
    push(text) {
      if (cancelled || ended) return
      plan ??= replyVoice()
      const seq = nextSeq++
      jobs[seq] = { text, tier: 0 }
      run(seq)
    },
    end() {
      if (ended) return
      ended = true
      pump()
    },
    cancel() {
      cancelled = true
    },
    get count() {
      return nextSeq
    },
    /** Poskytovateľ, ktorým odpoveď práve hovorí (null pred prvou vetou alebo keď je hlas vypnutý). */
    get provider() {
      return plan?.chain[tier] ?? null
    },
  }
}

/**
 * Celý text (vety) jedným hlasom, pre reproduktory počítača (speak.mjs): klipy v poradí viet, len tie,
 * ktoré majú zvuk. Rovnaké pravidlá ako speechQueue, takže ani budík nestrieda hlasy.
 */
export function synthesizeReply(texts, opts = {}) {
  return new Promise((resolve) => {
    const clips = []
    const q = speechQueue((clip) => {
      if (clip.url || clip.speak) clips.push(clip)
      if (clip.last) resolve(clips)
    }, opts)
    for (const text of texts) q.push(text)
    q.end()
  })
}

/** Upratovanie cache pri štarte: najstaršie súbory nad limit preč. */
export async function pruneTtsCache() {
  try {
    const names = (await readdir(TTS_DIR)).filter((n) => /\.(mp3|m4a)$/.test(n))
    if (names.length <= CACHE_MAX_FILES) return
    const withTime = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(TTS_DIR, n))).atimeMs })))
    withTime.sort((a, b) => a.t - b.t)
    for (const { n } of withTime.slice(0, names.length - CACHE_MAX_FILES)) await unlink(join(TTS_DIR, n)).catch(() => {})
  } catch {
    // priečinok ešte neexistuje
  }
}

export async function ttsFileExists(name) {
  if (!/^[a-f0-9]{40}\.(mp3|m4a)$/.test(name)) return null
  const file = join(TTS_DIR, name)
  try {
    await access(file)
    return file
  } catch {
    return null
  }
}
