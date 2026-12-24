import { describe, expect, it } from 'vitest';
import { summarize, verify, type Claim, type Receipt, type VerifyOptions } from '../src/index.js';

const call = (id: string, input?: unknown, output: unknown = { success: true }): Receipt => ({
  id,
  tool: 'refund',
  output,
  ...(input === undefined ? {} : { input }),
});
const claim = (input?: unknown, receiptId?: string): Claim => ({
  tool: 'refund',
  ...(input === undefined ? {} : { input: input as Record<string, unknown> }),
  ...(receiptId === undefined ? {} : { receiptId }),
});
const FAILED = { success: false };

const check = (claims: Claim[], receipts: Receipt[], options: VerifyOptions = {}) => verify({ claims, receipts, options });
const one = (claimed: unknown, recorded: unknown) => check([claim(claimed)], [call('a', recorded)]).claims[0];

describe('claimed arguments', () => {
  it('fails a refund of the wrong amount and names both values', () => {
    const verdict = check([claim({ amount: 20 })], [call('a', { amount: 50, currency: 'usd' })]);
    expect(verdict.ok).toBe(false);
    expect(verdict.claims[0]).toMatchObject({
      status: 'failed',
      evidence: 'called',
      receiptId: 'a',
      reason: 'refund was called with amount: 50, but the claim says amount: 20.',
    });
    expect(verdict.unclaimedEffects.map((r) => r.id)).toEqual(['a']);
  });

  it('names an argument the call does not have', () => {
    expect(one({ to: { city: 'Oslo' } }, { to: {} })?.reason).toBe(
      'refund was called without to.city, but the claim says to.city: "Oslo".',
    );
  });

  it.each([
    ['a subset', { amount: 20 }, { amount: 20, currency: 'usd' }],
    ['a nested subset', { to: { zip: 1 } }, { to: { city: 'Oslo', zip: 1 } }],
    ['another key order', { a: 1, b: { c: 1, d: 2 } }, { b: { d: 2, c: 1 }, a: 1 }],
    ['a JSON string', { amount: 20 }, '{"amount":20}'],
    ['number and decimal string', { amount: 20, tax: '-1.5' }, { amount: '20', tax: -1.5 }],
    ['equal arrays', { ids: [1, { a: 2 }] }, { ids: ['1', { a: 2 }] }],
    ['null for null', { note: null }, { note: null }],
    ['an undefined value, which claims nothing', { amount: 20, note: undefined }, { amount: 20 }],
    ['empty input, which claims nothing', {}, { amount: 20 }],
    ['null input, which claims nothing', null, { amount: 20 }],
    ['dates', { at: new Date(0) }, { at: '1970-01-01T00:00:00.000Z' }],
  ])('verifies %s', (_, claimed, recorded) => {
    expect(one(claimed, recorded)).toMatchObject({ status: 'verified', evidence: 'accepted' });
  });

  it.each([
    ['other case', { c: 'USD' }, { c: 'usd' }],
    ['extra space', { c: 'a' }, { c: 'a ' }],
    ['null for a missing key', { note: null }, {}],
    ['null for zero', { n: null }, { n: 0 }],
    ['a padded number string', { n: 20 }, { n: '20.0' }],
    ['a boolean for its text', { b: true }, { b: 'true' }],
    ['a shorter array', { ids: [1] }, { ids: [1, 2] }],
    ['a larger object inside an array', { ids: [{ a: 1 }] }, { ids: [{ a: 1, b: 2 }] }],
    ['reordered array', { ids: [1, 2] }, { ids: [2, 1] }],
    ['an object for a scalar', { to: { a: 1 } }, { to: 'a' }],
    ['a key only on the prototype', { toString: 'x' }, {}],
    ['other dates', { at: new Date(0) }, { at: new Date(1) }],
  ])('fails %s', (_, claimed, recorded) => {
    expect(one(claimed, recorded)).toMatchObject({ status: 'failed', evidence: 'called' });
  });

  it('leaves the claim unverified when the input was not recorded', () => {
    for (const recorded of [undefined, null, '', 'plain text', [1]]) {
      expect(one({ amount: 20 }, recorded)).toMatchObject({
        status: 'unverified',
        evidence: 'called',
        reason: 'refund was called, but the claimed arguments could not be checked: its arguments were not recorded.',
      });
    }
  });

  it('still fails a claim whose only call failed, recorded input or not', () => {
    expect(check([claim({ amount: 20 })], [call('a', undefined, FAILED)]).claims[0]).toMatchObject({
      status: 'failed',
      reason: 'refund responded with success: false.',
    });
  });

  it('never throws on cyclic, odd or very deep input, and never verifies it', () => {
    const cyclic: Record<string, unknown> = { amount: 20 };
    cyclic['self'] = cyclic;
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 100_000; i++) deep = { deep };
    const text = `${'{"a":'.repeat(4000)}1${'}'.repeat(4000)}`;
    const throwing = { get amount(): number { throw new Error('no'); } };
    for (const odd of [cyclic, deep, throwing, { n: 1n }, 'text', 5, [1], () => 1]) {
      expect(one(odd, { amount: 20 })?.status).toBe('unverified');
      expect(one({ amount: 20 }, odd)?.status).toBe('unverified');
      expect(() => check([claim(odd)], [call('a', odd), call('b', odd)])).not.toThrow();
    }
    expect(() => check([claim(text)], [call('a', text), call('b', text)])).not.toThrow();
  });

  it('does not fail a claim over an argument the record leaves out', () => {
    const options = { unrecordedArguments: ['id'] };
    const status = (claimed: unknown, recorded: unknown) =>
      check([claim(claimed)], [call('a', recorded)], options).claims[0]?.status;
    expect(status({ id: 7, amount: 20 }, { amount: 20 })).toBe('unverified');
    expect(status({ id: 7, amount: 20 }, { amount: 50 })).toBe('failed');
    expect(status({ id: 7 }, { id: 7 })).toBe('verified');
    expect(status({ id: 7 }, { id: 8 })).toBe('failed');
    expect(status({ to: { id: 7 } }, { to: {} })).toBe('failed');
  });

  it('judges a complete receipt in full, next to one that may leave arguments out', () => {
    const options = { unrecordedArguments: ['id'], completeReceipts: ['full'] };
    const result = (receipts: Receipt[]) => check([claim({ id: 7, amount: 20 })], receipts, options).claims[0];
    const lacksId = call('full', { amount: 20 });
    expect(result([lacksId])).toMatchObject({
      status: 'failed',
      reason: 'refund was called without id, but the claim says id: 7.',
    });
    const partial = call('part', { amount: 20 });
    const hasId = call('full', { id: 7, amount: 20 });
    for (const [other, expected] of [
      [lacksId, { status: 'unverified', receiptId: 'part' }],
      [hasId, { status: 'verified', receiptId: 'full' }],
    ] as const) {
      expect(result([partial, other])).toMatchObject(expected);
      expect(result([other, partial])).toMatchObject(expected);
    }
  });

  it('lists a repeat unless the records show a difference', () => {
    const repeats = (first: unknown, second: unknown, completeReceipts: string[]) =>
      check([], [call('a', first), call('b', second)], { unrecordedArguments: ['id'], completeReceipts }).repeatedCalls.length;
    const full = { id: 7, amount: 20 };
    const partial = { amount: 20 };
    // 'b' may have had the same id.
    expect(repeats(full, partial, ['a'])).toBe(1);
    expect(repeats(partial, full, ['b'])).toBe(1);
    expect(repeats(partial, partial, [])).toBe(1);
    expect(repeats(full, { amount: 50 }, ['a'])).toBe(0);
    expect(repeats(full, { id: 8, amount: 20 }, ['a'])).toBe(0);
    // Both are known in full, so one really had no id.
    expect(repeats(full, partial, ['a', 'b'])).toBe(0);
    expect(repeats(full, partial, [])).toBe(0);
  });
});

describe('matching claims with arguments', () => {
  /** Result per claim, checked to be the same for every order of claims and receipts. */
  const inAnyOrder = (claims: Claim[], receipts: Receipt[]): Array<string | undefined> => {
    const outcome = (cs: Claim[], rs: Receipt[]) => {
      const results = check(cs, rs).claims;
      return claims.map((c) => results.find((r) => r.claim === c)).map((r) => `${r?.status} ${r?.receiptId}`);
    };
    const expected = outcome(claims, receipts);
    expect(outcome([...claims].reverse(), receipts)).toEqual(expected);
    expect(outcome(claims, [...receipts].reverse())).toEqual(expected);
    expect(outcome([...claims].reverse(), [...receipts].reverse())).toEqual(expected);
    return expected;
  };

  it('does not lose its call to a claim without arguments', () => {
    expect(inAnyOrder([claim(), claim({ amount: 20 })], [call('a', { amount: 20 }), call('b', { amount: 50 })])).toEqual([
      'verified b',
      'verified a',
    ]);
  });

  it('does not lose its call to a less specific claim', () => {
    const claims = [claim({ amount: 20 }), claim({ amount: 20, currency: 'usd' })];
    expect(inAnyOrder(claims, [call('a', { amount: 20, currency: 'usd' }), call('b', { amount: 20, currency: 'eur' })])).toEqual([
      'verified b',
      'verified a',
    ]);
    expect(inAnyOrder(claims, [call('a', { amount: 20, currency: 'usd' })])[1]).toBe('verified a');
  });

  it('finds the pairing that supports every claim when they are equally specific', () => {
    expect(inAnyOrder([claim({ a: 1 }), claim({ b: 2 })], [call('x', { a: 1, b: 2 }), call('y', { a: 1 })])).toEqual([
      'verified y',
      'verified x',
    ]);
  });

  it('prefers a call that succeeded over one that failed or was not recorded', () => {
    const receipts = [call('a', { amount: 20 }, FAILED), call('b'), call('c', { amount: 20 }, 'done'), call('d', { amount: 20 })];
    const claims = [1, 2, 3, 4].map(() => claim({ amount: 20 }));
    expect(check(claims, receipts).claims.map((c) => [c.receiptId, c.status])).toEqual([
      ['d', 'verified'],
      ['c', 'unverified'],
      ['b', 'unverified'],
      ['a', 'failed'],
    ]);
  });

  it('supports only one of two claims with one matching call', () => {
    const verdict = check([claim({ amount: 20 }), claim({ amount: 20 })], [call('a', { amount: 20 }), call('b', { amount: 5 })]);
    expect(verdict.claims.map((c) => [c.status, c.evidence])).toEqual([
      ['verified', 'accepted'],
      ['failed', 'none'],
    ]);
    expect(verdict.claims[1]?.reason).toBe(
      'Only 1 call to refund with the claimed arguments was made in this run, and it already supports another claim.',
    );
  });

  it('reports the closest call that supports no other claim', () => {
    const verdict = check(
      [claim({ amount: 20, to: 'x' }), claim({ amount: 30, to: 'x' })],
      [call('a', { amount: 20, to: 'x' }), call('b', { amount: 1, to: 'y' }), call('c', { amount: 50, to: 'x' })],
    );
    expect(verdict.claims.map((c) => [c.status, c.receiptId])).toEqual([['verified', 'a'], ['failed', 'c']]);
  });

  it('checks the arguments of an explicitly linked call, and frees it when they differ', () => {
    const receipts = [call('a', { amount: 50 }), call('b', { amount: 20 })];
    expect(check([claim({ amount: 20 }, 'a'), claim({ amount: 50 })], receipts).claims.map((c) => [c.status, c.receiptId])).toEqual([
      ['failed', 'a'],
      ['verified', 'a'],
    ]);
    expect(check([claim({ amount: 20 }, 'b')], receipts).claims[0]?.status).toBe('verified');
    expect(check([claim({ amount: 20 }, 'a')], [call('a')]).claims[0]?.status).toBe('unverified');
    expect(check([claim(undefined, 'a'), claim({ amount: 50 }, 'a')], receipts).claims.map((c) => c.status)).toEqual([
      'failed',
      'verified',
    ]);
  });

  it('says so when the tool was never called', () => {
    expect(check([claim({ amount: 20 })], []).claims[0]).toMatchObject({
      evidence: 'none',
      reason: 'No call to refund was made in this run.',
    });
  });
});

describe('repeated calls', () => {
  const repeated = (receipts: Receipt[]): string[] => check([], receipts).repeatedCalls.map((r) => r.id);

  it('reports every later call with the same tool and input', () => {
    const other = { ...call('d', { amount: 20 }), tool: 'charge' };
    expect(repeated([call('a', { amount: 20, to: 'x' }), call('b', '{"to":"x","amount":20}'), call('c', { amount: 21, to: 'x' }), other])).toEqual(['b']);
    expect(repeated([call('a', { n: 1 }), { ...call('b', { n: 1 }), tool: 'Refund' }, call('c', { n: 1 })])).toEqual(['b', 'c']);
    expect(repeated([call('a', {}), call('b', {})])).toEqual(['b']);
  });

  it('compares the whole input, not a subset', () => {
    expect(repeated([call('a', { n: 1 }), call('b', { n: 1, m: null }), call('c', {})])).toEqual([]);
  });

  it('allows a retry after a failure, but not after an unknown result', () => {
    expect(repeated([call('a', { n: 1 }, FAILED), call('b', { n: 1 })])).toEqual([]);
    expect(repeated([call('a', { n: 1 }, FAILED), call('b', { n: 1 }), call('c', { n: 1 })])).toEqual(['c']);
    expect(repeated([call('a', { n: 1 }, 'done'), call('b', { n: 1 }, FAILED)])).toEqual(['b']);
  });

  it('skips calls without a recorded input, and read tools', () => {
    expect(repeated([call('a'), call('b'), call('c', null), call('d', ''), call('e', '')])).toEqual([]);
    const receipts = [call('a', { n: 1 }), call('b', { n: 1 })];
    expect(verify({ claims: [], receipts, rules: [{ tool: 'refund', effect: 'read' }] }).repeatedCalls).toEqual([]);
  });

  it('fails the verdict only when asked, and is named in the summary', () => {
    const receipts = [call('a', { n: 1 }), call('b', { n: 1 })];
    expect(summarize(check([], receipts))).toBe('Verified: repeated calls: refund.');
    expect(summarize(check([], receipts, { failOnRepeatedCalls: true }))).toBe('Not verified: repeated calls: refund.');
    expect(check([], receipts.slice(1), { failOnRepeatedCalls: true }).ok).toBe(true);
  });
});
