import { randomBytes } from 'node:crypto';

export interface AudioItem {
  data: Buffer;
  mimeType: string;
}

interface Item extends AudioItem {
  expiresAt: number;
}

/** Audio still being generated, kept in the pieces received so far */
interface LiveAudio {
  mimeType: string;
  chunks: Buffer[];
  done: boolean;
  error?: Error;
  /** Readers waiting for the next piece */
  wake: Set<() => void>;
}

/** A voice that sends nothing for this long has failed */
const STALL_MS = 6_000;

/**
 * Short-lived in-memory store for generated audio, served at /api/audio/:id.
 * IDs are 128-bit random values. For more than one server instance, swap this
 * for S3 with pre-signed URLs (same put/get shape).
 */
export class AudioStore {
  private items = new Map<string, Item>();
  private bytes = 0;
  private timer: NodeJS.Timeout;

  constructor(
    private ttlMs: number,
    private maxBytes = 256 * 1024 * 1024,
  ) {
    this.timer = setInterval(() => this.sweep(), 30_000);
    this.timer.unref();
  }

  put(data: Buffer, mimeType: string): string {
    const id = randomBytes(16).toString('hex');
    this.items.set(id, { data, mimeType, expiresAt: Date.now() + this.ttlMs });
    this.bytes += data.length;
    // Map iteration order is insertion order, so the first entries are the oldest.
    for (const [oldId, item] of this.items) {
      if (this.bytes <= this.maxBytes) break;
      this.items.delete(oldId);
      this.bytes -= item.data.length;
    }
    return id;
  }

  private pending = new Map<string, Promise<AudioItem>>();

  /**
   * Registers audio that is still being generated. The id can be handed to the client right
   * away; a request for it waits until generation finishes (see /api/audio/[id]).
   */
  putPending(work: Promise<AudioItem>): string {
    const id = randomBytes(16).toString('hex');
    this.pending.set(id, work);
    work
      .then((item) => {
        this.items.set(id, { ...item, expiresAt: Date.now() + this.ttlMs });
        this.bytes += item.data.length;
      })
      .catch(() => {})
      .finally(() => this.pending.delete(id));
    return id;
  }

  private live = new Map<string, LiveAudio>();

  /**
   * Registers audio that is still arriving in pieces. Listeners who ask for it get the pieces
   * received so far and then the rest as it comes (see `open`). When it is complete it becomes
   * a normal stored item. `onEnd` gets the error if it fails or stalls.
   */
  putStream(chunks: AsyncIterable<Uint8Array>, mimeType: string, onEnd?: (err?: Error) => void): string {
    const id = randomBytes(16).toString('hex');
    const entry: LiveAudio = { mimeType, chunks: [], done: false, wake: new Set() };
    this.live.set(id, entry);
    const notify = () => {
      for (const w of entry.wake) w();
      entry.wake.clear();
    };
    void (async () => {
      let stall: NodeJS.Timeout | undefined;
      const iterator = chunks[Symbol.asyncIterator]();
      try {
        for (;;) {
          // A voice that stops sending for this long has failed; listeners move on to the next clip.
          const next = await Promise.race([
            iterator.next(),
            new Promise<never>((_, reject) => {
              stall = setTimeout(() => reject(new Error('The voice stopped arriving')), STALL_MS);
            }),
          ]);
          clearTimeout(stall);
          if (next.done) break;
          entry.chunks.push(Buffer.from(next.value));
          notify();
        }
        const data = Buffer.concat(entry.chunks);
        this.items.set(id, { data, mimeType, expiresAt: Date.now() + this.ttlMs });
        this.bytes += data.length;
        onEnd?.();
      } catch (err) {
        clearTimeout(stall);
        entry.error = err as Error;
        void iterator.return?.();
        onEnd?.(err as Error);
      } finally {
        entry.done = true;
        notify();
        this.live.delete(id);
      }
    })();
    return id;
  }

  /** Audio that is still arriving, as a stream that starts at the beginning; undefined otherwise. */
  open(id: string): { stream: ReadableStream<Uint8Array>; mimeType: string } | undefined {
    const entry = this.live.get(id);
    if (!entry) return undefined;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        while (sent >= entry.chunks.length && !entry.done) {
          await new Promise<void>((resolve) => entry.wake.add(resolve));
        }
        if (sent < entry.chunks.length) {
          controller.enqueue(new Uint8Array(entry.chunks[sent++]!));
        } else if (entry.error) {
          controller.error(entry.error);
        } else {
          controller.close();
        }
      },
    });
    return { stream, mimeType: entry.mimeType };
  }

  /** Resolves pending audio, or returns stored audio; undefined when unknown or expired. */
  async resolve(id: string): Promise<AudioItem | undefined> {
    const work = this.pending.get(id);
    if (work) return work;
    const entry = this.live.get(id);
    if (entry) {
      // Still arriving: wait for the whole clip.
      while (!entry.done) await new Promise<void>((resolve) => entry.wake.add(resolve));
      if (entry.error) throw entry.error;
    }
    return this.get(id);
  }

  get(id: string): Item | undefined {
    const item = this.items.get(id);
    if (!item) return undefined;
    if (item.expiresAt < Date.now()) {
      this.items.delete(id);
      this.bytes -= item.data.length;
      return undefined;
    }
    return item;
  }

  sweep(): void {
    const now = Date.now();
    for (const [id, item] of this.items) {
      if (item.expiresAt < now) {
        this.items.delete(id);
        this.bytes -= item.data.length;
      }
    }
  }

  close(): void {
    clearInterval(this.timer);
  }
}
