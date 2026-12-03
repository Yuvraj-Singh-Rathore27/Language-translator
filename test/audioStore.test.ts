import { describe, expect, it } from 'vitest';
import { AudioStore } from '@/server/audioStore';

/** Pieces that arrive one by one, released by calling next() */
function trickle() {
  const queue: (Uint8Array | null)[] = [];
  let wake: (() => void) | null = null;
  const chunks: AsyncIterable<Uint8Array> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (!queue.length) await new Promise<void>((r) => (wake = r));
        const c = queue.shift()!;
        if (c === null) return;
        yield c;
      }
    },
  };
  const push = (c: Uint8Array | null) => {
    queue.push(c);
    wake?.();
  };
  return { chunks, push };
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<number[]> {
  const out: number[] = [];
  for await (const c of stream as unknown as AsyncIterable<Uint8Array>) out.push(...c);
  return out;
}

describe('streaming audio', () => {
  it('gives every listener the whole clip from the start, while it is still arriving', async () => {
    const store = new AudioStore(60_000);
    const t = trickle();
    let ended: Error | undefined | 'ok';
    const id = store.putStream(t.chunks, 'audio/mpeg', (err) => (ended = err ?? 'ok'));
    t.push(new Uint8Array([1, 2]));
    await new Promise((r) => setTimeout(r, 5));
    const early = store.open(id)!;
    t.push(new Uint8Array([3]));
    await new Promise((r) => setTimeout(r, 5));
    const late = store.open(id)!; // joins after two pieces
    t.push(new Uint8Array([4, 5]));
    t.push(null);
    expect(await readAll(early.stream)).toEqual([1, 2, 3, 4, 5]);
    expect(await readAll(late.stream)).toEqual([1, 2, 3, 4, 5]);
    expect(ended).toBe('ok');
    // Afterwards it is a normal stored clip
    expect(store.open(id)).toBeUndefined();
    expect([...(await store.resolve(id))!.data]).toEqual([1, 2, 3, 4, 5]);
    store.close();
  });

  it('reports a voice that fails part-way', async () => {
    const store = new AudioStore(60_000);
    const failing: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield new Uint8Array([1]);
        throw new Error('connection reset');
      },
    };
    const ended = new Promise<Error | undefined>((resolve) => store.putStream(failing, 'audio/mpeg', resolve));
    expect((await ended)?.message).toBe('connection reset');
    store.close();
  });
});
