import { compareInput, countValues, identityOf, isFullyRecorded, maySameInput, plainInput, sameInput, surelySameInput, type Comparison } from './arguments.js';
import { assign } from './assign.js';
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

/** One call with its outcome, ready to be judged. */
export type Evaluated = {
  receipt: Receipt;
  key: string;
  evaluation: Evaluation;
  /** Whether a probe found the effect. Undefined when no probe ran. */
  confirmed?: boolean;
  isWrite: boolean;
  input: unknown;
  /** From the rule's `identity`; see `identityOf`. */
  identity: ReturnType<typeof identityOf>;
};

/** The claimed arguments as plain data, or undefined when the claim names none. */
function claimedInput(claim: Claim): unknown {
  if (claim.input === undefined || claim.input === null) return undefined;
  // Input that cannot be read stays a claim about arguments, so it is not verified unchecked.
  const input = plainInput(claim.input) ?? 'unreadable';
  return typeof input === 'object' && Object.keys(input).length === 0 ? undefined : input;
}

/** Ranks from here up fail the claim. */
const FAILING = 4;

/** How well a call supports a claim, 0 being best. Undefined when its arguments differ. */
function rank({ evaluation: { outcome } }: Evaluated, { result }: Comparison): number | undefined {
  if (result === 'mismatch') return undefined;
  if (outcome === 'failure') return FAILING;
  return (result === 'unknown' ? 2 : 0) + (outcome === 'undetermined' ? 1 : 0);
}

function resultFor(claim: Claim, entry: Evaluated, comparison: Comparison = { result: 'match' }): ClaimResult {
  const { outcome, reason } = entry.evaluation;
  const called = { claim, evidence: 'called', receiptId: entry.receipt.id } as const;
  if (comparison.result === 'mismatch') {
    return { ...called, status: 'failed', reason: `${entry.receipt.tool} was called ${comparison.difference}.` };
  }
  if (comparison.result === 'unknown' && outcome !== 'failure') {
    return {
      ...called,
      status: 'unverified',
      reason: `${entry.receipt.tool} was called, but the claimed arguments could not be checked: ${comparison.why}.`,
    };
  }
  return {
    claim,
    status: outcome === 'success' ? 'verified' : outcome === 'undetermined' ? 'unverified' : 'failed',
    evidence: outcome !== 'success' ? 'called' : entry.confirmed === true ? 'confirmed' : 'accepted',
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

/** For a claim whose tool was never called, or whose every fitting call supports another claim. */
function noCallLeft(claim: Claim, calls: number, which = ''): ClaimResult {
  if (calls === 0) return noEvidence(claim, `No call to ${claim.tool} was made in this run.`);
  const made = calls === 1 ? 'Only 1 call' : `Only ${calls} calls`;
  const taken = calls === 1 ? 'it already supports another claim' : 'they already support other claims';
  return noEvidence(claim, `${made} to ${claim.tool}${which} ${calls === 1 ? 'was' : 'were'} made in this run, and ${taken}.`);
}

/** One rule per tool name. Rules for the same tool are merged field by field; a later field wins. */
function rulesByTool(rules: ToolRule[]): Map<string, ToolRule> {
  const merged = new Map<string, ToolRule>();
  for (const rule of rules) {
    const key = normalizeToolName(rule.tool);
    const given = Object.entries(rule).filter(([, value]) => value !== undefined && value !== null);
    merged.set(key, { ...merged.get(key), ...(Object.fromEntries(given) as ToolRule) });
  }
  return merged;
}

/** The outcome of each call, in order, going by the tool's own answer. */
export function evaluateCalls(input: VerifyInput): Evaluated[] {
  const rules = rulesByTool(input.rules ?? []);

  return input.receipts.map((receipt) => {
    const key = normalizeToolName(receipt.tool);
    const rule = rules.get(key);
    const plain = plainInput(receipt.input);
    return {
      receipt,
      key,
      evaluation: evaluateReceipt(receipt, rule?.success),
      // An unknown effect counts as write unless a rule says read.
      isWrite: rule?.effect !== 'read',
      input: plain,
      identity: identityOf(plain, rule?.identity),
    };
  });
}

/** Checks claims against receipts. Pure and deterministic. */
export function verify(input: VerifyInput): Verdict {
  return judge(input, evaluateCalls(input));
}

/** The verdict for calls whose outcomes are settled. Shared by `verify` and `confirm`. */
export function judge(input: VerifyInput, evaluated: Evaluated[]): Verdict {
  const { claims, requiredTools = [], options = {} } = input;

  const byId = new Map<string, Evaluated>();
  for (const entry of evaluated) if (!byId.has(entry.receipt.id)) byId.set(entry.receipt.id, entry);

  // Each receipt satisfies at most one claim.
  const used = new Set<Evaluated>();
  const results = new Array<ClaimResult>(claims.length);

  const unrecorded = new Set(options.unrecordedArguments);
  const complete = new Set(options.completeReceipts);
  const nothing = new Set<string>();
  /** Arguments the call may have had without the record showing it. */
  const missing = (entry: Evaluated) => (complete.has(entry.receipt.id) ? nothing : unrecorded);
  const wanted = claims.map(claimedInput);
  const compare = (i: number, entry: Evaluated): Comparison =>
    wanted[i] === undefined ? { result: 'match' } : compareInput(wanted[i], entry.input, missing(entry));

  // Claims that name arguments go first, the most specific one leading, so a
  // claim that any call would satisfy cannot take the only call they match.
  const bySpecificity = claims
    .map((claim, i) => ({ claim, i, values: wanted[i] === undefined ? -1 : countValues(wanted[i]) }))
    .sort((a, b) => b.values - a.values);

  // Explicit links first, so name matching cannot take a receipt a claim points to.
  bySpecificity.forEach(({ claim, i }) => {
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
      const comparison = compare(i, entry);
      if (comparison.result !== 'mismatch') used.add(entry);
      results[i] = resultFor(claim, entry, comparison);
    }
  });

  // Then claims with arguments, matched together so that their order does not matter.
  const withInput = bySpecificity.filter(({ claim, i }) => claim.receiptId === undefined && wanted[i] !== undefined);
  const open = evaluated.filter((entry) => !used.has(entry));
  const assigned = assign(
    withInput.map(({ claim, i }) => {
      const key = normalizeToolName(claim.tool);
      return open.map((entry) => (entry.key === key ? rank(entry, compare(i, entry)) : undefined));
    }),
    FAILING,
  );
  withInput.forEach(({ claim, i }, n) => {
    const entry = open[assigned[n] ?? -1];
    if (!entry) return;
    used.add(entry);
    results[i] = resultFor(claim, entry, compare(i, entry));
  });
  withInput.forEach(({ claim, i }) => {
    if (results[i]) return;
    const key = normalizeToolName(claim.tool);
    const calls = evaluated.filter((entry) => entry.key === key);
    const compared = calls.map((entry) => ({ entry, comparison: compare(i, entry) }));
    const matching = compared.filter(({ comparison }) => comparison.result !== 'mismatch');
    if (calls.length === 0 || matching.length > 0) {
      results[i] = noCallLeft(claim, matching.length, ' with the claimed arguments');
      return;
    }
    // Report the closest call, preferring one that supports no other claim.
    const distance = ({ entry, comparison }: (typeof compared)[number]): number =>
      (comparison.result === 'mismatch' ? comparison.count : 0) + (used.has(entry) ? 0.5 : 0);
    const closest = compared.reduce((best, next) => (distance(next) < distance(best) ? next : best));
    results[i] = resultFor(claim, closest.entry, closest.comparison);
  });

  claims.forEach((claim, i) => {
    if (claim.receiptId !== undefined || wanted[i] !== undefined) return;
    const key = normalizeToolName(claim.tool);
    const calls = evaluated.filter((entry) => entry.key === key);
    const free = calls.filter((entry) => !used.has(entry));
    const match = PREFERENCE.map((outcome) => free.find((e) => e.evaluation.outcome === outcome)).find(
      (entry) => entry !== undefined,
    );
    if (match) {
      used.add(match);
      results[i] = resultFor(claim, match);
    } else {
      results[i] = noCallLeft(claim, calls.length);
    }
  });

  const writes = evaluated.filter((entry) => entry.isWrite);
  const failures = writes.filter((e) => e.evaluation.outcome === 'failure');
  const failedCalls = failures.map((e) => e.receipt);
  const undeterminedCalls = writes.filter((e) => e.evaluation.outcome === 'undetermined').map((e) => e.receipt);
  const unclaimedEffects = writes
    .filter((e) => e.evaluation.outcome === 'success' && !used.has(e))
    .map((e) => e.receipt);

  // Numbers that may have been rounded count as equal here, so that a possible
  // double action is reported. A recovered call must be shown to be the same.
  const sameCall = (a: Evaluated, b: Evaluated): boolean => {
    // A call that lacks an identifying argument is compared by its whole input.
    if (Array.isArray(a.identity) && Array.isArray(b.identity)) return sameInput(a.identity, b.identity);
    const [aFull, bFull] = [complete.has(a.receipt.id), complete.has(b.receipt.id)];
    if (aFull === bFull) return sameInput(a.input, b.input);
    return aFull ? maySameInput(a.input, b.input, unrecorded) : maySameInput(b.input, a.input, unrecorded);
  };

  // Without an identity, only the same input shows that a later call was the same
  // action: a corrected argument looks just like another action. A call that a
  // probe found 'absent' may have done something else than it was asked, which no
  // retry undoes.
  const isKnown = (e: Evaluated): boolean =>
    e.identity === undefined ? isFullyRecorded(e.input, missing(e)) : e.identity !== 'missing';
  const recoveredCalls = failures
    .filter(
      (call) =>
        call.confirmed === undefined &&
        isKnown(call) &&
        writes
          .slice(writes.indexOf(call) + 1)
          .some(
            (e) =>
              e.key === call.key &&
              e.evaluation.outcome === 'success' &&
              isKnown(e) &&
              surelySameInput(e.identity ?? e.input, call.identity ?? call.input),
          ),
    )
    .map((e) => e.receipt);

  // A repeat after a failure is a retry, not a duplicate.
  const repeatedCalls = writes
    .filter(
      (call, i) =>
        call.input !== undefined &&
        writes
          .slice(0, i)
          .some((e) => e.key === call.key && e.evaluation.outcome !== 'failure' && sameCall(e, call)),
    )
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
    failedCalls.length === (options.allowRecoveredCalls === true ? recoveredCalls.length : 0) &&
    !(options.failOnUnverified === true && anyUnverified) &&
    !(options.failOnUnclaimedEffects === true && unclaimedEffects.length > 0) &&
    !(options.failOnRepeatedCalls === true && repeatedCalls.length > 0);

  return {
    ok,
    claims: results,
    failedCalls,
    recoveredCalls,
    undeterminedCalls,
    unclaimedEffects,
    repeatedCalls,
    missingRequired,
    unverifiedRequired,
  };
}
