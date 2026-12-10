import { describe, expect, it } from 'vitest';
import { evaluateReceipt, getPath, type Receipt, type SuccessRule } from '../src/index.js';

const call = (output: unknown, extra: Partial<Receipt> = {}): Receipt => ({ id: 'r', tool: 'Stripe Refund', output, ...extra });
const outcome = (output: unknown, rule?: SuccessRule) => evaluateReceipt(call(output), rule).outcome;

describe('4.2 step 1: error', () => {
  it('fails when error is set, even if the output says success', () => {
    const result = evaluateReceipt(call({ success: true }, { error: 'timeout' }));
    expect(result).toEqual({ outcome: 'failure', reason: 'Stripe Refund reported an error: timeout.' });
  });
  it('fails on error even when a rule would pass', () => {
    expect(evaluateReceipt(call({ id: 1 }, { error: 'boom' }), { kind: 'pathExists', path: 'id' }).outcome).toBe('failure');
  });
  it('ignores an empty error string', () => {
    expect(evaluateReceipt(call({ success: true }, { error: '' })).outcome).toBe('success');
  });
});

describe('4.2 step 2: success rules', () => {
  it('pathEquals', () => {
    const rule: SuccessRule = { kind: 'pathEquals', path: 'data.status', value: 'succeeded' };
    expect(outcome({ data: { status: 'succeeded' } }, rule)).toBe('success');
    expect(outcome({ data: { status: 'pending' } }, rule)).toBe('failure');
    expect(outcome({ data: {} }, rule)).toBe('failure');
    expect(outcome({ a: { b: [1, 2] } }, { kind: 'pathEquals', path: 'a', value: { b: [1, 2] } })).toBe('success');
  });
  it('pathExists treats null as missing', () => {
    const rule: SuccessRule = { kind: 'pathExists', path: 'sid' };
    expect(outcome({ sid: 'SM1' }, rule)).toBe('success');
    expect(outcome({ sid: null }, rule)).toBe('failure');
    expect(outcome({}, rule)).toBe('failure');
  });
  it('pathAbsent', () => {
    const rule: SuccessRule = { kind: 'pathAbsent', path: 'error' };
    expect(outcome({ id: 1 }, rule)).toBe('success');
    expect(outcome({ error: null }, rule)).toBe('success');
    expect(outcome({ error: 'nope' }, rule)).toBe('failure');
  });
  it('takes precedence over heuristics', () => {
    expect(outcome({ success: false, sid: 'SM1' }, { kind: 'pathExists', path: 'sid' })).toBe('success');
    expect(outcome({ success: true }, { kind: 'pathExists', path: 'sid' })).toBe('failure');
  });
  it('applies to JSON strings and to arrays', () => {
    expect(outcome('{"sid":"SM1"}', { kind: 'pathExists', path: 'sid' })).toBe('success');
    expect(outcome([{ id: 5 }], { kind: 'pathEquals', path: '[0].id', value: 5 })).toBe('success');
    expect(outcome([{ id: 5 }], { kind: 'pathEquals', path: '0.id', value: 5 })).toBe('success');
  });
  it('is undetermined when the output has no structure to check', () => {
    for (const rule of [
      { kind: 'pathExists', path: 'sid' },
      { kind: 'pathAbsent', path: 'error' },
      { kind: 'pathEquals', path: 'ok', value: true },
    ] satisfies SuccessRule[]) {
      expect(outcome('done', rule)).toBe('undetermined');
      expect(outcome(undefined, rule)).toBe('undetermined');
      expect(outcome('{broken', rule)).toBe('undetermined');
    }
  });
  it('explains failures in plain language', () => {
    expect(evaluateReceipt(call({}), { kind: 'pathExists', path: 'sid' }).reason).toBe('Stripe Refund did not return sid.');
    expect(evaluateReceipt(call({ sid: 'SM1' }), { kind: 'pathExists', path: 'sid' }).reason).toBe('Stripe Refund returned sid.');
  });
});

describe('4.2 step 3: default heuristics', () => {
  it.each([
    [{ success: false }, 'Stripe Refund responded with success: false.'],
    [{ ok: false }, 'Stripe Refund responded with ok: false.'],
    [{ error: 'invalid_currency' }, 'Stripe Refund responded with an error: invalid_currency.'],
    [{ error: { code: 400 } }, 'Stripe Refund responded with an error: {"code":400}.'],
    [{ errors: ['a'] }, 'Stripe Refund responded with errors: ["a"].'],
    [{ status: 'error' }, 'Stripe Refund responded with status: error.'],
    [{ status: 'Failed' }, 'Stripe Refund responded with status: Failed.'],
    [{ status: 'failure' }, 'Stripe Refund responded with status: failure.'],
    [{ success: true, error: 'late failure' }, 'Stripe Refund responded with an error: late failure.'],
    ['{"success":false,"error":"invalid_currency"}', 'Stripe Refund responded with success: false.'],
  ])('failure: %j', (output, reason) => {
    expect(evaluateReceipt(call(output))).toEqual({ outcome: 'failure', reason });
  });

  it.each([[{ success: true }], [{ ok: true }], [{ ok: true, error: null, errors: [] }], [{ success: true, error: '' }], ['{"ok":true}']])(
    'success: %j',
    (output) => {
      expect(outcome(output)).toBe('success');
    },
  );

  it.each([
    [{ id: 're_1' }],
    [{ status: 'pending' }],
    [{ status: 200 }],
    [{ success: 'false' }],
    [{ ok: 0 }],
    [{ error: null }],
    [{ error: '' }],
    [{ errors: [] }],
    [{ error: {} }],
    [{ data: { success: false } }],
    [[{ success: false }]],
    ['done'],
    ['Error: something'],
    ['{not json'],
    [''],
    [null],
    [undefined],
    [42],
    [true],
  ])('undetermined, never failure: %j', (output) => {
    expect(outcome(output)).toBe('undetermined');
  });

  it('never throws on hostile output', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['error'] = cyclic;
    const throwing = new Proxy({}, { get() { throw new Error('nope'); } });
    expect(() => evaluateReceipt(call(cyclic))).not.toThrow();
    expect(evaluateReceipt(call(throwing)).outcome).toBe('undetermined');
    expect(outcome(JSON.parse('{"__proto__":{"success":true}}'))).toBe('undetermined');
  });

  it('keeps long values short in reasons', () => {
    expect(evaluateReceipt(call({ error: 'x'.repeat(500) })).reason.length).toBeLessThan(140);
  });
});

describe('getPath', () => {
  it('reads nested keys and indexes, and does not read inherited keys', () => {
    expect(getPath({ a: [{ b: 1 }] }, 'a[0].b')).toBe(1);
    expect(getPath({ a: 1 }, 'a.b.c')).toBeUndefined();
    expect(getPath({}, 'toString')).toBeUndefined();
  });
});
