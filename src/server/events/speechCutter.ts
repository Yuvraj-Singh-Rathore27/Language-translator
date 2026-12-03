/** 24 kHz mono PCM16, the format of live translation audio. */
export const PCM_RATE = 24_000;
const FRAME_MS = 20;
const FRAME_BYTES = (PCM_RATE * 2 * FRAME_MS) / 1000;
const frames = (ms: number) => Math.round(ms / FRAME_MS);

/** Quieter than this is a pause. */
const QUIET_RMS = 0.006;
/** Kept in front of a clip so the first consonant isn't clipped, and behind it as a natural tail. */
const EDGE = frames(100);
/** A pause ends a clip; the longer the clip already is, the shorter the pause that will do. */
const PAUSE_ANY = frames(300);
const PAUSE_OVER_800MS = frames(200);
const PAUSE_OVER_2500MS = frames(80);
/** Longest clip. Listeners hear a clip only when it is complete, so this bounds the delay. */
const MAX_CLIP = frames(5000);
const MIN_SPEECH = frames(60);

/**
 * Cuts a continuous stream of translated speech into clips at its pauses, dropping the silence
 * between them. Phones play clips (see LivePlayer), because an <audio> element keeps working
 * when an iPhone is on silent or the screen is locked.
 */
export class SpeechCutter {
  private rest: Buffer = Buffer.alloc(0);
  private lead: Buffer[] = [];
  private clip: { frame: Buffer; rms: number }[] = [];
  private quiet = 0;

  constructor(private emit: (pcm: Buffer, durationMs: number) => void) {}

  push(pcm: Buffer): void {
    const data = this.rest.length ? Buffer.concat([this.rest, pcm]) : pcm;
    let at = 0;
    for (; at + FRAME_BYTES <= data.length; at += FRAME_BYTES) this.frame(data.subarray(at, at + FRAME_BYTES));
    this.rest = Buffer.from(data.subarray(at));
  }

  /** Emits whatever is left when the stream ends. */
  flush(): void {
    if (this.clip.length) this.cut(this.clip.length);
    this.rest = Buffer.alloc(0);
    this.lead = [];
  }

  private frame(frame: Buffer): void {
    const rms = frameRms(frame);
    const loud = rms > QUIET_RMS;
    if (!this.clip.length) {
      if (!loud) {
        this.lead.push(frame);
        if (this.lead.length > EDGE) this.lead.shift();
        return;
      }
      this.clip = this.lead.map((f) => ({ frame: f, rms: 0 }));
      this.lead = [];
    }
    this.clip.push({ frame, rms });
    this.quiet = loud ? 0 : this.quiet + 1;
    const n = this.clip.length;
    if (
      this.quiet >= PAUSE_ANY ||
      (n >= frames(800) && this.quiet >= PAUSE_OVER_800MS) ||
      (n >= frames(2500) && this.quiet >= PAUSE_OVER_2500MS)
    ) {
      this.cut(n);
    } else if (n >= MAX_CLIP) {
      // No pause: cut at the quietest moment of the last second.
      let best = n - 1;
      for (let i = n - frames(1000); i < n; i++) if (this.clip[i]!.rms < this.clip[best]!.rms) best = i;
      this.cut(best + 1);
    }
  }

  /** Emits the first `count` frames; the rest start the next clip. */
  private cut(count: number): void {
    const taken = this.clip.slice(0, count);
    const remaining = this.clip.slice(count);
    this.clip = remaining;
    this.quiet = 0;
    if (!remaining.length) this.lead = taken.slice(-EDGE).filter((f) => f.rms <= QUIET_RMS).map((f) => f.frame);
    let end = taken.length;
    while (end > 0 && taken[end - 1]!.rms <= QUIET_RMS) end--;
    const speech = taken.slice(0, Math.min(taken.length, end + EDGE));
    if (taken.filter((f) => f.rms > QUIET_RMS).length < MIN_SPEECH) return; // a click, not speech
    this.emit(Buffer.concat(speech.map((f) => f.frame)), speech.length * FRAME_MS);
  }
}

function frameRms(frame: Buffer): number {
  let sum = 0;
  for (let i = 0; i + 1 < frame.length; i += 2) {
    const v = frame.readInt16LE(i) / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / (frame.length / 2));
}

const SENTENCE_END = /[.!?…।॥。！？]["'”’)]*\s*$/;
const MAX_CAPTION = 140;
/** Text waiting this long without more arriving is shown as it is. */
const IDLE_MS = 2500;

/** Collects translated text, which arrives a few letters at a time, into caption lines. */
export class CaptionCutter {
  private text = '';
  private timer: NodeJS.Timeout | null = null;

  constructor(private emit: (text: string) => void) {}

  push(delta: string): void {
    // A long sentence breaks between words: pieces that start a new word begin with a space.
    if (this.text.length > MAX_CAPTION && /^\s/.test(delta)) this.flush();
    this.text += delta;
    if (SENTENCE_END.test(this.text)) return this.flush();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), IDLE_MS);
    this.timer.unref();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const text = this.text.trim();
    this.text = '';
    if (/[\p{L}\p{N}]/u.test(text)) this.emit(text);
  }
}
