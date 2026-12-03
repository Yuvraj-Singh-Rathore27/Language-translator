/**
 * Re-orders results that finish out of order. Segment N+1 can finish translating before
 * segment N; listeners must still hear N first. Every sequence number must be put exactly
 * once, with an item or with null (skipped).
 */
export class OrderedEmitter<T> {
  private pending = new Map<number, T | null>();

  constructor(
    private next: number,
    private emit: (seq: number, item: T) => void,
  ) {}

  put(seq: number, item: T | null): void {
    if (seq < this.next || this.pending.has(seq)) return; // late or duplicate
    this.pending.set(seq, item);
    while (this.pending.has(this.next)) {
      const ready = this.pending.get(this.next);
      this.pending.delete(this.next);
      if (ready !== null && ready !== undefined) this.emit(this.next, ready);
      this.next++;
    }
  }

  /** Items waiting on an earlier segment */
  get backlog(): number {
    return this.pending.size;
  }
}
