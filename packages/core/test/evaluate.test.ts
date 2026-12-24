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
  it('pathAbsent is undetermined when the path cannot show what the output holds', () => {
    const absent = (output: unknown, path = 'error_code') => outcome(output, { kind: 'pathAbsent', path });
    const mcp = (text: string, extra = {}) => ({ content: [{ type: 'text', text }], ...extra });
    for (const output of [[{ error_code: 30003 }], [{ id: 1 }], [], mcp('{"error_code":5}', { isError: true }), mcp('done'), { content: [] }]) {
      expect(absent(output)).toBe('undetermined');
      expect(absent(JSON.stringify(output))).toBe('undetermined');
    }
    expect(absent(mcp('{"error_code":5}'), 'content[0].error_code')).toBe('undetermined');
    expect(absent({ items: [{ error_code: 5 }] }, 'items.error_code')).toBe('undetermined');
    expect(absent({ error: 'boom' }, 'error.code')).toBe('undetermined');
    expect(absent(['error 5'], '[0].error_code')).toBe('undetermined');
  });
  it('pathAbsent still decides when the path fits the output', () => {
    const absent = (output: unknown, path: string) => outcome(output, { kind: 'pathAbsent', path });
    expect(absent([{ id: 1 }], '[0].error_code')).toBe('success');
    expect(absent([{ error_code: 1 }], '[0].error_code')).toBe('failure');
    expect(absent([], '[0]')).toBe('success');
    expect(absent({ data: null }, 'data.error_code')).toBe('success');
    expect(absent({}, 'data.error_code')).toBe('success');
    expect(absent({ content: 'text' }, 'error_code')).toBe('success');
    const mcp = { content: [], structuredContent: { id: 1 } };
    expect(absent(mcp, 'structuredContent.error_code')).toBe('success');
    expect(absent({ content: [] }, 'structuredContent.error_code')).toBe('undetermined');
    expect(absent(mcp, 'isError')).toBe('success');
    expect(absent({ ...mcp, isError: true }, 'isError')).toBe('failure');
  });
  it('is never met by a path that names no field', () => {
    for (const path of ['.', '', ' ', '..', ' . ', undefined as unknown as string]) {
      for (const output of [{ success: false }, { success: true }, [1]]) {
        expect(outcome(output, { kind: 'pathExists', path })).toBe('undetermined');
        expect(outcome(output, { kind: 'pathAbsent', path })).toBe('undetermined');
        expect(outcome(output, { kind: 'pathEquals', path, value: output })).toBe('undetermined');
      }
    }
    expect(evaluateReceipt(call({}), { kind: 'pathExists', path: '.' }).reason).toBe(
      'Stripe Refund was called, but its success rule names no field to check.',
    );
  });
  it('does not know a rule of another kind', () => {
    expect(outcome({ id: 1 }, { kind: 'exists', path: 'id' } as unknown as SuccessRule)).toBe('undetermined');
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
    [{ content: [{ type: 'text', text: 'No such order' }], isError: true }, 'Stripe Refund responded with isError: true.'],
    [{ success: true, error: new Error('boom') }, 'Stripe Refund responded with an error: boom.'],
    [{ success: true, error: new TypeError() }, 'Stripe Refund responded with an error: TypeError.'],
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
    [{ error: Object.create(null) as unknown }],
    [{ content: [{ type: 'text', text: 'done' }] }],
    [{ content: [{ type: 'text', text: 'done' }], isError: false }],
    [{ content: 'text', isError: true }],
    [{ isError: true }],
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
