import { language } from '@/lib/languages';

/**
 * Stops the feedback loop where the stage microphone hears a listener's phone (or a hall speaker)
 * playing the translation, and the server translates that again, over and over. It also skips
 * other people talking near the microphone in another language. Each rejected segment saves the
 * translation and voice requests for every language.
 */

/** Unicode script(s) used by each writing system in languages.ts */
const SCRIPT_PATTERNS: Record<string, RegExp> = {
  Latin: /\p{Script=Latin}/u,
  Devanagari: /\p{Script=Devanagari}/u,
  Bengali: /\p{Script=Bengali}/u,
  Tamil: /\p{Script=Tamil}/u,
  Telugu: /\p{Script=Telugu}/u,
  Gujarati: /\p{Script=Gujarati}/u,
  Kannada: /\p{Script=Kannada}/u,
  Malayalam: /\p{Script=Malayalam}/u,
  Gurmukhi: /\p{Script=Gurmukhi}/u,
  Odia: /\p{Script=Oriya}/u,
  Arabic: /\p{Script=Arabic}/u,
  'Meitei Mayek': /\p{Script=Meetei_Mayek}/u,
  'Ol Chiki': /\p{Script=Ol_Chiki}/u,
  Japanese: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
};

function scriptPattern(code: string): RegExp | undefined {
  const script = language(code)?.script ?? '';
  if (script.startsWith('Perso-Arabic') || script === 'Arabic') return SCRIPT_PATTERNS.Arabic;
  if (script.startsWith('Assamese')) return SCRIPT_PATTERNS.Bengali;
  if (script.startsWith('Japanese')) return SCRIPT_PATTERNS.Japanese;
  return SCRIPT_PATTERNS[script];
}

/**
 * True when most letters are in a script the speaker's language doesn't use, e.g. Hindi or
 * Arabic text while the speaker talks English. Latin is always accepted: speakers of every
 * language use English words and names.
 */
export function wrongScript(text: string, sourceLanguage: string): boolean {
  const own = scriptPattern(sourceLanguage);
  if (!own) return false;
  let letters = 0;
  let ok = 0;
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue;
    letters++;
    if (own.test(ch) || SCRIPT_PATTERNS.Latin!.test(ch)) ok++;
  }
  return letters >= 4 && ok / letters < 0.5;
}

/**
 * True when speech recognition returned (most of) the hint it was given instead of speech: it
 * does that for silence or noise, and it must not be translated as if the speaker said it.
 */
export function isHintEcho(text: string, hint: string): boolean {
  const t = normalise(text);
  const h = normalise(hint);
  if (!t || !h) return false;
  return similarity(t, h) >= 0.5 || (t.length >= MIN_PIECE_LENGTH && h.includes(t));
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Dice coefficient over character pairs: 1 = identical, works for every script. */
export function similarity(a: string, b: string): number {
  const pairs = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const p = s.slice(i, i + 2);
      m.set(p, (m.get(p) ?? 0) + 1);
    }
    return m;
  };
  const x = pairs(a);
  const y = pairs(b);
  let shared = 0;
  for (const [p, n] of x) shared += Math.min(n, y.get(p) ?? 0);
  const total = Math.max(1, a.length - 1 + (b.length - 1));
  return (2 * shared) / total;
}

/** How long something played to listeners can come back through the microphone */
const ECHO_WINDOW_MS = 60_000;
/**
 * The speaker's own short lines ("Thank you!", "Never give up!") are often repeated on purpose,
 * so only longer ones are compared with what they said before.
 */
const MIN_SOURCE_LENGTH = 20;
/**
 * The speaker doesn't say the translation of their own words, so translations are compared even
 * when short ("Today's speech"), and a piece of one counts too.
 */
const MIN_TRANSLATION_LENGTH = 6;
const MIN_PIECE_LENGTH = 8;
const THRESHOLD = 0.75;
/** Short texts need a closer match: a couple of shared letters means little. */
const SHORT_THRESHOLD = 0.85;

type Kind = 'source' | 'translation';

/** Remembers what was recently played to listeners, in every language. */
export class EchoGuard {
  private recent: { text: string; kind: Kind; at: number }[] = [];

  /** Call for the source text ('source') and every translation that goes out ('translation'). */
  played(text: string, kind: Kind = 'source', now = Date.now()): void {
    const t = normalise(text);
    if (t.length < (kind === 'source' ? MIN_SOURCE_LENGTH : MIN_TRANSLATION_LENGTH)) return;
    this.recent.push({ text: t, kind, at: now });
    this.prune(now);
  }

  /** Why a transcript should be ignored, or null to translate it. */
  check(text: string, sourceLanguage: string, now = Date.now()): string | null {
    if (wrongScript(text, sourceLanguage)) return 'not in the speaker’s language';
    if (this.isRepeat(text, now)) return 'repeat of audio just played to listeners';
    return null;
  }

  /** True when the text matches (or is a piece of) something played to listeners in the last minute. */
  isRepeat(text: string, now = Date.now()): boolean {
    const t = normalise(text);
    if (t.length < MIN_TRANSLATION_LENGTH) return false;
    this.prune(now);
    return this.recent.some((r) => {
      if (r.kind === 'source' && t.length < MIN_SOURCE_LENGTH) return false;
      const short = Math.min(t.length, r.text.length) < MIN_SOURCE_LENGTH;
      if (similarity(r.text, t) >= (short ? SHORT_THRESHOLD : THRESHOLD)) return true;
      // The microphone caught only part of a translation ("today's speech" of a longer line).
      return r.kind === 'translation' && t.length >= MIN_PIECE_LENGTH && t.includes(' ') && r.text.includes(t);
    });
  }

  private prune(now: number): void {
    while (this.recent.length && now - this.recent[0]!.at > ECHO_WINDOW_MS) this.recent.shift();
    if (this.recent.length > 200) this.recent.splice(0, this.recent.length - 200);
  }
}
