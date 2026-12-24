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

type Entry = { id: string | undefined; tool: string; input: unknown; result?: ResultInfo };

/** Calls to one tool. Results are given out in order, so those from `next` on have none yet. */
type Queue = { entries: Entry[]; next: number };

/** The calls of one turn that share an id, or that have none. */
type Group = { turn: number; size: number; byTool: Map<string, Queue>; open: Set<Queue> };

/** Collects calls and results in the order they happened and joins them. */
export class Recorder {
  private readonly entries: Entry[] = [];
  /** Only the latest turn that used an id, because results go to no other. */
  private readonly latest = new Map<string | undefined, Group>();
  /** Calls made in parallel share a turn. */
  private turn = 0;
  private turnEnded = false;

  /** Ends the turn, as does a result. Call it at each step or assistant message. */
  endTurn(): void {
    this.turnEnded = true;
  }

  call({ id, tool, input }: CallInfo): void {
    if (this.turnEnded) this.turn++;
    this.turnEnded = false;
    const entry: Entry = { id: text(id), tool: text(tool) ?? 'unknown tool', input };
    this.entries.push(entry);

    let group = this.latest.get(entry.id);
    if (group?.turn !== this.turn) {
      group = { turn: this.turn, size: 0, byTool: new Map(), open: new Set() };
      this.latest.set(entry.id, group);
    }
    let queue = group.byTool.get(entry.tool);
    if (!queue) group.byTool.set(entry.tool, (queue = { entries: [], next: 0 }));
    group.size++;
    queue.entries.push(entry);
    group.open.add(queue);
  }

  result(result: ResultInfo): void {
    this.endTurn();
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
    const group = this.latest.get(id);
    if (!group || (id === undefined && group.turn !== this.turn)) return undefined;
    let queue: Queue | undefined;
    if (tool !== undefined && (id === undefined || group.size > 1)) queue = group.byTool.get(tool);
    else [queue] = group.size === 1 ? group.byTool.values() : group.open.size === 1 ? group.open : [];
    if (!queue) return undefined;

    const entry = queue.entries[queue.next];
    // Its only call was answered before: this is a second result for it.
    if (!entry) return id !== undefined && queue.entries.length === 1 ? queue.entries[0] : undefined;
    if (++queue.next === queue.entries.length) group.open.delete(queue);
    return entry;
  }

  /**
   * One receipt per call, in call order. The id is the provider's. A repeated id
   * gets "#2", "#3", and a missing one becomes "call-<index>".
   */
  receipts(): Receipt[] {
    const taken = new Set<string>();
    /** The next number to try for a repeated id. */
    const numbers = new Map<string, number>();
    return this.entries.map((entry, index) => {
      const base = entry.id ?? `call-${index}`;
      const free = (id: string) => !taken.has(id) && (id === entry.id || !this.latest.has(id));
      let id = base;
      for (let n = numbers.get(base) ?? 2; !free(id); n++) {
        id = `${base}#${n}`;
        numbers.set(base, n + 1);
      }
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
