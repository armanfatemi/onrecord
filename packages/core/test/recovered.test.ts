import { describe, expect, it } from 'vitest';
import { confirm, summarize, verify, type Probe, type Receipt, type VerifyInput } from '../src/index.js';

const FAILED = { success: false };
const call = (id: string, input?: unknown, output: unknown = { success: true }): Receipt => ({ id, tool: 'refund', input, output });
const A = { order: 'A', amount: 20 };
const B = { order: 'B', amount: 20 };

const allow = { allowRecoveredCalls: true };
const check = (receipts: Receipt[], over: Partial<VerifyInput> = {}) => verify({ claims: [], receipts, ...over });
const recovered = (receipts: Receipt[], over: Partial<VerifyInput> = {}): string[] =>
  check(receipts, over).recoveredCalls.map((r) => r.id);

describe('which failed calls are recovered', () => {
  it('those followed by a successful call with the same tool and input', () => {
    expect(recovered([call('a', A, FAILED), call('b', A)])).toEqual(['a']);
    expect(recovered([call('a', A, FAILED), call('b', '{"amount":"20","order":"A"}')])).toEqual(['a']);
    expect(recovered([call('a', A, FAILED), { ...call('b', A), tool: 'Refund' }])).toEqual(['a']);
    expect(recovered([{ ...call('a', A), error: 'timeout' }, call('b', A)])).toEqual(['a']);
    expect(recovered([call('a', {}, FAILED), call('b', {})])).toEqual(['a']);
  });

  it('every earlier attempt at the action, but not a later one', () => {
    expect(recovered([call('a', A, FAILED), call('b', A, FAILED), call('c', A), call('d', A, FAILED)])).toEqual(['a', 'b']);
  });

  it('not when the input differs, even by a likely correction', () => {
    expect(recovered([call('a', A, FAILED), call('b', B)])).toEqual([]);
    expect(recovered([call('a', { query: '20 usdd' }, FAILED), call('b', { query: '20 usd' })])).toEqual([]);
    expect(recovered([call('a', { order: 'A' }, FAILED), call('b', { order: 'A', amount: 5 })])).toEqual([]);
  });

  it('not by another tool, or by a call whose success is unknown', () => {
    expect(recovered([call('a', A, FAILED), { ...call('b', A), tool: 'charge' }])).toEqual([]);
    expect(recovered([call('a', A, FAILED), call('b', A, 'done')])).toEqual([]);
  });

  it('not when an input was not recorded', () => {
    for (const none of [undefined, null, '']) {
      expect(recovered([call('a', none, FAILED), call('b', none)])).toEqual([]);
      expect(recovered([call('a', none, FAILED), call('b', A)])).toEqual([]);
      expect(recovered([call('a', A, FAILED), call('b', none)])).toEqual([]);
    }
  });

  it('not when the record may leave out an argument that differs', () => {
    const receipts = [call('a', A, FAILED), call('b', A)];
    const over = (completeReceipts: string[]) => ({ options: { unrecordedArguments: ['id'], completeReceipts } });
    expect(recovered(receipts, over([]))).toEqual([]);
    expect(recovered(receipts, over(['a']))).toEqual([]);
    expect(recovered(receipts, over(['b']))).toEqual([]);
    expect(recovered(receipts, over(['a', 'b']))).toEqual(['a']);
    const withId = [call('a', { id: 1, ...A }, FAILED), call('b', { id: 1, ...A })];
    expect(recovered(withId, over([]))).toEqual(['a']);
  });

  it('not calls to read tools', () => {
    const verdict = check([call('a', A, FAILED), call('b', A)], { rules: [{ tool: 'refund', effect: 'read' }] });
    expect(verdict).toMatchObject({ ok: true, failedCalls: [], recoveredCalls: [] });
  });

  it('does not throw on input it cannot compare', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    const deep = '['.repeat(50_000) + ']'.repeat(50_000);
    for (const input of [cyclic, deep]) expect(() => recovered([call('a', input, FAILED), call('b', input)])).not.toThrow();
  });
});

describe('the verdict', () => {
  const retried = [call('a', A, FAILED), call('b', A)];

  it('fails by default, and lists the call in both lists', () => {
    const verdict = check(retried);
    expect(verdict.ok).toBe(false);
    expect(verdict.failedCalls).toEqual([retried[0]]);
    expect(verdict.recoveredCalls).toEqual([retried[0]]);
  });

  it('passes with allowRecoveredCalls, with the same lists', () => {
    expect(check(retried, { options: allow })).toEqual({ ...check(retried), ok: true });
  });

  it('still fails when another action failed for good', () => {
    const verdict = check([call('a', A, FAILED), call('b', B, FAILED), call('c', A)], { options: allow });
    expect(verdict.ok).toBe(false);
    expect(verdict.recoveredCalls.map((r) => r.id)).toEqual(['a']);
  });

  it('judges a receipt that is listed twice once per listing', () => {
    const failed = call('a', A, FAILED);
    expect(check([failed, call('b', A), failed], { options: allow })).toMatchObject({ ok: false, recoveredCalls: [failed] });
  });

  it('gives a claim the successful call, and fails a second claim', () => {
    const claim = { tool: 'refund', input: A };
    const one = check(retried, { claims: [claim], options: allow });
    expect(one).toMatchObject({ ok: true, claims: [{ status: 'verified', receiptId: 'b' }] });
    const two = check(retried, { claims: [claim, claim], options: allow });
    expect(two).toMatchObject({ ok: false, claims: [{ status: 'verified' }, { status: 'failed', receiptId: 'a' }] });
  });

  it('fails a claim that points to the failed call', () => {
    const verdict = check(retried, { claims: [{ tool: 'refund', receiptId: 'a' }], options: allow });
    expect(verdict).toMatchObject({ ok: false, claims: [{ status: 'failed' }], recoveredCalls: [{ id: 'a' }] });
  });

  it('leaves required tools and repeated calls as they were', () => {
    const over = { requiredTools: ['refund'], options: { ...allow, failOnRepeatedCalls: true } };
    expect(check(retried, over)).toMatchObject({ ok: true, missingRequired: [], repeatedCalls: [] });
    expect(check([...retried, call('c', A)], over)).toMatchObject({ ok: false, repeatedCalls: [{ id: 'c' }] });
  });
});

describe('confirm', () => {
  const byId =
    (answers: Record<string, 'confirmed' | 'absent' | 'unknown'>): Probe =>
    (receipt) => ({ result: answers[receipt.id] ?? 'unknown' });
  const run = (receipts: Receipt[], answers: Parameters<typeof byId>[0]) =>
    confirm({ claims: [], receipts, options: allow }, { refund: byId(answers) });

  it('needs the probe to find the effect of the retry', async () => {
    const receipts = [call('a', A, FAILED), call('b', A, 'done')];
    expect(await run(receipts, { b: 'confirmed' })).toMatchObject({ ok: true, recoveredCalls: [{ id: 'a' }] });
    expect(await run(receipts, { b: 'absent' })).toMatchObject({ ok: false, recoveredCalls: [] });
    expect(await run(receipts, { b: 'unknown' })).toMatchObject({ ok: false, recoveredCalls: [] });
  });

  it('never recovers a call whose probe answered absent: its effect may be there and differ', async () => {
    const verdict = await run([call('a', A), call('b', A)], { a: 'absent', b: 'confirmed' });
    expect(verdict).toMatchObject({ ok: false, failedCalls: [{ id: 'a' }], recoveredCalls: [] });
  });
});

describe('summarize', () => {
  const retried = [call('a', A, FAILED), call('b', A)];

  it('says that a retry succeeded, whether that is allowed or not', () => {
    expect(summarize(check(retried))).toBe('Not verified: failed calls: refund (a retry succeeded).');
    expect(summarize(check(retried, { options: allow }))).toBe('Verified: failed calls: refund (a retry succeeded).');
  });

  it('marks only the calls that were recovered', () => {
    const sms = { ...call('s', B, FAILED), tool: 'send_sms' };
    expect(summarize(check([sms, ...retried]))).toBe('Not verified: failed calls: send_sms, refund (a retry succeeded).');
    // Also when the verdict was saved and read back.
    const saved = JSON.parse(JSON.stringify(check([...retried, sms]))) as ReturnType<typeof verify>;
    expect(summarize(saved)).toBe('Not verified: failed calls: refund (a retry succeeded), send_sms.');
  });
});
