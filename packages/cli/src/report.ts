import {
  evaluateReceipt,
  normalizeToolName,
  summarize,
  verify,
  type ClaimResult,
  type ClaimStatus,
  type EvidenceLevel,
  type Receipt,
} from '@onrecord/core';
import { displayName, type RecordedRun } from './input.js';
import type { MergedInput } from './merge.js';
import { clean, printableJson } from './text.js';

type CallReport = { id: string; tool: string; reason: string };
type ClaimReport = {
  tool: string;
  description?: string;
  status: ClaimStatus;
  evidence: EvidenceLevel;
  receiptId?: string;
  reason: string;
};

/** One run in the `--json` output. Documented in the README: only add to it. */
export type RunReport = {
  file: string;
  run: number;
  /** Only for formats that hold traces. */
  traceId?: string;
  ok: boolean;
  summary: string;
  /** Why the run is not verified. Empty when `ok` is true. */
  reasons: string[];
  claims: ClaimReport[];
  failedCalls: CallReport[];
  recoveredCalls: CallReport[];
  undeterminedCalls: CallReport[];
  unclaimedEffects: CallReport[];
  repeatedCalls: CallReport[];
  missingRequired: string[];
  unverifiedRequired: string[];
};

const claimReport = ({ claim, status, evidence, receiptId, reason }: ClaimResult): ClaimReport => ({
  tool: claim.tool,
  ...(claim.description === undefined ? {} : { description: claim.description }),
  status,
  evidence,
  ...(receiptId === undefined ? {} : { receiptId }),
  reason,
});

/**
 * Everything that made the verdict fail, each call explained once. Ids can be
 * shared by calls, so `recovered` says by position which `failedCalls` were
 * made good.
 */
function reasonsFor(report: Omit<RunReport, 'reasons'>, recovered: boolean[], options: MergedInput['options']): string[] {
  if (report.ok) return [];
  const strict = options.failOnUnverified === true;
  const claims = report.claims.filter((c) => c.status === 'failed' || (strict && c.status === 'unverified'));
  // Each claim was checked against a call of its own, so it explains one call.
  const explained = new Map<string, number>();
  const keyOf = (id: string | undefined, reason: string): string => JSON.stringify([id, reason]);
  for (const { receiptId, reason } of claims) {
    const key = keyOf(receiptId, reason);
    explained.set(key, (explained.get(key) ?? 0) + 1);
  }
  const isExplained = ({ id, reason }: CallReport): boolean => {
    const left = explained.get(keyOf(id, reason)) ?? 0;
    explained.set(keyOf(id, reason), left - 1);
    return left > 0;
  };
  const failed = report.failedCalls.map((call, i) => ({ ...call, note: recovered[i] ? ' A later retry succeeded.' : '' }));
  const isAllowed = (call: { note: string }): boolean => options.allowRecoveredCalls === true && call.note !== '';
  // Allowed calls use up their claims first: a call may be named twice, but never left out.
  failed.filter(isAllowed).forEach(isExplained);
  const calls = [
    ...failed.filter((call) => !isAllowed(call)),
    ...(strict ? report.undeterminedCalls.map((call) => ({ ...call, note: '' })) : []),
  ].filter((call) => !isExplained(call));
  const reasons = [
    ...claims.map((c) => `Claim ${c.description ? `"${c.description}" ` : ''}(${c.tool}): ${c.reason}`),
    ...calls.map((call) => `Call ${call.id}: ${call.reason}${call.note}`),
    ...report.missingRequired.map((tool) => `Required tool ${tool}: no successful call.`),
    ...(strict ? report.unverifiedRequired.map((tool) => `Required tool ${tool}: called, but success is unknown.`) : []),
    ...(options.failOnUnclaimedEffects === true
      ? report.unclaimedEffects.map((call) => `Call ${call.id}: ${call.tool} succeeded, but no claim mentions it.`)
      : []),
    ...(options.failOnRepeatedCalls === true
      ? report.repeatedCalls.map((call) => `Call ${call.id}: ${call.tool} was called again for the same action.`)
      : []),
  ];
  // Core failed the run for a cause this list does not know about.
  return reasons.length > 0 ? reasons : [report.summary];
}

export function checkRun({ file, run, traceId }: Omit<RecordedRun, 'input'>, input: MergedInput): RunReport {
  const verdict = verify(input);
  const callReport = (receipt: Receipt): CallReport => {
    const rule = input.rules.find((r) => normalizeToolName(r.tool) === normalizeToolName(receipt.tool));
    return { id: receipt.id, tool: receipt.tool, reason: evaluateReceipt(receipt, rule?.success).reason };
  };
  const { ok, missingRequired, unverifiedRequired } = verdict;
  const report = {
    file,
    run,
    ...(traceId === undefined ? {} : { traceId }),
    ok,
    summary: summarize(verdict),
    claims: verdict.claims.map(claimReport),
    failedCalls: verdict.failedCalls.map(callReport),
    recoveredCalls: verdict.recoveredCalls.map(callReport),
    undeterminedCalls: verdict.undeterminedCalls.map(callReport),
    unclaimedEffects: verdict.unclaimedEffects.map(callReport),
    repeatedCalls: verdict.repeatedCalls.map(callReport),
    missingRequired,
    unverifiedRequired,
  };
  const recovered = new Set(verdict.recoveredCalls);
  return { ...report, reasons: reasonsFor(report, verdict.failedCalls.map((call) => recovered.has(call)), input.options) };
}

const totals = (reports: RunReport[]) => {
  const verified = reports.filter((r) => r.ok).length;
  return { runs: reports.length, verified, notVerified: reports.length - verified };
};

export const allVerified = (reports: RunReport[]): boolean => reports.length > 0 && reports.every((r) => r.ok);

/** `skippedTraces` is undefined for formats that do not hold traces. */
export const toJson = (reports: RunReport[], skippedTraces?: number): string => {
  const total = { ...totals(reports), ...(skippedTraces === undefined ? {} : { skippedTraces }) };
  return `${printableJson({ schemaVersion: 1, ok: allVerified(reports), total, runs: reports })}\n`;
};

export function toText(reports: RunReport[], skippedTraces = 0): string {
  const severalIn = new Set(reports.filter((r) => r.run > 1).map((r) => r.file));
  const lines = reports.flatMap((r) => {
    const name = clean(displayName(r.file)) + (severalIn.has(r.file) ? `#${r.run}` : '') + (r.traceId === undefined ? '' : ` (trace ${clean(r.traceId)})`);
    if (r.ok) return [`PASS  ${name}: ${clean(r.summary)}`];
    return [`FAIL  ${name}: Not verified`, ...r.reasons.map((reason) => `      - ${clean(reason)}`)];
  });
  const { runs, verified, notVerified } = totals(reports);
  lines.push('', `${runs} ${runs === 1 ? 'run' : 'runs'}: ${verified} verified, ${notVerified} not verified.`);
  if (skippedTraces > 0) {
    lines.push(`${skippedTraces} ${skippedTraces === 1 ? 'trace' : 'traces'} skipped: no model, agent or tool span.`);
  }
  return `${lines.join('\n')}\n`;
}
