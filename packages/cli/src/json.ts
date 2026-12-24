import { InputError } from './validate.js';

export type Fields = Record<string, unknown>;

export const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new InputError(`not valid JSON: ${messageOf(error)}`);
  }
}

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/**
 * The records in a file: one per line for JSONL. A file that is one JSON value
 * is handed to `split`, which says whether an array is one record or many.
 */
export function records(text: string, split: (list: unknown[]) => unknown[]): unknown[] {
  const lines = text
    .split('\n')
    .map((line, i) => ({ line, number: i + 1 }))
    .filter(({ line }) => line.trim() !== '');
  const [first] = lines;
  if (!first) return [];
  if (lines.length === 1 || !isJson(first.line)) {
    const data = parseJson(text);
    return Array.isArray(data) ? split(data) : [data];
  }
  return lines.map(({ line, number }) => {
    try {
      return parseJson(line);
    } catch (error) {
      throw new InputError(`line ${number}: ${messageOf(error)}`);
    }
  });
}
