import { describe, expect, it } from 'vitest';
import { evaluateReceipt, verify, type Receipt } from '../src/index.js';

// JSON.parse reads both as 1234567890123456800.
const A = '1234567890123456789';
const B = '1234567890123456788';
const FAILED = { success: false };
const call = (id: string, input: unknown, output: unknown = { success: true }): Receipt => ({ id, tool: 'refund', input, output });
const claimed = (claim: string, recorded: string) =>
  verify({
    claims: [{ tool: 'refund', input: JSON.parse(claim) as Record<string, unknown> }],
    receipts: [call('a', recorded)],
  }).claims[0];

describe('numbers too large to be exact', () => {
  it('leave a claim that names them unverified, also when nested or given as text', () => {
    expect(claimed(`{"id":${A}}`, `{"id":${B}}`)).toMatchObject({
      status: 'unverified',
      reason: 'refund was called, but the claimed arguments could not be checked: numbers this large are not exact in id.',
    });
    for (const [claim, recorded] of [
      [`{"id":${A}}`, `{"id":${A}}`],
      [`{"id":"${A}"}`, `{"id":${B}}`],
      [`{"id":${A}}`, `{"id":"${B}"}`],
      [`{"to":{"ids":[1,-${A}]}}`, `{"to":{"ids":[1,-${B}]}}`],
    ] as const) {
      expect(claimed(claim, recorded)?.status).toBe('unverified');
    }
  });

  it('still fail a claim when a difference shows', () => {
    expect(claimed(`{"id":${A}}`, '{"id":1234567890123999999}')?.status).toBe('failed');
    expect(claimed(`{"id":${A}}`, '{"id":7}')?.status).toBe('failed');
    expect(claimed(`{"id":${A},"n":1}`, `{"id":${A},"n":2}`)).toMatchObject({
      status: 'failed',
      reason: 'refund was called with n: 2, but the claim says n: 1.',
    });
  });

  it('do not matter when they are text on both sides, not claimed, or within the safe range', () => {
    expect(claimed(`{"id":"${A}"}`, `{"id":"${A}"}`)?.status).toBe('verified');
    expect(claimed(`{"id":"${A}"}`, `{"id":"${B}"}`)?.status).toBe('failed');
    expect(claimed('{"n":1}', `{"id":${A},"n":1}`)?.status).toBe('verified');
    expect(claimed(`{"id":${Number.MAX_SAFE_INTEGER}}`, `{"id":"${Number.MAX_SAFE_INTEGER}"}`)?.status).toBe('verified');
  });

  it.each([undefined, ['id']])('never recover a call, and are listed as a possible repeat (identity %j)', (identity) => {
    const rules = [{ tool: 'refund', ...(identity && { identity }) }];
    const run = (first: string, second: string, output?: unknown) =>
      verify({ claims: [], rules, receipts: [call('a', `{"id":${first}}`, output), call('b', `{"id":${second}}`)] });
    for (const second of [A, B, `"${B}"`]) {
      expect(run(A, second, FAILED).recoveredCalls).toEqual([]);
      expect(run(A, second).repeatedCalls).toMatchObject([{ id: 'b' }]);
    }
    expect(run(A, '1234567890123999999').repeatedCalls).toEqual([]);
    expect(run(`"${A}"`, `"${A}"`, FAILED).recoveredCalls).toMatchObject([{ id: 'a' }]);
  });

  it('do not matter for identity when it does not list them', () => {
    const receipts = [call('a', `{"order":1,"id":${A}}`, FAILED), call('b', `{"order":1,"id":${B}}`)];
    expect(verify({ claims: [], receipts, rules: [{ tool: 'refund', identity: ['order'] }] }).recoveredCalls).toHaveLength(1);
  });

  it('do not meet a pathEquals rule', () => {
    const outcome = (output: string, value: string) =>
      evaluateReceipt(call('a', {}, output), { kind: 'pathEquals', path: 'id', value: JSON.parse(value) }).outcome;
    expect(outcome(`{"id":${B}}`, A)).toBe('undetermined');
    expect(outcome(`{"id":[${B}]}`, `[${A}]`)).toBe('undetermined');
    expect(outcome('{"id":7}', A)).toBe('failure');
  });
});
