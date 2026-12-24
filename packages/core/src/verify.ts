import { compareInput, countValues, identityOf, isFullyRecorded, maySameInput, plainInput, sameInput, surelySameInput, withoutArguments, type Comparison } from './arguments.js';
import { assign, type Row } from './assign.js';
import { add, asText, fingerprint, groupInputs, type InputGroup } from './candidates.js';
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

/** How well a call supports a claim, 0 being best. Its arguments must not differ. */
function rank({ evaluation: { outcome } }: Evaluated, { result }: Comparison): number {
  if (outcome === 'failure') return FAILING;
  return (result === 'unknown' ? 2 : 0) + (outcome === 'undetermined' ? 1 : 0);
}

function resultFor(claim: Claim, entry: Evaluated, comparison: Comparison = { result: 'match' }): ClaimResult {
  const { outcome, reason } = entry.evaluation;
  const called = { claim, evidence: 'called', receiptId: entry.receipt.id } as const;
  if (comparison.result === 'mismatch') {
    return { ...called, status: 'failed', reason: `${entry.receipt.tool} was called ${comparison.difference()}.` };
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

  const byTool = new Map<string, Evaluated[]>();
  for (const entry of evaluated) add(byTool, entry.key, entry);
  const callsTo = (tool: string): Evaluated[] => byTool.get(normalizeToolName(tool)) ?? [];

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
  const withInput = new Map<string, number[]>();
  for (const { claim, i } of bySpecificity) {
    if (claim.receiptId === undefined && wanted[i] !== undefined) add(withInput, normalizeToolName(claim.tool), i);
  }
  for (const indexes of withInput.values()) matchWithInput(indexes);

  /** Settles claims with arguments that are all for the same tool. */
  function matchWithInput(indexes: number[]): void {
    const calls = callsTo((claims[indexes[0] as number] as Claim).tool);
    const candidates = groupInputs(calls.map((entry) => ({ input: entry.input, missing: missing(entry) })));
    const isOpen = calls.map((entry) => !used.has(entry));

    const rows = new Map<string, Row>();
    /** The calls that can support a claim, as a row for `assign`, and how many there are. */
    const matchesOf = (i: number): { row: Row; count: number } => {
      const matching: Array<{ group: InputGroup; comparison: Comparison }> = [];
      let count = 0;
      let key = '';
      for (const group of candidates(wanted[i])) {
        const comparison = compareInput(wanted[i], group.input, group.missing);
        if (comparison.result === 'mismatch') continue;
        matching.push({ group, comparison });
        count += group.calls.length;
        key += `${group.id}${comparison.result} `;
      }
      let row = rows.get(key);
      if (!row) {
        row = Array.from({ length: FAILING + 1 }, () => []);
        for (const { group, comparison } of matching) {
          for (const call of group.calls) if (isOpen[call]) row[rank(calls[call] as Evaluated, comparison)]?.push(call);
        }
        for (const options of row) options.sort((a, b) => a - b);
        rows.set(key, row);
      }
      return { row, count };
    };
    const matches = indexes.map(once(matchesOf));
    const assigned = assign(matches.map(({ row }) => row), calls.length, FAILING);
    for (const call of assigned) if (call !== undefined) used.add(calls[call] as Evaluated);

    // The closest call has the fewest differences, and at best supports no other claim.
    const taken = (entry: Evaluated): number => (used.has(entry) ? 0.5 : 0);
    const least = 1 + Math.min(...new Set(calls.map(taken)));
    const closestTo = once((i: number) => {
      let closest: { entry: Evaluated; comparison: Comparison; distance: number } | undefined;
      for (const entry of calls) {
        const comparison = compare(i, entry);
        const distance = (comparison.result === 'mismatch' ? comparison.count : 0) + taken(entry);
        if (!closest || distance < closest.distance) closest = { entry, comparison, distance };
        if (closest.distance === least) break;
      }
      return closest;
    });

    indexes.forEach((i, n) => {
      const claim = claims[i] as Claim;
      const entry = calls[assigned[n] ?? -1];
      const count = matches[n]?.count ?? 0;
      const closest = entry || count > 0 ? undefined : closestTo(i);
      if (entry) results[i] = resultFor(claim, entry, compare(i, entry));
      else if (closest) results[i] = resultFor(claim, closest.entry, closest.comparison);
      else results[i] = noCallLeft(claim, count, ' with the claimed arguments');
    });
  }

  /** Runs `task` once for all claims with the same arguments. */
  function once<T>(task: (i: number) => T): (i: number) => T {
    const known = new Map<string, T>();
    return (i) => {
      const key = asText(wanted[i]) ?? `claim ${i}`;
      if (!known.has(key)) known.set(key, task(i));
      return known.get(key) as T;
    };
  }

  // Last the claims without arguments. Per tool, the calls left for them, the best one at the end.
  const left = new Map<string, Evaluated[]>();
  claims.forEach((claim, i) => {
    if (claim.receiptId !== undefined || wanted[i] !== undefined) return;
    const key = normalizeToolName(claim.tool);
    const calls = callsTo(claim.tool);
    let free = left.get(key);
    if (!free) {
      free = PREFERENCE.flatMap((outcome) => calls.filter((e) => !used.has(e) && e.evaluation.outcome === outcome)).reverse();
      left.set(key, free);
    }
    const match = free.pop();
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
  const recovered = new Set<Evaluated>();
  const laterSuccesses = new Map<string, Evaluated[]>();
  for (const call of [...writes].reverse()) {
    if (call.evaluation.outcome === 'undetermined' || !isKnown(call)) continue;
    const action = call.identity ?? call.input;
    const key = `${call.key} ${fingerprint(action)}`;
    if (call.evaluation.outcome === 'success') add(laterSuccesses, key, call);
    else if (call.confirmed === undefined) {
      const retries = laterSuccesses.get(key) ?? [];
      if (retries.some((e) => surelySameInput(e.identity ?? e.input, action))) recovered.add(call);
    }
  }
  const recoveredCalls = failures.filter((e) => recovered.has(e)).map((e) => e.receipt);

  // A repeat after a failure is a retry, not a duplicate. Earlier calls are kept
  // under each text that a call `sameCall` accepts would share with them.
  const earlier = new Map<string, Evaluated[]>();
  const repeatedCalls: Receipt[] = [];
  for (const call of writes) {
    if (call.input === undefined) continue;
    const isComplete = complete.has(call.receipt.id);
    const whole = `${call.key} whole ${fingerprint(call.input)} ${isComplete}`;
    const known = `${call.key} known ${fingerprint(withoutArguments(call.input, unrecorded))}`;
    const identity = Array.isArray(call.identity) ? [`${call.key} identity ${fingerprint(call.identity)}`] : [];
    const isRepeat = [whole, `${known} ${!isComplete}`, ...identity].some((key) =>
      earlier.get(key)?.some((e) => sameCall(e, call)),
    );
    if (isRepeat) repeatedCalls.push(call.receipt);
    if (call.evaluation.outcome === 'failure') continue;
    for (const key of [whole, `${known} ${isComplete}`, ...identity]) add(earlier, key, call);
  }

  const missingRequired: string[] = [];
  const unverifiedRequired: string[] = [];
  for (const tool of requiredTools) {
    const outcomes = callsTo(tool).map((e) => e.evaluation.outcome);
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
