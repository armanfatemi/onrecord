import { getPath, parseOutput, show } from './evaluate.js';

/**
 * How a call's recorded input compares with the claimed arguments.
 * 'unknown' means the record does not allow a comparison.
 */
export type Comparison =
  | { result: 'match' }
  | { result: 'unknown'; why: string }
  | { result: 'mismatch'; count: number; difference: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Tool input as plain JSON data. JSON strings are parsed. Undefined when there
 * is no input, or when it cannot be written as JSON (cyclic input, for example).
 */
export function plainInput(input: unknown): unknown {
  try {
    const parsed = parseOutput(input);
    if (parsed === null || (typeof parsed === 'string' && parsed.trim() === '')) return undefined;
    const json = JSON.stringify(parsed) as string | undefined;
    return json === undefined ? undefined : (JSON.parse(json) as unknown);
  } catch {
    return undefined;
  }
}

const isDecimalOf = (text: unknown, number: unknown): boolean =>
  typeof text === 'string' && typeof number === 'number' && /^-?\d+(\.\d+)?$/.test(text) && String(number) === text;

const sameScalar = (a: unknown, b: unknown): boolean => a === b || isDecimalOf(a, b) || isDecimalOf(b, a);

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => same(item, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
  }
  return sameScalar(a, b);
}

/** True when two plain inputs are the same, whatever the order of their keys. */
export function sameInput(a: unknown, b: unknown): boolean {
  try {
    return same(a, b);
  } catch {
    return false; // Nested too deeply to compare.
  }
}

/**
 * True when two plain inputs are the same, or could be: arguments named in
 * `unrecorded` that `partial` lacks are not counted as a difference.
 */
export function maySameInput(full: unknown, partial: unknown, unrecorded: ReadonlySet<string>): boolean {
  if (!isObject(full) || !isObject(partial)) return sameInput(full, partial);
  const known = Object.entries(full).filter(([key]) => !unrecorded.has(key) || Object.hasOwn(partial, key));
  return sameInput(Object.fromEntries(known), partial);
}

/** False when nothing was recorded, or when an argument named in `unrecorded` is absent and may have been left out. */
export function isFullyRecorded(input: unknown, unrecorded: ReadonlySet<string>): boolean {
  if (input === undefined) return false;
  return !isObject(input) || [...unrecorded].every((key) => Object.hasOwn(input, key));
}

/**
 * The values at the paths of a rule's `identity`. 'missing' when the input lacks
 * one or has null there. Undefined when the paths do not identify anything: an
 * empty path would stand for the whole input, and an empty list for any input.
 */
export function identityOf(input: unknown, paths: unknown): unknown[] | 'missing' | undefined {
  if (!Array.isArray(paths) || paths.length === 0) return undefined;
  if (!paths.every((path): path is string => typeof path === 'string' && /[^.\s]/.test(path))) return undefined;
  const values = paths.map((path) => getPath(input, path) ?? null);
  return values.includes(null) ? 'missing' : values;
}

/** How many separate values the claim names. More values make a more specific claim. */
export function countValues(value: unknown): number {
  try {
    if (!isObject(value)) return 1;
    return Object.values(value).reduce<number>((sum, item) => sum + countValues(item), 0);
  } catch {
    return 1;
  }
}

const quoted = (value: unknown): string => (typeof value === 'string' ? `"${show(value)}"` : show(value));

/** One phrase per claimed value the call does not have. */
function differences(claimed: Record<string, unknown>, actual: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(claimed).flatMap(([key, value]) => {
    const name = `${prefix}${key}`;
    if (!Object.hasOwn(actual, key)) return [`without ${name}, but the claim says ${name}: ${quoted(value)}`];
    const found = actual[key];
    if (isObject(value) && isObject(found)) return differences(value, found, `${name}.`);
    return same(value, found) ? [] : [`with ${name}: ${quoted(found)}, but the claim says ${name}: ${quoted(value)}`];
  });
}

/**
 * Checks that a call's input contains every claimed argument. Both sides must
 * come from `plainInput`. `unrecorded` names top-level arguments that the
 * record may leave out.
 */
export function compareInput(claimed: unknown, actual: unknown, unrecorded: ReadonlySet<string>): Comparison {
  if (!isObject(claimed)) return { result: 'unknown', why: 'the claimed arguments are not readable' };
  if (!isObject(actual)) return { result: 'unknown', why: 'its arguments were not recorded' };
  try {
    const lost = Object.keys(claimed).filter((key) => unrecorded.has(key) && !Object.hasOwn(actual, key));
    const checkable = Object.fromEntries(Object.entries(claimed).filter(([key]) => !lost.includes(key)));
    const found = differences(checkable, actual);
    if (found[0] !== undefined) return { result: 'mismatch', count: found.length, difference: found[0] };
    return lost.length > 0 ? { result: 'unknown', why: `the record leaves out ${lost.join(', ')}` } : { result: 'match' };
  } catch {
    return { result: 'unknown', why: 'its arguments are nested too deeply to compare' };
  }
}
