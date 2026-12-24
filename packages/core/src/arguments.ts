import { getPath, isInexact, isPath, parseOutput, show } from './evaluate.js';

/**
 * How a call's recorded input compares with the claimed arguments.
 * 'unknown' means the record does not allow a comparison.
 */
export type Comparison =
  | { result: 'match' }
  | { result: 'unknown'; why: string }
  | { result: 'mismatch'; count: number; difference: () => string };

/** A call's plain input, and the names of top-level arguments the record may have left out. */
export type Recorded = { input: unknown; missing: ReadonlySet<string> };

export const isObject = (v: unknown): v is Record<string, unknown> =>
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

/** 'unknown': equal as far as can be seen, but with numbers that may have been rounded; see `isInexact`. */
type Equality = 'same' | 'unknown' | 'different';

export const isDecimal = (v: unknown): v is string => typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v);

/** Compares two values that are not both lists or both objects. `20` and `"20"` are the same. */
function compareScalars(a: unknown, b: unknown): Equality {
  if (a === b) return isInexact(a) ? 'unknown' : 'same';
  const [text, number] = typeof a === 'string' ? [a, b] : [b, a];
  if (!isDecimal(text) || typeof number !== 'number') return 'different';
  if (isInexact(number)) return Number(text) === number ? 'unknown' : 'different';
  return String(number) === text ? 'same' : 'different';
}

function compareValues(a: unknown, b: unknown): Equality {
  let pairs: Array<[unknown, unknown]>;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return 'different';
    pairs = a.map((item, i) => [item, b[i]]);
  } else if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length || !keys.every((key) => Object.hasOwn(b, key))) return 'different';
    pairs = keys.map((key) => [a[key], b[key]]);
  } else {
    return compareScalars(a, b);
  }
  let equality: Equality = 'same';
  for (const [x, y] of pairs) {
    const next = compareValues(x, y);
    if (next === 'different') return next;
    if (next === 'unknown') equality = next;
  }
  return equality;
}

function compareInputs(a: unknown, b: unknown): Equality {
  try {
    return compareValues(a, b);
  } catch {
    return 'different'; // Nested too deeply to compare.
  }
}

/**
 * True when two plain inputs show no difference, whatever the order of their
 * keys. Whole numbers above Number.MAX_SAFE_INTEGER may still differ, because
 * reading them from JSON rounds them.
 */
export const sameInput = (a: unknown, b: unknown): boolean => compareInputs(a, b) !== 'different';

/** Like `sameInput`, but false when a number may have been rounded. */
export const surelySameInput = (a: unknown, b: unknown): boolean => compareInputs(a, b) === 'same';

/**
 * True when two plain inputs are the same, or could be: arguments named in
 * `unrecorded` that `partial` lacks are not counted as a difference.
 */
export function maySameInput(full: unknown, partial: unknown, unrecorded: ReadonlySet<string>): boolean {
  if (!isObject(full) || !isObject(partial)) return sameInput(full, partial);
  const known = Object.entries(full).filter(([key]) => !unrecorded.has(key) || Object.hasOwn(partial, key));
  return sameInput(Object.fromEntries(known), partial);
}

/** An input without the named top-level arguments. */
export const withoutArguments = (input: unknown, names: ReadonlySet<string>): unknown =>
  isObject(input) ? Object.fromEntries(Object.entries(input).filter(([key]) => !names.has(key))) : input;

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
  if (!paths.every(isPath)) return undefined;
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

const says = (name: string, value: unknown): string => `but the claim says ${name}: ${quoted(value)}`;

/**
 * Checks that a call's input contains every claimed argument. Both sides must
 * come from `plainInput`. `unrecorded` names top-level arguments that the
 * record may leave out.
 */
export function compareInput(claimed: unknown, actual: unknown, unrecorded: ReadonlySet<string>): Comparison {
  if (!isObject(claimed)) return { result: 'unknown', why: 'the claimed arguments are not readable' };
  if (!isObject(actual)) return { result: 'unknown', why: 'its arguments were not recorded' };
  const lost: string[] = [];
  const unsure: string[] = [];
  let count = 0;
  let first: (() => string) | undefined;
  const differs = (difference: () => string): void => {
    count++;
    first ??= difference;
  };

  const compare = (wanted: Record<string, unknown>, found: Record<string, unknown>, prefix: string): void => {
    for (const key of Object.keys(wanted)) {
      const value = wanted[key];
      const other = found[key];
      if (!Object.hasOwn(found, key)) {
        if (prefix === '' && unrecorded.has(key)) lost.push(key);
        else differs(() => `without ${prefix}${key}, ${says(`${prefix}${key}`, value)}`);
      } else if (isObject(value) && isObject(other)) {
        compare(value, other, `${prefix}${key}.`);
      } else {
        const equality = compareValues(value, other);
        if (equality === 'unknown') unsure.push(`${prefix}${key}`);
        if (equality === 'different') {
          differs(() => `with ${prefix}${key}: ${quoted(other)}, ${says(`${prefix}${key}`, value)}`);
        }
      }
    }
  };
  try {
    compare(claimed, actual, '');
  } catch {
    return { result: 'unknown', why: 'its arguments are nested too deeply to compare' };
  }
  if (first) return { result: 'mismatch', count, difference: first };
  if (lost.length > 0) return { result: 'unknown', why: `the record leaves out ${lost.join(', ')}` };
  if (unsure.length > 0) return { result: 'unknown', why: `numbers this large are not exact in ${unsure.join(', ')}` };
  return { result: 'match' };
}
