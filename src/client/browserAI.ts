/**
 * Free test mode: Chrome's built-in speech recognition (Web Speech API) and on-device
 * Translator API, plus the listener's phone voice (speechSynthesis). No API keys or costs.
 * Quality is lower than the server AI path, and the voice doesn't carry the speaker's tone.
 */

import { language as languageInfo } from '@/lib/languages';

// ---------- Minimal typings for APIs TypeScript's DOM lib doesn't include ----------

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0: { transcript: string };
}
interface RecognitionEvent {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [i: number]: RecognitionResult };
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => Recognition;

type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
interface TranslatorInstance {
  translate(text: string): Promise<string>;
  destroy?(): void;
}
interface TranslatorStatic {
  availability(opts: { sourceLanguage: string; targetLanguage: string }): Promise<Availability>;
  create(opts: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (m: EventTarget) => void;
  }): Promise<TranslatorInstance>;
}

function recognitionCtor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

function translatorApi(): TranslatorStatic | undefined {
  return (self as unknown as { Translator?: TranslatorStatic }).Translator;
}

export function freeModeSupport(): { recognition: boolean; translator: boolean } {
  return { recognition: Boolean(recognitionCtor()), translator: Boolean(translatorApi()) };
}

// ---------- Speech recognition ----------

/** Continuous recognition that restarts itself (Chrome stops after silences or ~1 minute). */
export class BrowserRecognizer {
  private rec: Recognition | null = null;
  private running = false;
  private lastStart = 0;

  constructor(
    private locale: string,
    private hooks: {
      onFinal: (text: string) => void;
      onInterim?: (text: string) => void;
      onError?: (message: string) => void;
      onListening?: (listening: boolean) => void;
    },
  ) {}

  start(): void {
    const Ctor = recognitionCtor();
    if (!Ctor) throw new Error('This browser has no built-in speech recognition. Use Google Chrome on a computer.');
    this.running = true;
    this.spawn(Ctor);
  }

  stop(): void {
    this.running = false;
    this.rec?.abort();
    this.rec = null;
    this.hooks.onListening?.(false);
  }

  private spawn(Ctor: RecognitionCtor): void {
    const rec = new Ctor();
    rec.lang = this.locale;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onstart = () => this.hooks.onListening?.(true);
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        const text = r[0].transcript.trim();
        if (!text) continue;
        if (r.isFinal) this.hooks.onFinal(text);
        else interim += `${text} `;
      }
      this.hooks.onInterim?.(interim.trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return; // silence: just restart
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.running = false;
        this.hooks.onError?.('Microphone permission was denied. Allow it in Chrome’s site settings.');
      } else if (e.error === 'network') {
        this.hooks.onError?.('Chrome’s speech recognition needs an internet connection.');
      } else if (e.error === 'language-not-supported') {
        this.running = false;
        this.hooks.onError?.(`Chrome can’t recognise ${this.locale}.`);
      } else {
        this.hooks.onError?.(`Speech recognition error: ${e.error}`);
      }
    };
    rec.onend = () => {
      this.hooks.onListening?.(false);
      if (!this.running) return;
      // Restart, but not in a tight loop if something keeps failing.
      const wait = Date.now() - this.lastStart < 1000 ? 1000 : 0;
      setTimeout(() => this.running && this.spawn(Ctor), wait);
    };
    this.rec = rec;
    this.lastStart = Date.now();
    rec.start();
  }
}

// ---------- On-device translation ----------

export type TranslatorStatus = Availability | 'unsupported';

export async function translatorStatus(source: string, target: string): Promise<TranslatorStatus> {
  const api = translatorApi();
  if (!api) return 'unsupported';
  try {
    return await api.availability({ sourceLanguage: source, targetLanguage: target });
  } catch {
    return 'unavailable';
  }
}

/**
 * Creates translators for each target language. Must be called from a click, because Chrome
 * may need to download the language model first.
 */
export async function createTranslators(
  source: string,
  targets: string[],
  onProgress?: (language: string, fraction: number) => void,
): Promise<{ translators: Map<string, TranslatorInstance>; unavailable: string[] }> {
  const api = translatorApi();
  const translators = new Map<string, TranslatorInstance>();
  const unavailable: string[] = [];
  if (!api) return { translators, unavailable: targets };
  await Promise.all(
    targets.map(async (target) => {
      const status = await translatorStatus(source, target);
      if (status === 'unavailable' || status === 'unsupported') {
        unavailable.push(target);
        return;
      }
      try {
        const t = await api.create({
          sourceLanguage: source,
          targetLanguage: target,
          monitor: (m) =>
            m.addEventListener('downloadprogress', (e) => onProgress?.(target, (e as unknown as { loaded: number }).loaded)),
        });
        translators.set(target, t);
      } catch {
        unavailable.push(target);
      }
    }),
  );
  return { translators, unavailable };
}

// ---------- Phone voice for listeners ----------

/** Reads captions aloud with the phone's own voices. Stays live by dropping a backlog. */
export class DeviceVoice {
  private enabled = false;
  private volume = 1;
  private pending = 0;

  static supported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  /** Call from the "Start listening" tap: phones only allow speech after a gesture. */
  unlock(): void {
    if (!DeviceVoice.supported()) return;
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    window.speechSynthesis.speak(u);
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on && DeviceVoice.supported()) {
      window.speechSynthesis.cancel();
      this.pending = 0;
    }
  }

  setVolume(v: number): void {
    this.volume = Math.min(1, Math.max(0, v));
  }

  speak(text: string, language: string, locales: string[]): void {
    if (!this.enabled || !DeviceVoice.supported()) return;
    const synth = window.speechSynthesis;
    if (this.pending >= 2) {
      synth.cancel(); // fell behind the speaker: skip to the newest sentence
      this.pending = 0;
    }
    const u = new SpeechSynthesisUtterance(text);
    const voice = pickVoice(language, locales);
    u.lang = voice?.lang ?? locales[0] ?? language;
    if (voice) u.voice = voice;
    u.volume = this.volume;
    const done = () => {
      this.pending = Math.max(0, this.pending - 1);
    };
    u.onend = done;
    u.onerror = done;
    this.pending++;
    synth.speak(u);
  }
}

function pickVoice(language: string, locales: string[]): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices();
  const tag = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().replace(/_/g, '-');
  // Whole primary subtag only: "sa" (Sanskrit) must not pick a "sat-IN" (Santali) voice.
  const byCode = (code: string) => voices.find((v) => tag(v) === code || tag(v).startsWith(`${code}-`));
  for (const locale of locales) {
    const exact = voices.find((v) => tag(v) === locale.toLowerCase());
    if (exact) return exact;
  }
  // Many phones have no voice for e.g. Konkani or Dogri; a related voice that reads the same script
  // (Marathi or Hindi for Devanagari, Urdu for Perso-Arabic) is better than silence.
  for (const code of [language, ...(languageInfo(language)?.voiceFallbacks ?? [])]) {
    const v = byCode(code);
    if (v) return v;
  }
  return undefined;
}
