import { describe, expect, it } from 'vitest';
import { verify, type Claim, type Receipt } from '../src/index.js';

const SIZE = 4000;
const range = <T>(length: number, item: (i: number) => T): T[] => Array.from({ length }, (_, i) => item(i));
const call = (i: number, input: unknown, success = true): Receipt => ({ id: `r${i}`, tool: 't', input, output: { success } });
const claim = (input: Record<string, unknown>): Claim => ({ tool: 't', input });

/** Takes well under 100 ms on a laptop. The limit is loose, but far below what comparing every pair takes. */
const quickly = <T>(task: () => T): T => {
  const started = performance.now();
  const result = task();
  expect(performance.now() - started).toBeLessThan(2000);
  return result;
};

describe(`runs with ${SIZE} claims or calls`, () => {
  it('match claims that each have their own call', () => {
    const input = { claims: range(SIZE, (id) => claim({ id })), receipts: range(SIZE, (id) => call(id, { id, note: 'x' })) };
    const { ok, claims } = quickly(() => verify(input));
    expect(ok).toBe(true);
    expect(claims.every(({ receiptId }, i) => receiptId === `r${i}`)).toBe(true);
  });

  it('match equal claims when there are too few calls, some of them unclear', () => {
    const receipts = range(SIZE / 2, (i) => ({ ...call(i, { a: 1 }), output: i % 2 ? 'done' : { success: true } }));
    const { claims } = quickly(() => verify({ claims: range(SIZE, () => claim({ a: 1 })), receipts }));
    const count = (status: string) => claims.filter((c) => c.status === status).length;
    expect([count('verified'), count('unverified'), count('failed')]).toEqual([SIZE / 4, SIZE / 4, SIZE / 2]);
    expect(new Set(claims.map((c) => c.receiptId)).size).toBe(SIZE / 2 + 1); // Plus undefined.
  });

  it('find recovered and repeated calls', () => {
    const receipts = range(SIZE, (i) => call(i, { id: i % (SIZE / 2) }, i >= SIZE / 2));
    expect(quickly(() => verify({ claims: [], receipts })).recoveredCalls).toHaveLength(SIZE / 2);
    const twice = receipts.map((receipt) => ({ ...receipt, output: { success: true } }));
    expect(quickly(() => verify({ claims: [], receipts: twice })).repeatedCalls).toHaveLength(SIZE / 2);
  });
});
