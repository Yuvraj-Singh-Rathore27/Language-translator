import type { LiveTranslationSession, LiveTranslator } from '../providers/types';
import { CaptionCutter, PCM_RATE, SpeechCutter } from './speechCutter';

export interface MatchHooks {
  onClip(language: string, pcm: Buffer, durationMs: number): void;
  onCaption(language: string, text: string): void;
  onError(language: string, message: string): void;
  onRecovered(language: string): void;
}

/** Stage audio held while a connection opens, so the first words aren't lost. */
const MAX_WAITING_BYTES = PCM_RATE * 2 * 5;
/** Replace a connection this long before the service would end it. */
const RENEW_BEFORE_MS = 60_000;
const MAX_RETRY_MS = 30_000;
/** With this many sentences spoken and nothing back for this long, a connection counts as stuck. */
const STUCK_SENTENCES = 3;
const STUCK_MS = 20_000;
/** Tolerance when deciding whether a connection heard a sentence from its start. */
const START_SLACK_MS = 500;

/** One connection to the live translator. */
class Link {
  ready = false;
  expiresAt: number | undefined;
  /** When it heard its first stage audio (including audio held while connecting) */
  heardFrom: number | null = null;
  lastOutputAt = Date.now();
  unanswered = 0;
  private waiting: Buffer[] = [];
  private waitingBytes = 0;
  private session: LiveTranslationSession;
  private cutter: SpeechCutter;
  private captions: CaptionCutter;

  constructor(
    language: string,
    translator: LiveTranslator,
    hooks: MatchHooks,
    onReady: () => void,
    onClose: (reason?: string) => void,
  ) {
    this.cutter = new SpeechCutter((pcm, ms) => {
      this.answered();
      hooks.onClip(language, pcm, ms);
    });
    this.captions = new CaptionCutter((text) => {
      this.answered();
      hooks.onCaption(language, text);
    });
    this.session = translator.open(language, {
      onReady: (expiresAt) => {
        this.ready = true;
        this.expiresAt = expiresAt;
        for (const pcm of this.waiting) this.session.send(pcm);
        this.waiting = [];
        onReady();
      },
      onAudio: (pcm) => this.cutter.push(pcm),
      onText: (delta) => this.captions.push(delta),
      onError: (message) => hooks.onError(language, message),
      onClose: (reason) => {
        this.ready = false;
        this.cutter.flush();
        this.captions.flush();
        onClose(reason);
      },
    });
  }

  send(pcm: Buffer): void {
    this.heardFrom ??= Date.now();
    if (this.ready) return this.session.send(pcm);
    this.waiting.push(pcm);
    this.waitingBytes += pcm.length;
    while (this.waitingBytes > MAX_WAITING_BYTES) this.waitingBytes -= this.waiting.shift()!.length;
  }

  /** Forget audio held while connecting: those words are going out in the natural voice instead. */
  dropWaiting(): void {
    this.waiting = [];
    this.waitingBytes = 0;
    this.heardFrom = null;
  }

  close(): void {
    this.session.close();
  }

  terminate(): void {
    this.session.terminate();
  }

  private answered(): void {
    this.lastOutputAt = Date.now();
    this.unanswered = 0;
  }
}

interface Channel {
  link: Link | null;
  /** Its replacement, while connecting */
  next: Link | null;
  failures: number;
  retryAt: number;
}

/**
 * Feeds the stage audio to one live translation connection per language, and keeps those
 * connections healthy: reconnects after a failure and renews them before they expire.
 * `covers` says whether a sentence is being translated here; if not, the caller uses the
 * sentence-by-sentence path with the natural voice, so listeners always hear something.
 */
export class MatchStream {
  private channels = new Map<string, Channel>();
  private lastPcmAt = 0;

  constructor(
    private translator: LiveTranslator,
    private hooks: MatchHooks,
  ) {}

  push(pcm: Buffer, languages: string[]): void {
    const now = Date.now();
    this.lastPcmAt = now;
    const wanted = new Set(languages.filter((l) => this.translator.supports(l)));
    for (const [language, ch] of this.channels) {
      if (wanted.has(language)) continue;
      this.channels.delete(language);
      ch.next?.terminate();
      ch.link?.close();
    }
    for (const language of wanted) {
      let ch = this.channels.get(language);
      if (!ch) {
        ch = { link: null, next: null, failures: 0, retryAt: 0 };
        this.channels.set(language, ch);
      }
      if (!ch.link && now >= ch.retryAt) ch.link = this.connect(language, ch);
      const expiresAt = ch.link?.expiresAt;
      if (expiresAt && !ch.next && now >= ch.retryAt && now > expiresAt - RENEW_BEFORE_MS) ch.next = this.connect(language, ch);
      ch.link?.send(pcm);
    }
  }

  /** Whether a sentence that began at `startedAt` was heard in full by this language's connection. */
  covers(language: string, startedAt: number): boolean {
    const link = this.channels.get(language)?.link;
    if (!link || Date.now() - this.lastPcmAt > 3000) return false;
    if (!link.ready) {
      link.dropWaiting();
      return false;
    }
    return link.heardFrom !== null && link.heardFrom <= startedAt + START_SLACK_MS;
  }

  /** A covered sentence contained speech, so a translation is expected. Reconnects if none comes. */
  expectOutput(language: string): void {
    const ch = this.channels.get(language);
    const link = ch?.link;
    if (!ch || !link?.ready) return;
    link.unanswered++;
    if (link.unanswered >= STUCK_SENTENCES && Date.now() - link.lastOutputAt > STUCK_MS) {
      ch.link = null;
      this.failed(language, ch, 'no translation came back');
      link.terminate();
    }
  }

  isLive(language: string): boolean {
    return this.channels.get(language)?.link?.ready ?? false;
  }

  /** Stops sending audio. The translation of the last words still arrives. */
  stop(): void {
    const channels = [...this.channels.values()];
    this.channels.clear();
    for (const ch of channels) {
      ch.next?.terminate();
      ch.link?.close();
    }
  }

  /** Drops everything at once. */
  terminate(): void {
    const channels = [...this.channels.values()];
    this.channels.clear();
    for (const ch of channels) {
      ch.next?.terminate();
      ch.link?.terminate();
    }
  }

  private connect(language: string, ch: Channel): Link {
    const link: Link = new Link(
      language,
      this.translator,
      this.hooks,
      () => {
        if (ch.next === link) {
          // Renewal: switch over, and let the old connection finish its last words.
          const old = ch.link;
          ch.link = link;
          ch.next = null;
          old?.close();
        }
        if (ch.failures) this.hooks.onRecovered(language);
        ch.failures = 0;
      },
      (reason) => {
        if (ch.next === link) {
          ch.next = null;
          ch.retryAt = Date.now() + 5000;
        } else if (ch.link === link && this.channels.get(language) === ch) {
          ch.link = null;
          this.failed(language, ch, reason ?? 'the connection closed');
        }
      },
    );
    return link;
  }

  private failed(language: string, ch: Channel, reason: string): void {
    ch.failures++;
    ch.retryAt = Date.now() + Math.min(MAX_RETRY_MS, 1000 * 2 ** (ch.failures - 1));
    // Say it once, not on every retry.
    if (ch.failures === 1) this.hooks.onError(language, `${reason}; using the natural voice until it reconnects.`);
  }
}
