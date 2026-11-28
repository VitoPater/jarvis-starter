// The voice of the browser itself, used when the server cannot make a voice file (no internet, the
// voice helper missing). The computer offers whatever voices it has installed; this picks the one
// that speaks the chosen language AND is the man or the woman the user chose for Jarvis. Before,
// the first voice of the language won, so a Jarvis set to a man could speak as a woman.

// Names systems and browsers give their Slovak and Czech voices (Windows, Edge, macOS, Chrome).
const MALE = /luk[aá][sš]|filip|anton[ií]n|jakub|\bmale\b|\bmu[zž]/i
const FEMALE = /vikt[oó]ria|laura|vlasta|zuzana|iveta|google|\bfemale\b|\b[zž]en/i
const natural = (v) => (/natural|neural|online/i.test(v.name ?? '') ? 0 : 1)

/**
 * { voice, match }: `match` is true when the voice is of the chosen gender, false when the computer
 * only has the other one, null when its name does not say. `voice` is null when the computer has
 * no voice for the language at all (the browser then reads with its default).
 */
export function pickBrowserVoice(voices, lang = 'sk-SK', gender = 'male') {
  const code = String(lang).slice(0, 2).toLowerCase()
  const mine = (voices ?? []).filter((v) => String(v.lang ?? '').toLowerCase().startsWith(code))
  if (!mine.length) return { voice: null, match: null }
  const want = gender === 'female' ? FEMALE : MALE
  const other = gender === 'female' ? MALE : FEMALE
  const byQuality = (list) => [...list].sort((a, b) => natural(a) - natural(b))
  const same = byQuality(mine.filter((v) => want.test(v.name ?? '') && !other.test(v.name ?? '')))
  if (same.length) return { voice: same[0], match: true }
  const unknown = byQuality(mine.filter((v) => !other.test(v.name ?? '')))
  if (unknown.length) return { voice: unknown[0], match: null }
  return { voice: byQuality(mine)[0], match: false }
}

/**
 * Sets the language, the voice and the pitch of one utterance. A voice of the other gender (the
 * only one the computer has) is lowered or raised a little, so it at least leans the right way.
 */
export function dressUtterance(u, synth, lang, gender) {
  u.lang = lang
  const { voice, match } = pickBrowserVoice(synth?.getVoices?.() ?? [], lang, gender)
  if (voice) u.voice = voice
  if (match === false) u.pitch = gender === 'female' ? 1.25 : 0.8
  return u
}
