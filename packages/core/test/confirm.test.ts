import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirm, parseOutput, summarize, verify, type Probe, type ProbeResult, type Receipt } from '../src/index.js';

const good = (id: string, tool = 't', input?: unknown): Receipt => ({ id, tool, input, output: { success: true } });
const bad = (id: string, tool = 't'): Receipt => ({ id, tool, output: { success: false } });
const vague = (id: string, tool = 't'): Receipt => ({ id, tool, output: 'done' });

const says =
  (result: ProbeResult['result'], reason?: string): Probe =>
  async () => (reason === undefined ? { result } : { result, reason });
/** Answers per receipt id. */
const byId =
  (results: Record<string, ProbeResult['result']>): Probe =>
  async (receipt) => ({ result: results[receipt.id] ?? 'unknown' });

const claims = [{ tool: 't' }];

describe('probe results', () => {
  it('confirmed verifies the claim with evidence confirmed', async () => {
    const verdict = await confirm({ claims, receipts: [good('a')] }, { t: says('confirmed', 'refund re_1 has settled') });
    expect(verdict.ok).toBe(true);
    expect(verdict.claims[0]).toMatchObject({
      status: 'verified',
      evidence: 'confirmed',
      receiptId: 'a',
      reason: 't was confirmed: refund re_1 has settled.',
    });
  });

  it('confirmed settles an undetermined call as a success', async () => {
    const input = { claims: [], receipts: [vague('a')], requiredTools: ['t'], options: { failOnUnverified: true } };
    expect(verify(input)).toMatchObject({ ok: false, unverifiedRequired: ['t'] });
    const verdict = await confirm(input, { t: says('confirmed') });
    expect(verdict).toMatchObject({ ok: true, undeterminedCalls: [], unverifiedRequired: [], missingRequired: [] });
    expect(verdict.unclaimedEffects.map((r) => r.id)).toEqual(['a']);
  });

  it('absent fails the claim and the call, although the tool said success', async () => {
    const receipt = good('a');
    const verdict = await confirm(
      { claims, receipts: [receipt], requiredTools: ['t'] },
      { t: says('absent', 'no such refund') },
    );
    expect(verdict).toMatchObject({ ok: false, missingRequired: ['t'], unclaimedEffects: [], undeterminedCalls: [] });
    expect(verdict.failedCalls).toEqual([receipt]);
    expect(verdict.claims[0]).toMatchObject({
      status: 'failed',
      evidence: 'called',
      receiptId: 'a',
      reason: 't was called, but its effect was not found: no such refund.',
    });
    expect(summarize(verdict)).toBe(
      'Not verified: 1 claim failed: t was called, but its effect was not found: no such refund; no successful call to required t; failed calls: t.',
    );
  });

  it('unknown makes the claim unverified and the call undetermined', async () => {
    const input = { claims, receipts: [good('a')], requiredTools: ['t'] };
    const verdict = await confirm(input, { t: says('unknown', 'the refund is pending') });
    expect(verdict).toMatchObject({ ok: true, failedCalls: [], missingRequired: [], unverifiedRequired: ['t'] });
    expect(verdict.undeterminedCalls.map((r) => r.id)).toEqual(['a']);
    expect(verdict.claims[0]).toMatchObject({
      status: 'unverified',
      evidence: 'called',
      reason: 't was called, but could not be confirmed: the refund is pending.',
    });
    const strict = await confirm({ ...input, options: { failOnUnverified: true } }, { t: says('unknown') });
    expect(strict.ok).toBe(false);
  });

  it.each<[string, Probe, string]>([
    ['rejects', async () => Promise.reject(new Error('503 from Stripe')), 'the probe failed: 503 from Stripe'],
    ['throws synchronously', () => { throw new Error('boom'); }, 'the probe failed: boom'],
    ['rejects with something unprintable', async () => Promise.reject(Object.create(null)), 'the probe failed'],
    ['returns nothing', (async () => undefined) as unknown as Probe, 'the probe returned no valid result'],
    ['returns a boolean', (async () => true) as unknown as Probe, 'the probe returned no valid result'],
    ['is not a function', undefined as unknown as Probe, 'the probe failed'],
  ])('is unverified when the probe %s', async (_, probe, why) => {
    const verdict = await confirm({ claims, receipts: [good('a')] }, { t: probe });
    expect(verdict.claims[0]).toMatchObject({ status: 'unverified', evidence: 'called' });
    expect(verdict.claims[0]?.reason).toContain(`t was called, but could not be confirmed: ${why}`);
    expect(verdict.failedCalls).toEqual([]);
  });

  it('keeps a reason to one line of limited length', async () => {
    const verdict = await confirm({ claims, receipts: [good('a')] }, { t: says('absent', `a\nb ${'x'.repeat(5000)}`) });
    expect(verdict.claims[0]?.reason).toContain('not found: a b xxx');
    expect(verdict.claims[0]?.reason.length).toBeLessThan(300);
  });
});

describe('which calls are probed', () => {
  it('probes each successful or undetermined call once, and no failed call', async () => {
    const probe = vi.fn(says('confirmed'));
    const receipts = [good('a'), bad('b'), vague('c'), good('d', 'other')];
    await confirm({ claims: [{ tool: 't' }, { tool: 't', receiptId: 'a' }], receipts, requiredTools: ['t'] }, { t: probe });
    expect(probe.mock.calls.map(([receipt]) => receipt)).toEqual([receipts[0], receipts[2]]);
  });

  it('probes a receipt that is listed twice once', async () => {
    const probe = vi.fn(says('confirmed'));
    const receipt = good('a');
    await confirm({ claims: [], receipts: [receipt, receipt] }, { t: probe });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('applies success rules before probing', async () => {
    const probe = vi.fn(says('confirmed'));
    const rules = [{ tool: 't', success: { kind: 'pathExists', path: 'id' } as const }];
    await confirm({ claims, receipts: [good('a')], rules }, { t: probe });
    expect(probe).not.toHaveBeenCalled();
  });

  it('matches tool names like verify does', async () => {
    const verdict = await confirm(
      { claims: [{ tool: 'stripe_refund' }], receipts: [good('a', 'Stripe Refund')] },
      { 'STRIPE-refund': says('confirmed') },
    );
    expect(verdict.claims[0]?.evidence).toBe('confirmed');
  });

  it('gives the same verdict as verify when no probe applies', async () => {
    const input = {
      claims: [{ tool: 't' }, { tool: 'gone' }],
      receipts: [good('a'), bad('b'), vague('c'), good('d', 'u')],
      requiredTools: ['t', 'gone'],
    };
    expect(await confirm(input, {})).toEqual(verify(input));
  });
});

describe('matching with the new outcomes', () => {
  it('gives the claim to the call that was confirmed', async () => {
    const verdict = await confirm({ claims, receipts: [good('a'), good('b')] }, { t: byId({ a: 'absent', b: 'confirmed' }) });
    expect(verdict.claims[0]).toMatchObject({ status: 'verified', evidence: 'confirmed', receiptId: 'b' });
    expect(verdict.failedCalls.map((r) => r.id)).toEqual(['a']);
    expect(verdict.ok).toBe(false);
  });

  it('does not count a call as repeated when the earlier one had no effect', async () => {
    const input = { claims: [], receipts: [good('a', 't', { n: 1 }), good('b', 't', { n: 1 })] };
    expect(verify(input).repeatedCalls).toHaveLength(1);
    expect((await confirm(input, { t: byId({ a: 'absent', b: 'confirmed' }) })).repeatedCalls).toEqual([]);
  });

  it('does not verify a claim whose arguments differ or cannot be compared', async () => {
    const claim = { tool: 't', input: { amount: 5 } };
    const differs = await confirm({ claims: [claim], receipts: [good('a', 't', { amount: 6 })] }, { t: says('confirmed') });
    expect(differs.claims[0]).toMatchObject({ status: 'failed', evidence: 'called' });
    const unrecorded = await confirm({ claims: [claim], receipts: [good('a')] }, { t: says('confirmed') });
    expect(unrecorded.claims[0]).toMatchObject({ status: 'unverified', evidence: 'called' });
  });

  it('is not affected by a probe that changes the input of its receipt', async () => {
    const verdict = await confirm(
      { claims: [{ tool: 't', input: { amount: 5 } }], receipts: [good('a', 't', { amount: 6 })] },
      {
        t: async (receipt) => {
          (receipt.input as { amount: number }).amount = 5;
          return { result: 'confirmed' };
        },
      },
    );
    expect(verdict.claims[0]?.status).toBe('failed');
  });
});

describe('time and concurrency', () => {
  const unhandled = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    unhandled.mockClear();
    process.on('unhandledRejection', unhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', unhandled);
    vi.useRealTimers();
  });

  /** Lets Node report unhandled rejections, which it does after a real turn of the event loop. */
  const settle = async () => {
    vi.useRealTimers();
    await new Promise((done) => setTimeout(done, 5));
  };

  it('gives up after the timeout, aborts the signal and ignores a late failure', async () => {
    let signal: AbortSignal | undefined;
    const probe: Probe = (_, given) => {
      signal = given;
      return new Promise((_done, fail) => setTimeout(() => fail(new Error('late')), 500));
    };
    const pending = confirm({ claims, receipts: [good('a')] }, { t: probe }, { timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(99);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    expect((await pending).claims[0]).toMatchObject({
      status: 'unverified',
      reason: 't was called, but could not be confirmed: no answer within 100 ms.',
    });
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('reports the timeout when the probe rejects because of the abort', async () => {
    const probe: Probe = (_, signal) =>
      new Promise((_done, fail) => signal.addEventListener('abort', () => fail(new Error('aborted'))));
    const pending = confirm({ claims, receipts: [good('a')] }, { t: probe });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).claims[0]?.reason).toContain('no answer within 10000 ms');
  });

  it.each<[string, Probe]>([
    ['answers', says('confirmed')],
    ['fails', async () => Promise.reject(new Error('no'))],
  ])('leaves no timer behind when the probe %s', async (_, probe) => {
    await confirm({ claims, receipts: [good('a'), good('b')] }, { t: probe });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs a limited number of probes at once, each with its own timeout', async () => {
    let running = 0;
    let most = 0;
    const probe: Probe = async () => {
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done, 80));
      running--;
      return { result: 'confirmed' };
    };
    const receipts = ['a', 'b', 'c', 'd', 'e'].map((id) => good(id));
    const pending = confirm(
      { claims: receipts.map(() => ({ tool: 't' })), receipts },
      { t: probe },
      { concurrency: 2, timeoutMs: 100 },
    );
    await vi.advanceTimersByTimeAsync(240);
    expect((await pending).claims.map((c) => c.evidence)).toEqual(Array(5).fill('confirmed'));
    expect(most).toBe(2);
  });

  it.each([{ timeoutMs: 0 }, { timeoutMs: NaN }, { timeoutMs: Infinity }, { concurrency: 0 }, { concurrency: NaN }])(
    'rejects %o instead of skipping probes',
    async (options) => {
      await expect(confirm({ claims, receipts: [good('a')] }, { t: says('confirmed') }, options)).rejects.toThrow(RangeError);
    },
  );
});

// The probe from docs/confirm.md, with a scripted Stripe.
describe('the Stripe example', () => {
  let status = 200;
  let body: unknown;
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
  const process = { env: { STRIPE_READ_KEY: 'rk_test' } };

  // docs:start
  const refundExists: Probe = async (receipt, signal) => {
    const asked = parseOutput(receipt.input) as { amount?: number; customer?: string } | undefined;
    const answer = parseOutput(receipt.output) as { id?: string } | undefined;
    if (!asked?.amount || !asked.customer || !answer?.id) {
      return { result: 'unknown', reason: 'the call does not show which refund to look for' };
    }

    const response = await fetch(
      `https://api.stripe.com/v1/refunds/${encodeURIComponent(answer.id)}?expand[]=charge`,
      { headers: { Authorization: `Bearer ${process.env.STRIPE_READ_KEY}` }, signal },
    );
    if (response.status === 404) return { result: 'absent', reason: `Stripe has no refund ${answer.id}` };
    if (!response.ok) return { result: 'unknown', reason: `Stripe answered ${response.status}` };

    const refund = (await response.json()) as {
      amount: number;
      status: string;
      charge: { customer: string | null } | null;
    };
    if (refund.amount !== asked.amount) {
      return { result: 'absent', reason: `the refund is for ${refund.amount}, not ${asked.amount}` };
    }
    if (refund.charge?.customer !== asked.customer) {
      return { result: 'absent', reason: 'the refund belongs to another customer' };
    }
    if (refund.status === 'succeeded') return { result: 'confirmed', reason: `refund ${answer.id} succeeded` };
    if (refund.status === 'failed' || refund.status === 'canceled') {
      return { result: 'absent', reason: `the refund is ${refund.status}` };
    }
    return { result: 'unknown', reason: `the refund is ${refund.status}` }; // pending, requires_action
  };
  // docs:end

  const refund = { amount: 5000, status: 'succeeded', charge: { customer: 'cus_1' } };
  it.each([
    ['settled', 200, refund, 'verified'],
    ['pending', 200, { ...refund, status: 'pending' }, 'unverified'],
    ['failed', 200, { ...refund, status: 'failed' }, 'failed'],
    ['for another amount', 200, { ...refund, amount: 500 }, 'failed'],
    ['for another customer', 200, { ...refund, charge: { customer: 'cus_2' } }, 'failed'],
    ['missing', 404, {}, 'failed'],
    ['unreadable', 500, {}, 'unverified'],
  ])('a refund that is %s', async (_, code, data, expected) => {
    status = code;
    body = data;
    const receipt: Receipt = {
      id: 'call-1',
      tool: 'stripe_refund',
      input: { amount: 5000, customer: 'cus_1' },
      output: '{"success":true,"id":"re_123"}',
    };
    const verdict = await confirm({ claims: [{ tool: 'stripe_refund' }], receipts: [receipt] }, { stripe_refund: refundExists });
    expect(verdict.claims[0]?.status).toBe(expected);
  });
});
