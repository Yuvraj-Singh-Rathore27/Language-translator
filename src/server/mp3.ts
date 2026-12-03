import { createMp3Encoder } from 'wasm-media-encoders';
import { PCM_RATE } from './events/speechCutter';

/** MP3 is about a sixth of the size of raw audio, which matters with hundreds of phones on one Wi-Fi. */
const encoder = createMp3Encoder().catch((err: Error) => {
  console.error(`[audio] MP3 encoder unavailable, sending WAV instead: ${err.message}`);
  return null;
});

/** Encodes 24 kHz mono PCM16 for phones. */
export async function encodeSpeech(pcm: Buffer): Promise<{ data: Buffer; mimeType: string }> {
  const mp3 = await encoder;
  if (!mp3) return { data: wav(pcm), mimeType: 'audio/wav' };
  const samples = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  // Everything from here is synchronous, so one shared encoder is enough. The returned arrays
  // are views of the encoder's memory and must be copied.
  mp3.configure({ sampleRate: PCM_RATE, channels: 1, bitrate: 64 });
  const body = Buffer.from(mp3.encode([samples]));
  return { data: Buffer.concat([body, mp3.finalize()]), mimeType: 'audio/mpeg' };
}

function wav(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(PCM_RATE, 24);
  h.writeUInt32LE(PCM_RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/**
 * For MP3s that are joined into one file (a sentence voiced in two parts): drops a part's ID3 tag
 * and its "Xing"/"Info" header frame. In the middle of a file those are noise, and at the start
 * they give the frame count of that part alone, so a player could stop where the first part ends.
 */
export async function* withoutMp3Header(chunks: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
  let head = Buffer.alloc(0);
  let started = false;
  for await (const chunk of chunks) {
    if (started) {
      yield chunk;
      continue;
    }
    head = Buffer.concat([head, Buffer.from(chunk)]);
    const skip = mp3HeaderEnd(head);
    if (skip === null && head.length < 64 * 1024) continue; // need more bytes to tell
    started = true;
    if (head.length > (skip ?? 0)) yield head.subarray(skip ?? 0);
  }
  if (!started && head.length) yield head.subarray(Math.min(mp3HeaderEnd(head) ?? 0, head.length));
}

/** Bytes to skip at the start of an MP3 (ID3 tag, info frame), or null while more bytes are needed. */
export function mp3HeaderEnd(b: Buffer): number | null {
  let i = 0;
  if (b.length < 10) return null;
  if (b.toString('latin1', 0, 3) === 'ID3') {
    const size = ((b[6]! & 0x7f) << 21) | ((b[7]! & 0x7f) << 14) | ((b[8]! & 0x7f) << 7) | (b[9]! & 0x7f);
    i = 10 + size + (b[5]! & 0x10 ? 10 : 0);
  }
  if (b.length < i + 4) return null;
  const length = mp3FrameLength(b, i);
  if (length === null) return i;
  if (b.length < i + length) return null;
  // The tag sits right after the side information, within the first 40 bytes of the frame.
  return /Xing|Info|VBRI/.test(b.toString('latin1', i, i + Math.min(length, 64))) ? i + length : i;
}

const KBPS_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const KBPS_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const SAMPLE_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** Length of the MPEG Layer III frame starting at `i`, or null if there is no frame header there. */
function mp3FrameLength(b: Buffer, i: number): number | null {
  if (b[i] !== 0xff || (b[i + 1]! & 0xe0) !== 0xe0) return null;
  const version = (b[i + 1]! >> 3) & 3; // 3: MPEG-1, 2: MPEG-2, 0: MPEG-2.5
  const layer = (b[i + 1]! >> 1) & 3; // 1: Layer III
  if (version === 1 || layer !== 1) return null;
  const mpeg1 = version === 3;
  const kbps = (mpeg1 ? KBPS_V1 : KBPS_V2)[(b[i + 2]! >> 4) & 15];
  const rate = SAMPLE_RATES[version]?.[(b[i + 2]! >> 2) & 3];
  if (!kbps || !rate) return null;
  return Math.floor(((mpeg1 ? 144 : 72) * kbps * 1000) / rate) + ((b[i + 2]! >> 1) & 1);
}

/** Playing time of an MP3 (frames counted; tags and anything unrecognised skipped), or null if it has no MP3 frames. */
export function mp3DurationMs(b: Buffer): number | null {
  let i = 0;
  let seconds = 0;
  let frames = 0;
  while (i + 4 <= b.length) {
    if (b[i] === 0x49 && b.toString('latin1', i, i + 3) === 'ID3' && i + 10 <= b.length) {
      i += 10 + (((b[i + 6]! & 0x7f) << 21) | ((b[i + 7]! & 0x7f) << 14) | ((b[i + 8]! & 0x7f) << 7) | (b[i + 9]! & 0x7f));
      continue;
    }
    const length = mp3FrameLength(b, i);
    if (length === null || length < 4) {
      i++; // not a frame: look for the next one
      continue;
    }
    const version = (b[i + 1]! >> 3) & 3;
    const rate = SAMPLE_RATES[version]![(b[i + 2]! >> 2) & 3]!;
    seconds += (version === 3 ? 1152 : 576) / rate;
    frames++;
    i += length;
  }
  return frames ? Math.round(seconds * 1000) : null;
}
