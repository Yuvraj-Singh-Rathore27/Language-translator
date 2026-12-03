export interface Clip {
  seq: number;
  url: string;
  durationMs?: number;
  /** How old the sentence was when the server sent this clip (ms) */
  ageMs?: number;
}

/** Most short clips (see AudioClip.durationMs) to keep waiting before skipping ahead to stay live */
const MAX_WAITING_MS = 10_000;
/**
 * Sentences waiting before the oldest is skipped. Translated speech is usually longer than the
 * original (Hindi takes 20-40% longer to say than English), so a listener slowly falls behind.
 * Playing faster (see catchUp) catches up without losing words; past this many waiting
 * sentences the listener is too far behind the speaker, and the oldest is skipped.
 */
const MAX_WAITING_CLIPS = 3;
/** Playback speed by the number of sentences waiting: faster the further behind (pitch is kept). */
const CATCH_UP_RATES = [1, 1.15, 1.25, 1.35];

/**
 * Plays a language channel's audio clips back to back on ONE audio element. Mobile browsers
 * only allow sound after a tap: unlock() must run inside the "Start listening" tap, after
 * which swapping the element's source keeps working. An <audio> element also plays when an
 * iPhone is on silent, unlike Web Audio.
 */
export class LivePlayer {
  private el: HTMLAudioElement;
  private queue: Clip[] = [];
  private busy = false;
  private enabled = false;
  /** The clip loading or playing, until its start is reported */
  private current: { clip: Clip; receivedAt: number } | null = null;
  private received = new WeakMap<Clip, number>();

  constructor(
    private hooks: {
      onPlayingChange?: (playing: boolean) => void;
      onError?: (message: string) => void;
      /** A clip started playing, `delayMs` after its sentence reached the server */
      onHeard?: (delayMs: number) => void;
    } = {},
  ) {
    this.el = new Audio();
    this.el.preload = 'auto';
    this.el.addEventListener('ended', () => this.next());
    this.el.addEventListener('error', () => this.next());
    this.el.addEventListener('playing', () => {
      const cur = this.current;
      this.current = null;
      if (cur?.clip.ageMs !== undefined) this.hooks.onHeard?.(cur.clip.ageMs + (performance.now() - cur.receivedAt));
    });
  }

  /** Call from the user's tap. */
  async unlock(): Promise<void> {
    this.el.src = silentWavUrl();
    try {
      await this.el.play();
    } catch {
      this.hooks.onError?.('Your browser blocked audio. Tap “Start listening” again.');
    }
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) {
      this.queue = [];
      this.current = null;
      this.el.pause();
      this.setBusy(false);
    }
  }

  setVolume(v: number): void {
    this.el.volume = Math.min(1, Math.max(0, v));
  }

  push(clip: Clip): void {
    if (!this.enabled) return;
    this.received.set(clip, performance.now());
    this.queue.push(clip);
    // Stay live: only when far behind (six sentences, or twenty seconds of short clips), skip ahead.
    const behind = () =>
      clip.durationMs
        ? this.queue.reduce((ms, c) => ms + (c.durationMs ?? 0), 0) > MAX_WAITING_MS
        : this.queue.length > MAX_WAITING_CLIPS;
    while (this.queue.length > 1 && behind()) this.queue.shift();
    if (!this.busy) this.next();
    else this.catchUp();
  }

  /**
   * Translated speech is often longer than the original. When sentences are waiting, play a little
   * faster (pitch is kept) so the listener catches up with the speaker instead of drifting behind.
   */
  private catchUp(): void {
    const rate = CATCH_UP_RATES[Math.min(this.queue.length, CATCH_UP_RATES.length - 1)]!;
    // Loading a new src resets playbackRate to defaultPlaybackRate, so set both.
    this.el.defaultPlaybackRate = rate;
    this.el.playbackRate = rate;
  }

  stop(): void {
    this.setEnabled(false);
    this.el.removeAttribute('src');
  }

  private next(): void {
    const clip = this.queue.shift();
    if (!clip || !this.enabled) {
      this.setBusy(false);
      return;
    }
    this.setBusy(true);
    this.current = { clip, receivedAt: this.received.get(clip) ?? performance.now() };
    this.el.src = clip.url;
    this.catchUp();
    this.el.play().catch(() => this.next());
  }

  private setBusy(b: boolean): void {
    if (b === this.busy) return;
    this.busy = b;
    this.hooks.onPlayingChange?.(b);
  }
}

let silent: string | undefined;
function silentWavUrl(): string {
  if (silent) return silent;
  const rate = 8000;
  const samples = rate / 20; // 50 ms
  const buf = new DataView(new ArrayBuffer(44 + samples * 2));
  const w = (o: number, s: string) => [...s].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  buf.setUint32(4, 36 + samples * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  buf.setUint32(16, 16, true);
  buf.setUint16(20, 1, true);
  buf.setUint16(22, 1, true);
  buf.setUint32(24, rate, true);
  buf.setUint32(28, rate * 2, true);
  buf.setUint16(32, 2, true);
  buf.setUint16(34, 16, true);
  w(36, 'data');
  buf.setUint32(40, samples * 2, true);
  silent = URL.createObjectURL(new Blob([buf.buffer], { type: 'audio/wav' }));
  return silent;
}
