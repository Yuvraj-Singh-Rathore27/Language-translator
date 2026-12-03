import { describe, expect, it } from 'vitest';
import { OrderedEmitter } from '@/server/events/ordered';

describe('OrderedEmitter', () => {
  it('emits in sequence order regardless of completion order, skipping nulls', () => {
    const out: number[] = [];
    const e = new OrderedEmitter<string>(5, (seq) => out.push(seq));
    e.put(7, 'c');
    e.put(6, null);
    expect(out).toEqual([]);
    expect(e.backlog).toBe(2);
    e.put(5, 'a');
    expect(out).toEqual([5, 7]);
    e.put(5, 'late duplicate');
    e.put(8, 'd');
    expect(out).toEqual([5, 7, 8]);
    expect(e.backlog).toBe(0);
  });
});
