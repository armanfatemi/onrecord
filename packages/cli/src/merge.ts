import { normalizeToolName, type VerifyInput, type VerifyOptions } from '@onrecord/core';
import { SWITCHES, type Settings } from './validate.js';

/** Names each tool once. */
const uniqueTools = (tools: string[]): string[] => [...new Map(tools.map((tool) => [normalizeToolName(tool), tool])).values()];

/** A strict option is on when either side turns it on. */
const strictest = (run: VerifyOptions = {}, shared: VerifyOptions = {}): VerifyOptions => {
  const merged: VerifyOptions = { ...run, ...shared };
  for (const key of SWITCHES) {
    if (key in merged) merged[key] = run[key] === true || shared[key] === true;
  }
  return merged;
};

/**
 * Adds shared settings to a run or to a config. Required tools add up, and a
 * strict option is on when either side turns it on. The other settings can
 * loosen a check: a run that brings them next to a config was refused before
 * this (`refuseLoosening`), so rules never come from both sides.
 */
export const applySettings = <T extends Settings>(run: T, shared: Settings): T & Required<Settings> => ({
  ...run,
  rules: [...(run.rules ?? []), ...(shared.rules ?? [])],
  requiredTools: uniqueTools([...(run.requiredTools ?? []), ...(shared.requiredTools ?? [])]),
  options: strictest(run.options, shared.options),
});

export type MergedInput = VerifyInput & Required<Settings>;
