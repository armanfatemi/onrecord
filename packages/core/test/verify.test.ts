import { describe, expect, it } from 'vitest';
import { normalizeToolName, summarize, verify, type Receipt, type ToolRule } from '../src/index.js';

const good = (id: string, tool: string): Receipt => ({ id, tool, output: { success: true } });
const bad = (id: string, tool: string): Receipt => ({ id, tool, output: { success: false } });
const vague = (id: string, tool: string): Receipt => ({ id, tool, output: 'done' });

describe('4.3 matching', () => {
  it('normalizes tool names: case, spaces, underscores, hyphens', () => {
    expect(normalizeToolName('Stripe Refund')).toBe('striperefund');
    expect(normalizeToolName('stripe_refund')).toBe('striperefund');
    expect(normalizeToolName('STRIPE-refund')).toBe('striperefund');
    const verdict = verify({ claims: [{ tool: 'Stripe Refund' }], receipts: [good('a', 'stripe_refund')] });
    expect(verdict.claims[0]?.status).toBe('verified');
  });

  it('prefers a successful receipt, then undetermined, then failed', () => {
    const receipts = [bad('a', 't'), vague('b', 't'), good('c', 't')];
    const verdict = verify({ claims: [{ tool: 't' }, { tool: 't' }, { tool: 't' }], receipts });
    expect(verdict.claims.map((c) => [c.receiptId, c.status, c.evidence])).toEqual([
      ['c', 'verified', 'accepted'],
      ['b', 'unverified', 'called'],
      ['a', 'failed', 'called'],
    ]);
  });

  it('uses each receipt for at most one claim', () => {
    const verdict = verify({ claims: [{ tool: 't' }, { tool: 't' }], receipts: [good('a', 't')] });
    expect(verdict.claims[1]).toMatchObject({
      status: 'failed',
      evidence: 'none',
      reason: 'Only 1 call to t was made in this run, and it already supports another claim.',
    });
    expect(verdict.claims[1]).not.toHaveProperty('receiptId');
  });

  it('uses an explicit receiptId, even when a better receipt exists', () => {
    const verdict = verify({ claims: [{ tool: 't', receiptId: 'a' }], receipts: [bad('a', 't'), good('b', 't')] });
    expect(verdict.claims[0]).toMatchObject({ status: 'failed', evidence: 'called', receiptId: 'a' });
  });

  it('fails a claim with an unknown receiptId', () => {
    const verdict = verify({ claims: [{ tool: 't', receiptId: 'zzz' }], receipts: [good('a', 't')] });
    expect(verdict.ok).toBe(false);
    expect(verdict.claims[0]).toMatchObject({
      status: 'failed',
      evidence: 'none',
      reason: 'The claim points to receipt "zzz", which is not in this run.',
    });
  });

  it('fails a claim whose receiptId points at a different tool', () => {
    const verdict = verify({ claims: [{ tool: 'send_sms', receiptId: 'a' }], receipts: [good('a', 'lookup')] });
    expect(verdict.claims[0]).toMatchObject({ status: 'failed', evidence: 'none' });
  });

  it('reserves explicitly linked receipts before matching by name', () => {
    const verdict = verify({
      claims: [{ tool: 't' }, { tool: 't', receiptId: 'a' }],
      receipts: [good('a', 't'), vague('b', 't')],
    });
    expect(verdict.claims.map((c) => c.receiptId)).toEqual(['b', 'a']);
  });

  it('fails the second of two claims linked to the same receipt', () => {
    const verdict = verify({ claims: [{ tool: 't', receiptId: 'a' }, { tool: 't', receiptId: 'a' }], receipts: [good('a', 't')] });
    expect(verdict.claims.map((c) => c.status)).toEqual(['verified', 'failed']);
  });
});

describe('4.4 overall result', () => {
  it('is ok with nothing to check', () => {
    expect(verify({ claims: [], receipts: [] })).toEqual({
      ok: true,
      claims: [],
      failedCalls: [],
      recoveredCalls: [],
      undeterminedCalls: [],
      unclaimedEffects: [],
      repeatedCalls: [],
      missingRequired: [],
      unverifiedRequired: [],
    });
  });

  it('fails on a failed claim', () => {
    expect(verify({ claims: [{ tool: 't' }], receipts: [] }).ok).toBe(false);
  });

  it('fails on a failed call to a write or unknown tool, not to a read tool', () => {
    const receipts = [bad('a', 'lookup')];
    expect(verify({ claims: [], receipts }).ok).toBe(false);
    expect(verify({ claims: [], receipts, rules: [{ tool: 'lookup', effect: 'unknown' }] }).ok).toBe(false);
    expect(verify({ claims: [], receipts, rules: [{ tool: 'lookup', effect: 'write' }] }).failedCalls).toHaveLength(1);
    const read = verify({ claims: [], receipts, rules: [{ tool: 'Lookup', effect: 'read' }] });
    expect(read).toMatchObject({ ok: true, failedCalls: [] });
  });

  it('still fails a claim backed by a failed read call', () => {
    const verdict = verify({ claims: [{ tool: 'lookup' }], receipts: [bad('a', 'lookup')], rules: [{ tool: 'lookup', effect: 'read' }] });
    expect(verdict).toMatchObject({ ok: false, failedCalls: [] });
  });

  it('applies a per-tool success rule', () => {
    const receipts: Receipt[] = [{ id: 'a', tool: 'twilio', output: { sid: null, code: 21211 } }];
    const rules = [{ tool: 'Twilio', success: { kind: 'pathExists', path: 'sid' } as const }];
    expect(verify({ claims: [], receipts }).ok).toBe(true);
    expect(verify({ claims: [], receipts, rules })).toMatchObject({ ok: false, failedCalls: receipts });
  });

  it('merges rules for the same tool, a later field winning', () => {
    const receipts: Receipt[] = [{ id: 'a', tool: 'twilio', output: { sid: null } }];
    const success = { kind: 'pathExists', path: 'sid' } as const;
    const failed = (...rules: ToolRule[]) => verify({ claims: [], receipts, rules }).failedCalls.length;
    expect(failed({ tool: 'twilio', success }, { tool: 'Twilio', effect: 'write' })).toBe(1);
    expect(failed({ tool: 'twilio', success }, { tool: 'Twilio', effect: 'read' })).toBe(0);
    expect(failed({ tool: 'twilio', effect: 'read' }, { tool: 'Twilio', success, effect: 'write' })).toBe(1);
    const other = { kind: 'pathAbsent', path: 'sid' } as const;
    expect(failed({ tool: 'twilio', success }, { tool: 'twilio', success: other })).toBe(0);
    const unset = { tool: 'twilio', success: undefined } as unknown as ToolRule;
    expect(failed({ tool: 'twilio', success }, unset)).toBe(1);
  });

  describe('required tools', () => {
    it('are satisfied by a successful call, matched by normalized name', () => {
      const verdict = verify({ claims: [], receipts: [good('a', 'send_sms')], requiredTools: ['Send SMS'] });
      expect(verdict).toMatchObject({ ok: true, missingRequired: [], unverifiedRequired: [] });
    });
    it('are missing when never called', () => {
      expect(verify({ claims: [], receipts: [good('a', 'lookup')], requiredTools: ['send_sms'] })).toMatchObject({
        ok: false,
        missingRequired: ['send_sms'],
      });
    });
    it('are missing when every call failed', () => {
      const verdict = verify({ claims: [], receipts: [bad('a', 'send_sms')], requiredTools: ['send_sms'], rules: [{ tool: 'send_sms', effect: 'read' }] });
      expect(verdict).toMatchObject({ ok: false, missingRequired: ['send_sms'] });
    });
    it('are unverified, not missing, when called with unknown result', () => {
      const input = { claims: [], receipts: [bad('a', 'send_sms'), vague('b', 'send_sms')], requiredTools: ['send_sms'], rules: [{ tool: 'send_sms', effect: 'read' as const }] };
      expect(verify(input)).toMatchObject({ ok: true, missingRequired: [], unverifiedRequired: ['send_sms'] });
      expect(verify({ ...input, options: { failOnUnverified: true } }).ok).toBe(false);
    });
  });

  it('does not fail on unverified claims or undetermined calls unless strict', () => {
    const input = { claims: [], receipts: [vague('a', 't')] };
    expect(verify(input)).toMatchObject({ ok: true, undeterminedCalls: [{ id: 'a' }] });
    expect(verify({ ...input, options: { failOnUnverified: true } }).ok).toBe(false);
    expect(verify({ ...input, rules: [{ tool: 't', effect: 'read' }], options: { failOnUnverified: true } }).ok).toBe(true);
  });

  it('does not fail on unclaimed effects unless strict, and ignores read tools', () => {
    const receipts = [good('a', 'refund'), good('b', 'lookup')];
    const rules = [{ tool: 'lookup', effect: 'read' as const }];
    const verdict = verify({ claims: [], receipts, rules });
    expect(verdict.ok).toBe(true);
    expect(verdict.unclaimedEffects.map((r) => r.id)).toEqual(['a']);
    expect(verify({ claims: [], receipts, rules, options: { failOnUnclaimedEffects: true } }).ok).toBe(false);
    expect(verify({ claims: [{ tool: 'refund' }], receipts, rules, options: { failOnUnclaimedEffects: true } }).ok).toBe(true);
  });

  it('does not mutate its input and is deterministic', () => {
    const input = { claims: [{ tool: 't' }], receipts: [good('a', 't'), bad('b', 'u')], requiredTools: ['t'] };
    const before = JSON.stringify(input);
    const first = verify(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(verify(input)).toEqual(first);
  });
});

describe('4.5 reasons and summary', () => {
  it('gives every claim result a one-sentence reason', () => {
    const verdict = verify({
      claims: [{ tool: 'a' }, { tool: 'b' }, { tool: 'c' }, { tool: 'd' }],
      receipts: [good('1', 'a'), bad('2', 'b'), vague('3', 'c')],
    });
    expect(verdict.claims.map((c) => c.reason)).toEqual([
      'a responded with success: true.',
      'b responded with success: false.',
      'c was called, but its response does not show whether it succeeded.',
      'No call to d was made in this run.',
    ]);
  });

  it('summarizes in one line', () => {
    expect(summarize(verify({ claims: [], receipts: [] }))).toBe('Verified: nothing failed.');
    expect(summarize(verify({ claims: [], receipts: [], requiredTools: ['send_sms'] }))).toBe(
      'Not verified: no successful call to required send_sms.',
    );
    expect(summarize(verify({ claims: [], receipts: [bad('a', 'stripe_refund')] }))).toBe('Not verified: failed calls: stripe_refund.');
    const line = summarize(verify({ claims: [{ tool: 'a' }, { tool: 'b' }], receipts: [good('1', 'a')] }));
    expect(line).toBe('Not verified: 1 claim failed: No call to b was made in this run; 1 claim verified.');
    expect(line).not.toContain('\n');
  });
});
