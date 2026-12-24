import type { Evaluation, Receipt, SuccessRule } from './types.js';

const FAILURE_STATUSES = new Set(['error', 'failed', 'failure']);
const MAX_SHOWN = 80;

type Structured = Record<string, unknown> | unknown[];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Tool output as data. JSON strings are parsed; anything else is returned as is. */
export function parseOutput(output: unknown): unknown {
  if (typeof output !== 'string') return output;
  const text = output.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return output;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return output;
  }
}

/** Splits "a.b[0].c" or "a.b.0.c" into keys. */
function splitPath(path: string): string[] {
  return path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((key) => key !== '');
}

/** Value at a path, or undefined when any step is missing. */
export function getPath(data: unknown, path: string): unknown {
  let current: unknown = data;
  for (const key of splitPath(path)) {
    if (Array.isArray(current)) {
      current = /^\d+$/.test(key) ? current[Number(key)] : undefined;
    } else if (isObject(current)) {
      current = Object.hasOwn(current, key) ? current[key] : undefined;
    } else {
      return undefined;
    }
  }
  return current;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
    );
  }
  return false;
}

/** A value as one short line of text. */
export function show(value: unknown, max = MAX_SHOWN): string {
  let text: string;
  try {
    text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  } catch {
    text = String(value);
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Ends a sentence without doubling punctuation the value already carries. */
export const sentence = (text: string): string => (/[.!?…]$/.test(text) ? text : `${text}.`);

const present = (v: unknown): boolean => v !== undefined && v !== null;

/** True for values that carry no error information: null, '', false, 0, [], {}. */
function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === false || v === 0) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  if (isObject(v)) return Object.keys(v).length === 0;
  return false;
}

function applyRule(tool: string, data: Structured, rule: SuccessRule): Evaluation {
  const actual = getPath(data, rule.path);
  switch (rule.kind) {
    case 'pathEquals':
      if (deepEqual(actual, rule.value)) {
        return { outcome: 'success', reason: `${tool} responded with ${rule.path}: ${show(actual)}.` };
      }
      return present(actual)
        ? { outcome: 'failure', reason: sentence(`${tool} responded with ${rule.path}: ${show(actual)}`) }
        : { outcome: 'failure', reason: `${tool} did not return ${rule.path}.` };
    case 'pathExists':
      return present(actual)
        ? { outcome: 'success', reason: `${tool} returned ${rule.path}.` }
        : { outcome: 'failure', reason: `${tool} did not return ${rule.path}.` };
    case 'pathAbsent':
      return present(actual)
        ? { outcome: 'failure', reason: sentence(`${tool} responded with ${rule.path}: ${show(actual)}`) }
        : { outcome: 'success', reason: `${tool} responded without ${rule.path}.` };
  }
}

function applyHeuristics(tool: string, data: Record<string, unknown>): Evaluation {
  const fail = (what: string): Evaluation => ({
    outcome: 'failure',
    reason: sentence(`${tool} responded with ${what}`),
  });
  if (data['success'] === false) return fail('success: false');
  if (data['ok'] === false) return fail('ok: false');
  if (!isEmpty(data['error'])) return fail(`an error: ${show(data['error'])}`);
  if (!isEmpty(data['errors'])) return fail(`errors: ${show(data['errors'])}`);
  const status = data['status'];
  if (typeof status === 'string' && FAILURE_STATUSES.has(status.trim().toLowerCase())) {
    return fail(`status: ${status.trim()}`);
  }
  if (data['success'] === true) return { outcome: 'success', reason: `${tool} responded with success: true.` };
  if (data['ok'] === true) return { outcome: 'success', reason: `${tool} responded with ok: true.` };
  return undetermined(tool);
}

const undetermined = (tool: string): Evaluation => ({
  outcome: 'undetermined',
  reason: `${tool} was called, but its response does not show whether it succeeded.`,
});

/**
 * Decides whether one tool call succeeded.
 *
 * 1. `error` set: failure.
 * 2. A success rule, when given, decides. Output that is not an object or
 *    array cannot be checked against a rule and is undetermined.
 * 3. Otherwise conservative heuristics on object output. When unsure the
 *    result is undetermined, never failure.
 *
 * Never throws, whatever the output is.
 */
export function evaluateReceipt(receipt: Receipt, rule?: SuccessRule): Evaluation {
  const tool = receipt.tool;
  if (typeof receipt.error === 'string' && receipt.error.trim() !== '') {
    return { outcome: 'failure', reason: sentence(`${tool} reported an error: ${show(receipt.error)}`) };
  }
  try {
    const data = parseOutput(receipt.output);
    if (rule) {
      return isObject(data) || Array.isArray(data) ? applyRule(tool, data, rule) : undetermined(tool);
    }
    return isObject(data) ? applyHeuristics(tool, data) : undetermined(tool);
  } catch {
    return undetermined(tool);
  }
}
