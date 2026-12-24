import { InputError } from './validate.js';

/**
 * Turns the text of one file into runs. Results are validated by the caller,
 * so a format only has to map its input to core's `VerifyInput` form.
 */
export type Format = (text: string) => unknown[];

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

/** One run, a JSON array of runs, or JSONL with one run per line. */
const onrecord: Format = (text) => {
  const lines = text
    .split('\n')
    .map((line, i) => ({ line, number: i + 1 }))
    .filter(({ line }) => line.trim() !== '');
  const [first] = lines;
  if (!first) return [];
  if (lines.length === 1 || !isJson(first.line)) {
    const data = parseJson(text);
    return Array.isArray(data) ? data : [data];
  }
  return lines.map(({ line, number }) => {
    try {
      return parseJson(line);
    } catch (error) {
      throw new InputError(`line ${number}: ${messageOf(error)}`);
    }
  });
};

/** Add an input format here. */
export const formats = { onrecord } satisfies Record<string, Format>;
