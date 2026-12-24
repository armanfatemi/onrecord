import { parseOutput } from '../evaluate.js';
import type { Receipt } from '../types.js';

export type Dict = Record<string, unknown>;

export const isObject = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The objects in a list. Anything else, including a value that is not a list, is left out. */
export const objects = (v: unknown): Dict[] => (Array.isArray(v) ? v.filter(isObject) : []);

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

/** Arguments sent as a JSON string, parsed. Kept as the raw string when they do not parse. */
export function parseArguments(args: unknown): unknown {
  if (typeof args !== 'string') return args;
  try {
    return JSON.parse(args) as unknown;
  } catch {
    return args;
  }
}

/**
 * Tool result content as data. The text parts of a list are joined with
 * newlines, and other parts next to them are left out. A list without text is
 * kept as it is. Text that holds a JSON object or list is parsed.
 */
export function flatten(content: unknown): unknown {
  if (!Array.isArray(content)) return parseOutput(content);
  const texts = content
    .map((part: unknown) => (isObject(part) ? part['text'] : part))
    .filter((part) => typeof part === 'string');
  return texts.length > 0 ? parseOutput(texts.join('\n')) : content;
}

/** Text for `Receipt.error`. Never empty, because an empty error counts as no error. */
export function errorText(detail: unknown, fallback = 'the tool failed'): string {
  if (isObject(detail)) {
    const inner = text(detail['message']) ?? text(detail['error']);
    if (inner !== undefined) return inner;
    if (isObject(detail['error'])) return errorText(detail['error']['message'], fallback);
  }
  if (typeof detail !== 'object') return text(detail) ?? fallback;
  try {
    const json = JSON.stringify(detail);
    return json === 'null' || json === '{}' || json === '[]' ? fallback : json;
  } catch {
    return fallback;
  }
}

export type CallInfo = { id: unknown; tool: unknown; input?: unknown };
export type ResultInfo = { id: unknown; tool?: unknown; output?: unknown; error?: string | undefined };

type Entry = { id: string | undefined; tool: string; input: unknown; turn: number; result?: ResultInfo };

/** Collects calls and results in the order they happened and joins them. */
export class Recorder {
  private readonly entries: Entry[] = [];
  private readonly byId = new Map<string | undefined, Entry[]>();
  /** Goes up when a call follows a result. Calls made in parallel share a turn. */
  private turn = 0;
  private sawResult = false;

  call({ id, tool, input }: CallInfo): void {
    if (this.sawResult) this.turn++;
    this.sawResult = false;
    const entry: Entry = { id: text(id), tool: text(tool) ?? 'unknown tool', input, turn: this.turn };
    this.entries.push(entry);
    const same = this.byId.get(entry.id);
    if (same) same.push(entry);
    else this.byId.set(entry.id, [entry]);
  }

  result(result: ResultInfo): void {
    this.sawResult = true;
    const entry = this.find(text(result.id), text(result.tool));
    // A result sent again replaces the earlier one, but never hides an error.
    if (entry && entry.result?.error === undefined) entry.result = result;
  }

  /**
   * The call a result belongs to. Ids can be missing or used twice, so only the
   * latest turn with that id counts, and results are given out in call order.
   * When the candidates are different tools and the result names none, the
   * answer would be a guess: the result is dropped.
   */
  private find(id: string | undefined, tool: string | undefined): Entry | undefined {
    const same = this.byId.get(id) ?? [];
    const turn = id === undefined ? this.turn : same.at(-1)?.turn;
    let group = same.filter((entry) => entry.turn === turn);
    if (tool !== undefined && (id === undefined || group.length > 1)) group = group.filter((entry) => entry.tool === tool);
    if (id !== undefined && group.length === 1) return group[0];
    const open = group.filter((entry) => entry.result === undefined);
    return open.every((entry) => entry.tool === open[0]?.tool) ? open[0] : undefined;
  }

  /**
   * One receipt per call, in call order. The id is the provider's. A repeated id
   * gets "#2", "#3", and a missing one becomes "call-<index>".
   */
  receipts(): Receipt[] {
    const taken = new Set<string>();
    return this.entries.map((entry, index) => {
      const base = entry.id ?? `call-${index}`;
      const free = (id: string) => !taken.has(id) && (id === entry.id || !this.byId.has(id));
      let id = base;
      for (let n = 2; !free(id); n++) id = `${base}#${n}`;
      taken.add(id);

      const receipt: Receipt = { id, tool: entry.tool };
      if (entry.input !== undefined) receipt.input = entry.input;
      if (entry.result?.output !== undefined) receipt.output = entry.result.output;
      if (entry.result?.error !== undefined) receipt.error = entry.result.error;
      return receipt;
    });
  }
}

/** Reads each object in a list. One that throws, such as a class with a failing getter, is skipped. */
export function record(items: unknown, read: (item: Dict, recorder: Recorder) => void): Receipt[] {
  const recorder = new Recorder();
  for (const item of objects(items)) {
    try {
      read(item, recorder);
    } catch {
      // Not readable, so not recognisable.
    }
  }
  return recorder.receipts();
}
