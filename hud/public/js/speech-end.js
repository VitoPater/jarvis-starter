// The end of a sentence, for tap to talk: a short click on the orb starts listening without a held
// key, so Jarvis has to notice himself that the user has finished. Before, the recording ran until
// the second click and Jarvis listened for as long as nobody clicked.
//
// Loudness that stands out of the room's own noise is speech; a pause after it ends the turn. The
// noise is a slow minimum of what the microphone hears, so a fan or a street does not count as
// speech and a quiet voice still does. No audio is kept here, only numbers.

export const SPEECH_RMS = 0.012 // about -38 dBFS: under it nothing counts as speech, whatever the room
export const TAP_PAUSE_S = 1.3 // a pause this long after speech is the end of the sentence
export const TAP_PAUSE_BROWSER_S = 1.8 // the browser's recogniser reports words a little late
export const TAP_NOTHING_S = 8 // nobody said anything
export const TAP_MAX_S = 90

/** Follows the loudness of one recording. Times are seconds on any steady clock. */
export function createHearing() {
  let h = null
  return {
    reset(t) {
      h = { noise: null, spokeS: 0, loudAt: 0, soundAt: 0, at: t }
    },
    /** One loudness reading (RMS, 0 to 1) at time `t`. */
    feed(rms, t) {
      if (!h || !Number.isFinite(rms)) return
      const dt = Math.min(0.2, Math.max(0, t - h.at))
      h.at = t
      // Falls at once, rises slowly: words do not lift it, a room that got louder does within a few seconds.
      h.noise = h.noise === null || rms < h.noise ? rms : h.noise + (rms - h.noise) * 0.004
      if (rms > Math.max(SPEECH_RMS, h.noise * 3)) {
        h.spokeS += dt
        h.loudAt = t
      }
      // Anything clearly audible, speech or not: a recording that is loud right now is never given up on.
      if (rms > SPEECH_RMS * 2) h.soundAt = t
    },
    /**
     * { spoke, quietS, calmS }: speech stood out of the room for a moment; seconds since it was last
     * loud; seconds since the microphone last heard anything clearly audible at all.
     */
    state(t) {
      if (!h) return { spoke: false, quietS: 0, calmS: 0 }
      return { spoke: h.spokeS >= 0.15, quietS: h.loudAt ? t - h.loudAt : 0, calmS: h.soundAt ? t - h.soundAt : Infinity }
    },
  }
}

/**
 * Whether a tapped recording is over at time `t`.
 *   since     when the recording started, tappedAt when the tap turned it into "listen until I finish"
 *   browser   the browser's own recogniser listens (it gives words, no loudness): heardAt is when
 *             the words last changed
 *   heard     { measured, spoke, quietS, calmS } of the local recording (createHearing); without a
 *             loudness reading there is nothing to decide by and only the limit ends it (the second
 *             click still does, as before)
 *
 * "Nobody said anything" needs a calm microphone as well: in a room so loud that speech never stood
 * out of it, a recording that is still loud is left to the second click, not cut in mid-sentence.
 */
export function tapOver({ t, since, tappedAt, browser = false, heardAt = 0, heard = null }) {
  if (t - since > TAP_MAX_S) return true
  if (browser) return heardAt ? t - heardAt > TAP_PAUSE_BROWSER_S : t - tappedAt > TAP_NOTHING_S
  if (!heard?.measured) return false
  return heard.spoke ? heard.quietS > TAP_PAUSE_S : t - tappedAt > TAP_NOTHING_S && heard.calmS > 1
}
