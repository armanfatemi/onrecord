import { isDecimal, isObject, type Recorded } from './arguments.js';
import { isInexact } from './evaluate.js';

/** Data below this depth is not looked at here, which can only add candidates. */
const MAX_DEPTH = 20;

/**
 * A text that is the same for any two values that `sameInput` calls the same.
 * Other values can share it too, so it only narrows down what to compare.
 */
export function fingerprint(value: unknown, depth = 0): string {
  if (typeof value === 'object' && value !== null) {
    if (depth === MAX_DEPTH) return '…';
    if (Array.isArray(value)) return `[${value.map((item) => fingerprint(item, depth + 1)).join()}]`;
    const fields = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${fingerprint(item, depth + 1)}`);
    return `{${fields.sort().join()}}`;
  }
  // A number and the text that writes it are the same; see `sameInput`.
  const number = isDecimal(value) ? Number(value) : value;
  return JSON.stringify(String(isInexact(number) ? number : value));
}

const isDeep = (value: unknown, depth = 0): boolean =>
  typeof value === 'object' &&
  value !== null &&
  (depth === MAX_DEPTH || Object.values(value).some((item) => isDeep(item, depth + 1)));

/** Every value in an object that is not an object itself, as its top-level key and a text for its path and value. */
function leaves(object: Record<string, unknown>, path = '', top?: string, depth = 0): Array<[top: string, leaf: string]> {
  if (depth === MAX_DEPTH) return [];
  return Object.entries(object).flatMap(([key, value]) => {
    const [name, first] = [`${path}${JSON.stringify(key)}`, top ?? key];
    return isObject(value)
      ? leaves(value, `${name}.`, first, depth + 1)
      : [[first, `${name}=${fingerprint(value)}`] as [string, string]];
  });
}

/** Calls whose inputs are written the same. */
export type InputGroup = Recorded & { id: number; calls: number[] };

/** Adds to the list at a key. */
export function add<T>(lists: Map<string, T[]>, key: string, item: T): void {
  const list = lists.get(key);
  if (list) list.push(item);
  else lists.set(key, [item]);
}

/**
 * Prepares calls for `compareInput`. The result returns, for claimed arguments,
 * the groups of calls that could match them; all others have a difference.
 */
export function groupInputs(calls: Recorded[]): (claimed: unknown) => InputGroup[] {
  const groups = new Map<string, InputGroup>();
  calls.forEach(({ input, missing }, call) => {
    const text = `${[...missing].join()} ${asText(input) ?? `call ${call}`}`;
    const group = groups.get(text);
    if (group) group.calls.push(call);
    else groups.set(text, { input, missing, id: groups.size, calls: [call] });
  });

  const all = [...groups.values()];
  const unreadable = all.filter(({ input }) => !isObject(input));
  const byLeaf = new Map<string, InputGroup[]>();
  for (const group of all) {
    if (isObject(group.input)) for (const [, leaf] of leaves(group.input)) add(byLeaf, leaf, group);
  }

  const lacking = new Map<string, InputGroup[]>();
  /** The groups that may have had this argument without the record showing it. */
  const mayHaveHad = (key: string): InputGroup[] => {
    const known = lacking.get(key);
    if (known) return known;
    const found = all.filter(({ input, missing }) => missing.has(key) && isObject(input) && !Object.hasOwn(input, key));
    lacking.set(key, found);
    return found;
  };

  return (claimed) => {
    if (!isObject(claimed) || isDeep(claimed)) return all;
    let fewest = all;
    for (const [top, leaf] of leaves(claimed)) {
      const [having, maybe] = [byLeaf.get(leaf) ?? [], mayHaveHad(top)];
      const size = unreadable.length + having.length + maybe.length;
      if (size < fewest.length) fewest = [...unreadable, ...having, ...maybe];
    }
    // In one order, so that claims with the same matches are seen to have them.
    return fewest === all ? all : fewest.sort((a, b) => a.id - b.id);
  };
}

/** Plain data as JSON, or undefined when it is nested too deeply. */
export function asText(value: unknown): string | undefined {
  try {
    return JSON.stringify(value) ?? 'undefined';
  } catch {
    return undefined;
  }
}
