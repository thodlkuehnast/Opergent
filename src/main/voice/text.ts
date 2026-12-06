// The text of a recording from what Whisper heard: without the parts it took for
// silence or noise, and without the lines it makes up there.

export interface HeardSegment {
  text: string
  /** How sure Whisper is that the part holds no speech, 0 to 1. */
  noSpeechProb?: number
}

/** Parts Whisper is this sure hold no speech are left out. */
export const NO_SPEECH = 0.6

/**
 * Lines Whisper invents in silence and noise, from the subtitles it learned
 * from (“Untertitel im Auftrag des ZDF …”), and sounds in brackets.
 */
const MADE_UP = [/untertitel/i, /amara\.org/i, /subtitles? by/i, /^\[[^\]]*\]$/, /^\([^)]*\)$/, /^\*[^*]*\*$/]

export function heardText(segments: HeardSegment[]): string {
  return segments
    .filter((segment) => (segment.noSpeechProb ?? 0) < NO_SPEECH)
    .map((segment) => segment.text.trim())
    .filter((text) => text.length > 0 && !MADE_UP.some((pattern) => pattern.test(text)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}
