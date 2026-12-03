/** Live translation takes 24 kHz mono PCM16, in pieces of 200 ms. */
const RATE = 24_000;
const CHUNK = RATE / 5;

const WORKLET = `
registerProcessor('pcm-tap', class extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0];
    if (ch && ch.length) {
      const mono = new Float32Array(ch[0].length);
      for (const c of ch) for (let i = 0; i < mono.length; i++) mono[i] += c[i] / ch.length;
      this.port.postMessage(mono, [mono.buffer]);
    }
    return true;
  }
});`;

/** Streams a microphone or mixer feed continuously, pauses included, while it is being spoken. */
export class PcmStream {
  private ctx?: AudioContext;
  private node?: AudioWorkletNode;
  private chunk = new Int16Array(CHUNK);
  private filled = 0;
  private stopped = false;
  // Resampling position, used only where the browser can't record at 24 kHz
  private step = 1;
  private pos = 0;
  private last = 0;

  constructor(
    private stream: MediaStream,
    private onChunk: (pcm: ArrayBuffer) => void,
  ) {}

  async start(): Promise<void> {
    let source: MediaStreamAudioSourceNode;
    try {
      this.ctx = new AudioContext({ sampleRate: RATE }); // the browser resamples
      source = this.ctx.createMediaStreamSource(this.stream);
    } catch {
      // Firefox only records at the device's own rate.
      void this.ctx?.close();
      this.ctx = new AudioContext();
      source = this.ctx.createMediaStreamSource(this.stream);
    }
    this.step = this.ctx.sampleRate / RATE;
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try {
      await this.ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    if (this.stopped) return;
    this.node = new AudioWorkletNode(this.ctx, 'pcm-tap', { numberOfOutputs: 0 });
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => this.push(e.data);
    source.connect(this.node);
  }

  /** Leaves the microphone itself running; its owner stops that. */
  stop(): void {
    this.stopped = true;
    if (this.node) this.node.port.onmessage = null;
    this.node?.disconnect();
    void this.ctx?.close();
  }

  private push(samples: Float32Array): void {
    if (this.step === 1) {
      for (const s of samples) this.write(s);
      return;
    }
    // Linear interpolation; `pos` counts from the last sample of the previous block (index -1).
    while (this.pos < samples.length) {
      const i = Math.floor(this.pos);
      const before = i === 0 ? this.last : samples[i - 1]!;
      this.write(before + (samples[i]! - before) * (this.pos - i));
      this.pos += this.step;
    }
    this.pos -= samples.length;
    this.last = samples[samples.length - 1]!;
  }

  private write(sample: number): void {
    this.chunk[this.filled++] = Math.max(-1, Math.min(1, sample)) * 32767;
    if (this.filled < CHUNK) return;
    this.onChunk(this.chunk.buffer as ArrayBuffer);
    this.chunk = new Int16Array(CHUNK);
    this.filled = 0;
  }
}
