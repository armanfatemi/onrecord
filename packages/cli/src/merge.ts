import { normalizeToolName, type VerifyInput, type VerifyOptions } from '@onrecord/core';
import type { Settings } from './validate.js';

/** Later items replace earlier ones for the same tool. */
const byTool = <T>(items: T[], name: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [normalizeToolName(name(item)), item])).values(),
];

const strictest = (a: VerifyOptions = {}, b: VerifyOptions = {}): VerifyOptions => {
  const merged: VerifyOptions = { ...a };
  for (const key of Object.keys(b) as Array<keyof VerifyOptions>) merged[key] = a[key] === true || b[key] === true;
  return merged;
};

/**
 * Adds shared settings to a run. The run is the data being checked, so it
 * cannot loosen them: a shared rule replaces the run's rule for the same tool,
 * required tools add up, and an option is on when either side turns it on.
 */
export const applySettings = <T extends Settings>(run: T, shared: Settings): T & Required<Settings> => ({
  ...run,
  rules: byTool([...(run.rules ?? []), ...(shared.rules ?? [])], (rule) => rule.tool),
  requiredTools: byTool([...(run.requiredTools ?? []), ...(shared.requiredTools ?? [])], (tool) => tool),
  options: strictest(run.options, shared.options),
});

export type MergedInput = VerifyInput & Required<Settings>;
