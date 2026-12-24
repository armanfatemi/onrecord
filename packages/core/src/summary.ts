import type { Verdict } from './types.js';

const list = (items: string[]): string => items.join(', ');
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The tools of the failed calls, noting which ones a retry made good. */
function failedTools({ failedCalls, recoveredCalls }: Verdict): string[] {
  // Recovered calls are in the same order as the failed ones. Compared by id and
  // tool, not by reference, so that a verdict read from JSON works too.
  let next = 0;
  return failedCalls.map(({ id, tool }) => {
    const recovered = recoveredCalls[next];
    if (recovered?.id !== id || recovered.tool !== tool) return tool;
    next++;
    return `${tool} (a retry succeeded)`;
  });
}

/** One line describing a verdict, for logs and UIs. */
export function summarize(verdict: Verdict): string {
  const parts: string[] = [];
  const failed = verdict.claims.filter((c) => c.status === 'failed');
  const unverified = verdict.claims.filter((c) => c.status === 'unverified');
  const verified = verdict.claims.filter((c) => c.status === 'verified');

  if (failed.length > 0) parts.push(`${plural(failed.length, 'claim', 'claims')} failed: ${failed.map((c) => c.reason.replace(/\.$/, '')).join(' / ')}`);
  if (verdict.missingRequired.length > 0) parts.push(`no successful call to required ${list(verdict.missingRequired)}`);
  if (verdict.failedCalls.length > 0) parts.push(`failed calls: ${list(failedTools(verdict))}`);
  if (verdict.repeatedCalls.length > 0) parts.push(`repeated calls: ${list(verdict.repeatedCalls.map((r) => r.tool))}`);
  if (unverified.length > 0) parts.push(`${plural(unverified.length, 'claim', 'claims')} could not be confirmed`);
  if (verdict.unverifiedRequired.length > 0) parts.push(`required ${list(verdict.unverifiedRequired)} called, success unknown`);
  if (verdict.undeterminedCalls.length > 0) parts.push(`success unknown for: ${list(verdict.undeterminedCalls.map((r) => r.tool))}`);
  if (verdict.unclaimedEffects.length > 0 && verdict.claims.length > 0) {
    parts.push(`unclaimed actions: ${list(verdict.unclaimedEffects.map((r) => r.tool))}`);
  }
  if (verified.length > 0) parts.push(`${plural(verified.length, 'claim', 'claims')} verified`);

  const head = verdict.ok ? 'Verified' : 'Not verified';
  return parts.length > 0 ? `${head}: ${parts.join('; ')}.` : `${head}: nothing failed.`;
}
