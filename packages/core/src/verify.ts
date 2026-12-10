import { evaluateReceipt } from './evaluate.js';
import type {
  Claim,
  ClaimResult,
  Evaluation,
  Outcome,
  Receipt,
  ToolRule,
  Verdict,
  VerifyInput,
} from './types.js';

/** Tool names match case-insensitively, ignoring spaces, "_" and "-". */
export function normalizeToolName(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, '');
}

const PREFERENCE: Outcome[] = ['success', 'undetermined', 'failure'];

type Evaluated = { receipt: Receipt; key: string; evaluation: Evaluation; isWrite: boolean };

function resultFor(claim: Claim, entry: Evaluated): ClaimResult {
  const { outcome, reason } = entry.evaluation;
  return {
    claim,
    status: outcome === 'success' ? 'verified' : outcome === 'undetermined' ? 'unverified' : 'failed',
    evidence: outcome === 'success' ? 'accepted' : 'called',
    receiptId: entry.receipt.id,
    reason,
  };
}

const noEvidence = (claim: Claim, reason: string): ClaimResult => ({
  claim,
  status: 'failed',
  evidence: 'none',
  reason,
});

/** Checks claims against receipts. Pure and deterministic. */
export function verify(input: VerifyInput): Verdict {
  const { claims, receipts, requiredTools = [], options = {} } = input;

  const rules = new Map<string, ToolRule>();
  for (const rule of input.rules ?? []) rules.set(normalizeToolName(rule.tool), rule);

  const evaluated: Evaluated[] = receipts.map((receipt) => {
    const key = normalizeToolName(receipt.tool);
    const rule = rules.get(key);
    return {
      receipt,
      key,
      evaluation: evaluateReceipt(receipt, rule?.success),
      // An unknown effect counts as write unless a rule says read.
      isWrite: rule?.effect !== 'read',
    };
  });

  const byId = new Map<string, Evaluated>();
  for (const entry of evaluated) if (!byId.has(entry.receipt.id)) byId.set(entry.receipt.id, entry);

  // Each receipt satisfies at most one claim.
  const used = new Set<Evaluated>();
  const results = new Array<ClaimResult>(claims.length);

  // Explicit links first, so name matching cannot take a receipt a claim points to.
  claims.forEach((claim, i) => {
    if (claim.receiptId === undefined) return;
    const entry = byId.get(claim.receiptId);
    if (!entry) {
      results[i] = noEvidence(claim, `The claim points to receipt "${claim.receiptId}", which is not in this run.`);
    } else if (entry.key !== normalizeToolName(claim.tool)) {
      results[i] = noEvidence(
        claim,
        `Receipt "${claim.receiptId}" is a call to ${entry.receipt.tool}, not ${claim.tool}.`,
      );
    } else if (used.has(entry)) {
      results[i] = noEvidence(claim, `Receipt "${claim.receiptId}" already supports another claim.`);
    } else {
      used.add(entry);
      results[i] = resultFor(claim, entry);
    }
  });

  claims.forEach((claim, i) => {
    if (claim.receiptId !== undefined) return;
    const key = normalizeToolName(claim.tool);
    const calls = evaluated.filter((entry) => entry.key === key);
    const free = calls.filter((entry) => !used.has(entry));
    const match = PREFERENCE.map((outcome) => free.find((e) => e.evaluation.outcome === outcome)).find(
      (entry) => entry !== undefined,
    );
    if (match) {
      used.add(match);
      results[i] = resultFor(claim, match);
    } else if (calls.length === 0) {
      results[i] = noEvidence(claim, `No call to ${claim.tool} was made in this run.`);
    } else {
      const made = calls.length === 1 ? 'Only 1 call' : `Only ${calls.length} calls`;
      const taken = calls.length === 1 ? 'it already supports another claim' : 'they already support other claims';
      results[i] = noEvidence(claim, `${made} to ${claim.tool} ${calls.length === 1 ? 'was' : 'were'} made in this run, and ${taken}.`);
    }
  });

  const writes = evaluated.filter((entry) => entry.isWrite);
  const failedCalls = writes.filter((e) => e.evaluation.outcome === 'failure').map((e) => e.receipt);
  const undeterminedCalls = writes.filter((e) => e.evaluation.outcome === 'undetermined').map((e) => e.receipt);
  const unclaimedEffects = writes
    .filter((e) => e.evaluation.outcome === 'success' && !used.has(e))
    .map((e) => e.receipt);

  const missingRequired: string[] = [];
  const unverifiedRequired: string[] = [];
  for (const tool of requiredTools) {
    const key = normalizeToolName(tool);
    const outcomes = evaluated.filter((e) => e.key === key).map((e) => e.evaluation.outcome);
    if (outcomes.includes('success')) continue;
    (outcomes.includes('undetermined') ? unverifiedRequired : missingRequired).push(tool);
  }

  const anyUnverified =
    results.some((r) => r.status === 'unverified') || unverifiedRequired.length > 0 || undeterminedCalls.length > 0;

  const ok =
    !results.some((r) => r.status === 'failed') &&
    missingRequired.length === 0 &&
    failedCalls.length === 0 &&
    !(options.failOnUnverified === true && anyUnverified) &&
    !(options.failOnUnclaimedEffects === true && unclaimedEffects.length > 0);

  return { ok, claims: results, failedCalls, undeterminedCalls, unclaimedEffects, missingRequired, unverifiedRequired };
}
