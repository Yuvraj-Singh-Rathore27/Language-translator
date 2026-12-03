import { describe, expect, it } from 'vitest';
import { firstBreak, splitStream } from '../src/server/events/live';
import { mp3DurationMs, mp3HeaderEnd, withoutMp3Header } from '../src/server/mp3';
import { buildTranslationUserMessage } from '../src/server/providers/prompt';
import { fitPace } from '../src/server/providers/voice';

async function* pieces<T>(items: T[]): AsyncIterable<T> {
  for (const item of items) {
    await new Promise((r) => setTimeout(r, 1));
    yield item;
  }
}

describe('firstBreak', () => {
  it('splits after the first phrase once the next word has started', () => {
    const hi = 'नमस्ते दोस्तों, आज हम बात करेंगे। यह बहुत ज़रूरी है';
    const cut = firstBreak(hi);
    expect(hi.slice(0, cut)).toBe('नमस्ते दोस्तों, आज हम बात करेंगे।');
  });

  it('waits for the next word, so a phrase at the very end is not split off', () => {
    expect(firstBreak('This is a sentence that ends here.')).toBe(-1);
    expect(firstBreak('This is a sentence that ends here. ')).toBe(-1);
    expect(firstBreak('This is a sentence that ends here. Next')).toBe(34);
  });

  it('ignores phrases that are too short to voice on their own, and decimal points', () => {
    expect(firstBreak('Yes, and then we went to the market')).toBe(-1);
    expect(firstBreak('Growth was 3.5 percent last year and more')).toBe(-1);
  });
});

describe('splitStream', () => {
  it('gives the first phrase early and the whole text at the end', async () => {
    const { head, whole } = splitStream(pieces(['Friends, today I want to tell you, ', 'about ', 'courage.']));
    expect(await head).toBe('Friends, today I want to tell you,');
    expect(await whole).toBe('Friends, today I want to tell you, about courage.');
  });

  it('gives no head when there is nowhere to split', async () => {
    const { head, whole } = splitStream(pieces(['Thank ', 'you.']));
    expect(await head).toBeNull();
    expect(await whole).toBe('Thank you.');
  });

  it('rejects both when the translation fails', async () => {
    async function* failing(): AsyncIterable<string> {
      yield 'Hello';
      throw new Error('network');
    }
    const { head, whole } = splitStream(failing());
    await expect(head).rejects.toThrow('network');
    await expect(whole).rejects.toThrow('network');
  });
});

/** An MPEG-1 Layer III frame header: 64 kbps, 44.1 kHz, mono (frame length 208 bytes). */
function frame(fill: number, tag?: string): Buffer {
  const f = Buffer.alloc(208, fill);
  f.set([0xff, 0xfb, 0x50, 0xc4], 0);
  if (tag) f.write(tag, 21, 'latin1');
  return f;
}

function id3(size: number): Buffer {
  const b = Buffer.alloc(10 + size);
  b.write('ID3', 0, 'latin1');
  b[3] = 4;
  b[9] = size; // syncsafe, small sizes only
  return b;
}

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const c of chunks) out.push(Buffer.from(c));
  return Buffer.concat(out);
}

describe('withoutMp3Header', () => {
  it('drops an ID3 tag and an Info frame, keeping the audio frames', async () => {
    const audio = Buffer.concat([frame(1), frame(2)]);
    const mp3 = Buffer.concat([id3(20), frame(0, 'Info'), audio]);
    expect(mp3HeaderEnd(mp3)).toBe(30 + 208);
    // Arriving in small pieces must not matter.
    const parts = [];
    for (let i = 0; i < mp3.length; i += 50) parts.push(mp3.subarray(i, i + 50));
    expect((await collect(withoutMp3Header(pieces(parts)))).equals(audio)).toBe(true);
  });

  it('keeps a stream that starts straight with audio unchanged', async () => {
    const mp3 = Buffer.concat([frame(1), frame(2), frame(3)]);
    expect(mp3HeaderEnd(mp3)).toBe(0);
    expect((await collect(withoutMp3Header(pieces([mp3])))).equals(mp3)).toBe(true);
  });

  it('passes through data that is not MP3', async () => {
    const data = Buffer.from('RIFF....WAVEfmt something else entirely');
    expect((await collect(withoutMp3Header(pieces([data])))).equals(data)).toBe(true);
  });
});

describe('mp3DurationMs', () => {
  it('adds up the frames, skipping tags and info frames', () => {
    // 1152 samples at 44.1 kHz per frame: 100 frames = 2612 ms.
    const frames = Array.from({ length: 100 }, (_, i) => frame(i % 250));
    expect(mp3DurationMs(Buffer.concat([id3(20), frame(0, 'Info'), ...frames]))).toBe(2638); // the Info frame counts as one silent frame
    expect(mp3DurationMs(Buffer.concat(frames))).toBe(2612);
    expect(mp3DurationMs(Buffer.from('not audio at all'))).toBeNull();
  });
});

describe('fitPace', () => {
  const sample = (audioMs: number, spokenMs: number, speed = 1) => ({ audioMs, spokenMs, speed });

  it('keeps the organizer’s speed while the voice keeps up', () => {
    expect(fitPace([], 1, 1.35)).toEqual({ speed: 1, concise: false });
    expect(fitPace([sample(3000, 4000), sample(3500, 4000)], 1, 1.35)).toEqual({ speed: 1, concise: false });
  });

  it('speeds up when the translated voice takes longer than the speaker', () => {
    // Hindi 25% longer than the English: 1.25 × 1.05 headroom.
    expect(fitPace([sample(5000, 4000), sample(5000, 4000)], 1, 1.35)).toEqual({ speed: 1.31, concise: false });
  });

  it('accounts for the speed the voice was already using', () => {
    // At 1.2× the voice took as long as the speaker: at normal speed it would be 1.2× longer.
    expect(fitPace([sample(4000, 4000, 1.2), sample(4000, 4000, 1.2)], 1, 1.35).speed).toBe(1.26);
  });

  it('asks for a compact translation when even the fastest clear voice can’t keep up', () => {
    expect(fitPace([sample(6000, 4000), sample(6000, 4000)], 1, 1.35)).toEqual({ speed: 1.35, concise: true });
    expect(fitPace([sample(6000, 4000), sample(6000, 4000)], 1, 1.2)).toEqual({ speed: 1.2, concise: true });
  });
});

describe('compact translation request', () => {
  const input = { text: 'Hello friends', sourceLanguage: 'en', targetLanguage: 'hi', speakerName: 'A', context: [] };
  it('asks for a compact interpretation only when listeners are behind', () => {
    expect(buildTranslationUserMessage(input)).not.toContain('compactly');
    expect(buildTranslationUserMessage({ ...input, concise: true })).toContain('interpret this segment compactly');
  });
});
