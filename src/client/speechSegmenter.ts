export type SegmenterState = 'listening' | 'speaking' | 'paused';

export interface SegmenterOptions {
  /** `spokenMs`: the part of the segment from the first word on */
  onSegment: (audio: Blob, durationMs: number, spokenMs: number) => void;
  onLevel?: (level: number) => void;
  onState?: (state: SegmenterState) => void;
  /** Silence that ends a segment */
  silenceMs?: number;
  /** Longest segment before it is cut anyway */
  maxSegmentMs?: number;
  /**
   * Only the main speaker: learn how loud the person at the microphone is, and ignore voices
   * that are clearly quieter (people further away in the room). Off for a mixer feed.
   */
  mainSpeakerOnly?: boolean;
  /** A segment was dropped because it was too quiet to be the main speaker */
  onIgnored?: () => void;
}

/** A voice this much quieter than the main speaker is someone further from the microphone. */
const FAR_VOICE_DB = 14;
/**
 * Fast speakers rarely pause for long. Once a segment has this much speech, a short breath is
 * enough to end it, so it is cut between words instead of mid-word at the maximum length.
 */
const SOFT_SEGMENT_MS = 2500;
const SHORT_PAUSE_MS = 250;
/**
 * A speaker who doesn't even breathe for this long: cut at the next dip between two words (a
 * moment this much quieter than their speech), not mid-word at the maximum length, where the word
 * would be split across two segments and misrecognised in both.
 */
const WORD_GAP_AFTER_MS = 4000;
const WORD_GAP_DB = 10;

const TICK_MS = 50;

/**
 * Opens an audio input. `processing` turns on the browser's echo cancellation, noise
 * suppression and auto gain: right for a laptop's own microphone in a room, wrong for a clean
 * feed from a sound mixer or wireless receiver, which should arrive untouched.
 */
export async function openMicrophone(opts: { deviceId?: string; processing?: boolean } = {}): Promise<MediaStream> {
  if (!window.isSecureContext) {
    throw new Error('Audio capture only works over HTTPS (or on localhost).');
  }
  const processing = opts.processing ?? true;
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : {}),
        echoCancellation: processing,
        noiseSuppression: processing,
        // Auto gain makes distant voices as loud as the speaker's; keep it off so they stay quieter.
        autoGainControl: false,
        // Chrome: isolate the voice nearest the microphone where the platform supports it (ignored elsewhere).
        ...(processing ? { voiceIsolation: true } : {}),
      } as MediaTrackConstraints,
    });
  } catch (err) {
    const name = (err as DOMException).name;
    if (name === 'NotAllowedError') throw new Error('Microphone permission was denied. Allow it in the browser’s site settings.');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new Error('That audio input was not found. Pick another one.');
    throw new Error(`Could not open the audio input: ${(err as Error).message}`);
  }
}

/** Audio inputs (mixer interface, wireless receiver, built-in mic). Labels appear once permission is granted. */
export async function listAudioInputs(): Promise<{ deviceId: string; label: string }[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Audio input ${i + 1}` }));
}

/**
 * Splits continuous microphone input into speech segments with a simple energy-based
 * voice activity detector. A recorder is always running, so the start of each sentence is
 * captured; a segment is handed over after a short silence.
 */
export class SpeechSegmenter {
  private ctx?: AudioContext;
  private analyser?: AnalyserNode;
  private samples?: Float32Array<ArrayBuffer>;
  private timer?: ReturnType<typeof setInterval>;
  private recorder?: MediaRecorder;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private speechAt = 0;
  private speaking = false;
  private voicedMs = 0;
  private quietMs = 0;
  private noiseFloor = -60;
  /** Loudness (dB) of the voiced part of the current segment */
  private voicedDb: number[] = [];
  /** Loudness of the main speaker's recent segments */
  private speakerLevels: number[] = [];
  private paused = false;
  private stopped = false;
  private readonly mimeType?: string;
  private readonly silenceMs: number;
  private readonly maxSegmentMs: number;

  constructor(
    private stream: MediaStream,
    private opts: SegmenterOptions,
  ) {
    this.mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) =>
      typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t),
    );
    this.silenceMs = opts.silenceMs ?? 700;
    this.maxSegmentMs = opts.maxSegmentMs ?? 15_000;
  }

  start(): void {
    this.ctx = new AudioContext();
    const source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    source.connect(this.analyser);
    this.samples = new Float32Array(this.analyser.fftSize);
    this.startRecorder();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.opts.onState?.('listening');
  }

  /** Pause while translated audio plays, so the microphone doesn't send it back. */
  setPaused(paused: boolean): void {
    if (this.stopped || paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      this.finish(this.speaking); // keep what the person already said
      this.opts.onState?.('paused');
    } else {
      this.finish(false); // that recording contains the playback
      this.opts.onState?.('listening');
    }
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.stream.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
  }

  private startRecorder(): void {
    const chunks: Blob[] = [];
    this.chunks = chunks;
    this.recorder = new MediaRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType } : undefined);
    this.recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    this.recorder.start();
    this.startedAt = performance.now();
    this.speaking = false;
    this.voicedMs = 0;
    this.quietMs = 0;
    this.voicedDb = [];
  }

  /** Typical loudness of the words in the current segment (the median of its recent loud moments). */
  private speechLevel(): number {
    const recent = this.voicedDb.slice(-40);
    if (recent.length < 10) return -Infinity; // not enough heard yet to tell a gap from a word: no cut
    const sorted = [...recent].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
  }

  /** Typical loudness of the main speaker, once a few segments have been heard. */
  private speakerLevel(): number | null {
    if (this.speakerLevels.length < 2) return null;
    const sorted = [...this.speakerLevels].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
  }

  /** False when the segment is clearly quieter than the main speaker: someone further away. */
  private isMainSpeaker(): boolean {
    if (!this.opts.mainSpeakerOnly || !this.voicedDb.length) return true;
    // Average of the loudest half of the voiced frames: the words, not the gaps between them.
    const sorted = [...this.voicedDb].sort((a, b) => b - a);
    const top = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 2)));
    const level = top.reduce((a, b) => a + b, 0) / top.length;
    const speaker = this.speakerLevel();
    if (speaker !== null && level < speaker - FAR_VOICE_DB) return false;
    this.speakerLevels.push(level);
    if (this.speakerLevels.length > 7) this.speakerLevels.shift();
    return true;
  }

  private finish(send: boolean): void {
    const recorder = this.recorder;
    if (!recorder) return;
    if (send && !this.isMainSpeaker()) {
      send = false;
      this.opts.onIgnored?.();
    }
    const chunks = this.chunks;
    const durationMs = Math.round(performance.now() - this.startedAt);
    const spokenMs = Math.round(performance.now() - this.speechAt);
    recorder.onstop = () => {
      if (send && chunks.length) this.opts.onSegment(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }), durationMs, spokenMs);
    };
    if (recorder.state !== 'inactive') recorder.stop();
    if (!this.stopped) this.startRecorder();
  }

  private tick(): void {
    if (!this.analyser || !this.samples) return;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const s of this.samples) sum += s * s;
    const db = 10 * Math.log10(sum / this.samples.length + 1e-12);
    this.opts.onLevel?.(Math.min(1, Math.max(0, (db + 65) / 50)));
    if (this.paused) return;

    // Threshold adapts to the room: a margin above the measured background noise.
    const threshold = Math.min(-30, Math.max(-55, this.noiseFloor + 14));
    const loud = db > threshold;
    const elapsed = performance.now() - this.startedAt;
    if (!this.speaking) {
      if (loud) {
        this.voicedMs += TICK_MS;
        if (this.voicedMs >= 200) {
          this.speaking = true;
          this.speechAt = performance.now() - this.voicedMs;
          this.quietMs = 0;
          this.opts.onState?.('speaking');
        }
      } else {
        this.voicedMs = Math.max(0, this.voicedMs - TICK_MS / 2);
        this.noiseFloor = 0.97 * this.noiseFloor + 0.03 * db;
        // Drop long stretches of silence so segments stay short.
        if (elapsed > 8000 && this.voicedMs === 0) this.finish(false);
      }
    } else {
      if (loud) this.voicedDb.push(db);
      this.quietMs = loud ? 0 : this.quietMs + TICK_MS;
      const spoken = performance.now() - this.speechAt;
      const pauseNeeded = spoken > SOFT_SEGMENT_MS ? SHORT_PAUSE_MS : this.silenceMs;
      const wordGap = spoken > WORD_GAP_AFTER_MS && db < this.speechLevel() - WORD_GAP_DB;
      if (this.quietMs >= pauseNeeded || wordGap || elapsed > this.maxSegmentMs) {
        this.finish(true);
        this.opts.onState?.('listening');
      }
    }
  }
}
