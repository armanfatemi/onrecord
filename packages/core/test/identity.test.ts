import { describe, expect, it } from 'vitest';
import { confirm, verify, type Receipt, type VerifyInput, type VerifyOptions } from '../src/index.js';

const FAILED = { success: false };
const call = (id: string, input?: unknown, output: unknown = { success: true }): Receipt => ({ id, tool: 'refund', input, output });
const ids = (receipts: Receipt[]): string[] => receipts.map((r) => r.id);

const check = (identity: unknown, receipts: Receipt[], options: VerifyOptions = {}, over: Partial<VerifyInput> = {}) =>
  verify({ claims: [], receipts, rules: [{ tool: 'refund', identity: identity as string[] }], options, ...over });

/** Whether a failed call with the first input is recovered by a successful one with the second. */
const recovers = (identity: unknown, first: unknown, second: unknown, options?: VerifyOptions): boolean =>
  check(identity, [call('a', first, FAILED), call('b', second)], options).recoveredCalls.length === 1;

/** Whether a successful call with the second input repeats one with the first. */
const repeats = (identity: unknown, first: unknown, second: unknown, options?: VerifyOptions): boolean =>
  check(identity, [call('a', first), call('b', second)], options).repeatedCalls.length === 1;

describe('a rule with identity', () => {
  it('compares only the listed arguments', () => {
    for (const same of [recovers, repeats]) {
      expect(same(['order'], { order: 7, amount: '20 usdd' }, { order: 7, amount: '20 usd' })).toBe(true);
      expect(same(['order'], { order: 7 }, '{"order":"7","note":"again"}')).toBe(true);
      expect(same(['order'], { order: 7, amount: 20 }, { order: 8, amount: 20 })).toBe(false);
      expect(same(undefined, { order: 7, note: 'a' }, { order: 7, note: 'b' })).toBe(false);
    }
  });

  it('compares every listed argument, also nested ones', () => {
    const identity = ['order.id', 'items[0]'];
    const input = (id: number, item: string, note: string) => ({ order: { id, note }, items: [item, note] });
    for (const same of [recovers, repeats]) {
      expect(same(identity, input(7, 'x', 'a'), input(7, 'x', 'b'))).toBe(true);
      expect(same(identity, input(7, 'x', 'a'), input(8, 'x', 'a'))).toBe(false);
      expect(same(identity, input(7, 'x', 'a'), input(7, 'y', 'a'))).toBe(false);
    }
  });

  it('applies to its own tool only', () => {
    const sms = (id: string, note: string): Receipt => ({ ...call(id, { order: 7, note }), tool: 'send_sms' });
    const verdict = check(['order'], [call('a', { order: 7 }), sms('b', 'x'), sms('c', 'y')]);
    expect(verdict.repeatedCalls).toEqual([]);
  });

  it('never recovers a call when a listed argument is missing in either', () => {
    const full = { order: 7, amount: 20 };
    for (const lacks of [{ amount: 20 }, { order: null, amount: 20 }, {}, 'text', undefined]) {
      expect(recovers(['order'], lacks, lacks)).toBe(false);
      expect(recovers(['order'], full, lacks)).toBe(false);
      expect(recovers(['order'], lacks, full)).toBe(false);
      expect(recovers(['amount', 'order'], lacks, full)).toBe(false);
    }
  });

  it('compares the complete input for repeats when a listed argument is missing in either', () => {
    expect(repeats(['order'], { amount: 20 }, { amount: 20 })).toBe(true);
    expect(repeats(['order'], { order: null }, { order: null })).toBe(true);
    expect(repeats(['order'], { amount: 20 }, { amount: 50 })).toBe(false);
    expect(repeats(['order'], { order: 7, amount: 20 }, { amount: 20 })).toBe(false);
    expect(repeats(['order'], undefined, undefined)).toBe(false);
  });

  it('respects arguments that the record may leave out', () => {
    const options = (...completeReceipts: string[]) => ({ unrecordedArguments: ['id'], completeReceipts });
    // Only a listed argument has to be recorded.
    expect(recovers(['order'], { order: 7, n: 1 }, { order: 7, n: 2 }, options())).toBe(true);
    expect(recovers(['id'], { id: 7, n: 1 }, { id: 7, n: 2 }, options())).toBe(true);
    for (const complete of [[], ['a'], ['b'], ['a', 'b']]) {
      expect(recovers(['id'], { id: 7, n: 1 }, { n: 1 }, options(...complete))).toBe(false);
      expect(recovers(['id'], { n: 1 }, { n: 1 }, options(...complete))).toBe(false);
    }
    // 'b' may have had the same id.
    expect(repeats(['id'], { id: 7, n: 1 }, { n: 1 }, options('a'))).toBe(true);
    expect(repeats(['id'], { id: 7, n: 1 }, { n: 1 }, options('a', 'b'))).toBe(false);
  });

  it('is ignored when it does not name an argument in every entry', () => {
    for (const identity of [[], [''], ['.'], [' '], ['order', ''], [null], 'order', null, {}]) {
      for (const same of [recovers, repeats]) {
        expect(same(identity, { order: 7, n: 1 }, { order: 7, n: 2 })).toBe(false);
        expect(same(identity, { order: 7, n: 1 }, { order: 7, n: 1 })).toBe(true);
      }
    }
  });

  it('does not throw on input it cannot compare', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['order'] = cyclic;
    const deep = `{"order":${'['.repeat(50_000)}${']'.repeat(50_000)}}`;
    for (const input of [cyclic, deep]) {
      expect(() => recovers(['order'], input, input)).not.toThrow();
      expect(() => repeats(['order'], input, input)).not.toThrow();
    }
  });

  it('does not change how claims are matched', () => {
    const receipts = [call('a', { order: 7, amount: 50 }), call('b', { order: 7, amount: 20 })];
    const claims = [20, 30].map((amount) => ({ tool: 'refund', input: { order: 7, amount } }));
    const verdict = check(['order'], receipts, {}, { claims });
    expect(verdict.claims).toMatchObject([{ status: 'verified', receiptId: 'b' }, { status: 'failed' }]);
    expect(verdict.claims).toEqual(check(undefined, receipts, {}, { claims }).claims);
  });

  it('decides the verdict through the same options', () => {
    const corrected = [call('a', { order: 7, n: 1 }, FAILED), call('b', { order: 7, n: 2 })];
    expect(check(['order'], corrected).ok).toBe(false);
    expect(check(['order'], corrected, { allowRecoveredCalls: true }).ok).toBe(true);
    const twice = [...corrected, call('c', { order: 7, n: 3 })];
    const verdict = check(['order'], twice, { allowRecoveredCalls: true, failOnRepeatedCalls: true });
    expect(verdict.ok).toBe(false);
    expect(ids(verdict.repeatedCalls)).toEqual(['c']);
  });

  it('also applies in confirm', async () => {
    const input = {
      claims: [],
      receipts: [call('a', { order: 7, n: 1 }, FAILED), call('b', { order: 7, n: 2 }, 'done')],
      rules: [{ tool: 'refund', identity: ['order'] }],
    };
    const recovered = async (result: 'confirmed' | 'unknown') =>
      ids((await confirm(input, { refund: () => ({ result }) })).recoveredCalls);
    expect(await recovered('confirmed')).toEqual(['a']);
    expect(await recovered('unknown')).toEqual([]);
  });
});
