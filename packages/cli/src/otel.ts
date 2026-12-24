import type { Receipt } from '@onrecord/core';
import { receiptsByTraceFromOTel } from '@onrecord/core/adapters';
import type { Format } from './formats.js';
import { isObject, records, type Fields } from './json.js';
import { InputError } from './validate.js';

type Trace = { traceId: string; receipts: Receipt[] };

const HINT = '(is this otel? see --format)';

/** Signals that the collector's file exporter can write to the same file as traces. */
const OTHER_SIGNALS = ['resourceMetrics', 'resourceLogs', 'resourceProfiles'];

/** Attributes that only instrumentation of models and agents sets. */
const isAgentAttribute = (key: string): boolean => /^(gen_ai|openinference|ai|llm|traceloop)\./.test(key);

// Core skips what it cannot read, so the functions below refuse it first.

function refuseSnakeCase(value: Fields): void {
  if (Object.keys(value).some((key) => /^(resource_spans|scope_spans|trace_id|[a-z]+_value)$/.test(key))) {
    throw new InputError('OTLP with snake_case names is not read: export OTLP/JSON, which uses lowerCamelCase');
  }
}

/** The objects in `value[key]`. The list can be missing when it is empty, but not when something else is there. */
function listIn(value: unknown, key: string, others: string[]): Fields[] {
  if (!isObject(value)) throw new InputError(`"${key}" must be in an object ${HINT}`);
  refuseSnakeCase(value);
  const list = value[key];
  if (list === undefined && Object.keys(value).every((name) => others.includes(name))) return [];
  if (!Array.isArray(list)) throw new InputError(`"${key}" must be a list ${HINT}`);
  return list as Fields[];
}

/** The attributes of a span, as a `{ key, value }` list or a plain object. */
function attributesOf(span: Fields): Map<string, unknown> {
  const { attributes } = span;
  if (attributes === undefined || attributes === null) return new Map();
  if (isObject(attributes)) return new Map(Object.entries(attributes));
  if (!Array.isArray(attributes)) throw new InputError('"attributes" must be a list or an object');
  return new Map(
    attributes.map((entry: unknown) => {
      if (!isObject(entry) || typeof entry['key'] !== 'string') throw new InputError('"attributes" must hold keys and values');
      const { key, value } = entry;
      if (!isObject(value)) return [key, undefined];
      refuseSnakeCase(value);
      return [key, value['stringValue']];
    }),
  );
}

/** The trace a span belongs to, and whether the span is from a model, an agent or a tool. */
function readSpan(span: unknown): { traceId: string; relevant: boolean } {
  if (!isObject(span)) throw new InputError(`not a span ${HINT}`);
  refuseSnakeCase(span);
  const attributes = attributesOf(span);
  // Core decides which trace a span is in and what is a tool call.
  const [trace] = receiptsByTraceFromOTel([span]);
  if (trace?.traceId === undefined) throw new InputError(`not a span, or it has no trace id ${HINT}`);
  const isCall = trace.receipts.length > 0;
  if (!isCall && (attributes.get('traceloop.span.kind') === 'tool' || attributes.has('gen_ai.tool.name'))) {
    throw new InputError('a tool span in a form that is not read (see docs/adapters.md)');
  }
  return { traceId: trace.traceId, relevant: isCall || [...attributes.keys()].some(isAgentAttribute) };
}

/** The spans in one export, or the item itself when it is a span. */
function spansIn(item: unknown): unknown[] {
  if (!isObject(item)) throw new InputError(`not an OTLP/JSON export or a span ${HINT}`);
  refuseSnakeCase(item);
  if (!('resourceSpans' in item)) return OTHER_SIGNALS.some((key) => key in item) ? [] : [item];
  return listIn(item, 'resourceSpans', [])
    .flatMap((resource) => listIn(resource, 'scopeSpans', ['resource', 'schemaUrl']))
    .flatMap((group) => listIn(group, 'spans', ['scope', 'schemaUrl']));
}

function parse(text: string): unknown[] {
  try {
    return records(text, (list) => list);
  } catch (error) {
    const isBinary = /[\0-\x08\x0e-\x1f\ufffd]/.test(text) && !/^\s*[[{]\s*["{[]/.test(text);
    if (!isBinary) throw error;
    throw new InputError('not JSON: OTLP protobuf and compressed files are not read, export OTLP/JSON');
  }
}

/**
 * One run per trace, over the whole file: exporters write a trace in several
 * parts. A trace without a model, agent or tool span is not an agent's run, so
 * it is counted and not checked. One with a model or agent span but no tool
 * call is checked: that is what an agent that only says it acted looks like.
 */
export const otel: Format = {
  split(text) {
    const items = parse(text);
    if (items.length === 0) return { runs: [] };
    const relevant = new Set<string>();
    const all = new Set<string>();
    items.forEach((item, i) => {
      try {
        for (const span of spansIn(item)) {
          const read = readSpan(span);
          all.add(read.traceId);
          if (read.relevant) relevant.add(read.traceId);
        }
      } catch (error) {
        throw error instanceof InputError ? new InputError(`item ${i + 1}: ${error.message}`) : error;
      }
    });
    if (all.size === 0) throw new InputError('no spans found');
    if (relevant.size === 0) throw new InputError(`none of its traces (${all.size}) has a model, agent or tool span`);
    const runs = receiptsByTraceFromOTel(items).filter(({ traceId }) => traceId !== undefined && relevant.has(traceId));
    return { runs, skippedTraces: all.size - runs.length };
  },
  traceId: (run) => (run as Trace).traceId,
  read: (run) => ({ claims: [], receipts: (run as Trace).receipts }),
};
