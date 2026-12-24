import { plainInput, sameInput } from '../arguments.js';
import { parseOutput } from '../evaluate.js';
import type { Receipt } from '../types.js';
import { errorText, flatten, isObject, objects, Recorder, type Dict } from './shared.js';

/**
 * What the OpenTelemetry functions accept: OTLP/JSON, a list of OTLP/JSON
 * exports, or a list of spans.
 */
export type OTelInput = readonly unknown[] | { readonly resourceSpans?: readonly unknown[] };

/** The tool calls of one trace. `traceId` is undefined for spans that name no trace. */
export type TraceReceipts = { traceId: string | undefined; receipts: Receipt[] };

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

const tryOr = <T>(read: () => T, fallback: T): T => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

// Attributes

/** OTLP/JSON writes each value with its type. An integer too big for a number stays a string. */
function anyValue(value: unknown): unknown {
  if (!isObject(value)) return undefined;
  if ('intValue' in value) {
    const n = Number(value['intValue']);
    return Number.isSafeInteger(n) ? n : value['intValue'];
  }
  if (isObject(value['arrayValue'])) return objects(value['arrayValue']['values']).map(anyValue);
  if (isObject(value['kvlistValue'])) {
    return Object.fromEntries(objects(value['kvlistValue']['values']).map((entry) => [entry['key'], anyValue(entry['value'])]));
  }
  // An empty AnyValue is null.
  return value['stringValue'] ?? value['boolValue'] ?? value['doubleValue'] ?? value['bytesValue'] ?? null;
}

type Attributes = (key: string) => unknown;

/** Looks up an attribute in a `{ key, value }` list or a plain object. OpenInference's mark for hidden content counts as absent. */
const attributesOf = (source: unknown): Attributes => (key) =>
  tryOr(() => {
    const value = Array.isArray(source)
      ? anyValue(objects(source).find((entry) => entry['key'] === key)?.['value'])
      : isObject(source)
        ? source[key]
        : undefined;
    return value === '__REDACTED__' || value === null ? undefined : value;
  }, undefined);

const firstOf = (attributes: Attributes, keys: string[]): unknown => {
  for (const key of keys) {
    const value = attributes(key);
    if (value !== undefined) return value;
  }
  return undefined;
};

/** Content written as JSON, as data. Text that was itself written as JSON is opened too. */
function parseContent(value: unknown): unknown {
  if (typeof value !== 'string' || !value.startsWith('"')) return parseOutput(value);
  return tryOr(() => parseOutput(JSON.parse(value)), value);
}

// Times

const digits = (v: unknown): bigint | undefined => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? BigInt(Math.trunc(v)) : undefined;
  return typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : undefined;
};

/** A time in nanoseconds: digits, [seconds, nanoseconds], a Date or ISO text. */
function nanoseconds(time: unknown): bigint | undefined {
  if (Array.isArray(time)) {
    const [seconds, nanos] = [digits(time[0]), digits(time[1])];
    return seconds === undefined || nanos === undefined ? undefined : seconds * 1_000_000_000n + nanos;
  }
  if (time instanceof Date) return nanoseconds(time.getTime());
  if (typeof time === 'number') {
    // The size tells the unit: milliseconds, microseconds (console exporter) or nanoseconds.
    if (Math.abs(time) < 1e14) return digits(time * 1e6);
    return digits(Math.abs(time) < 1e17 ? time * 1e3 : time);
  }
  // Date.parse drops digits after the milliseconds. The first part stops at the dot, because an offset has a colon too.
  const iso = typeof time === 'string' ? /^([^.]+:\d\d)(?:\.(\d+))?(\D.*)?$/.exec(time) : null;
  if (!iso) return digits(time);
  const seconds = digits(Date.parse(`${iso[1]}${iso[3] ?? ''}`));
  return seconds === undefined ? undefined : seconds * 1_000_000n + BigInt((iso[2] ?? '').padEnd(9, '0').slice(0, 9));
}

/** Earliest first. Unknown times go last, and ties keep the order of the input. */
const byStart = (a: { start: bigint | undefined }, b: { start: bigint | undefined }): number => {
  if (a.start === b.start) return 0;
  if (a.start === undefined) return 1;
  if (b.start === undefined) return -1;
  return a.start < b.start ? -1 : 1;
};

// Spans

type Call = {
  start: bigint | undefined;
  spanId: string | undefined;
  id: string | undefined;
  tool: string | undefined;
  input: unknown;
  output: unknown;
  error: string | undefined;
  isMCP: boolean;
  /** The span that describes the same call and is reported in place of this one. */
  owner?: Call;
  /** The last of the spans this one is reported for. */
  inner?: Call;
};

type Span = {
  traceId: string | undefined;
  spanId: string | undefined;
  parentId: string | undefined;
  start: bigint | undefined;
  /** A model or agent span. Tool calls below it are new decisions. */
  decides: boolean;
  call: Call | undefined;
};

/** Python writes ids as "0x...". */
const spanId = (v: unknown): string | undefined => text(v)?.replace(/^0x/, '');

function errorOf(span: Dict, attributes: Attributes): string | undefined {
  const status = isObject(span['status']) ? span['status'] : {};
  const code = status['code'] ?? status['status_code'];
  const exception = objects(span['events']).find((event) => event['name'] === 'exception');
  const type = text(attributes('error.type'));
  if (code !== 2 && code !== 'STATUS_CODE_ERROR' && code !== 'ERROR' && !exception && type === undefined) return undefined;
  const thrown = attributesOf(exception?.['attributes']);
  const detail = [status['message'], status['description'], thrown('exception.message'), thrown('exception.type')].find(text);
  return errorText(detail ?? (type === '_OTHER' ? undefined : type));
}

/**
 * The GenAI conventions wrap a result as `{ value, parts }` since after v0.1.0.
 * Before that, the result was recorded as it is.
 */
function unwrapResult(result: unknown): unknown {
  if (!isObject(result)) return result;
  const { value, parts } = result;
  const keys = Object.keys(result);
  if (keys.length === 0 || keys.some((key) => key !== 'value' && key !== 'parts')) return result;
  if ('parts' in result && !(Array.isArray(parts) && parts.every((part) => isObject(part) && typeof part['type'] === 'string'))) return result;
  if (value !== undefined && value !== null) return parseOutput(value);
  if (parts === undefined) return value;
  return flatten(objects(parts).map((part) => (part['type'] === 'text' ? { text: part['content'] } : part)));
}

/** The fields of a LangChain ToolMessage, in the ways its instrumentations write one. */
function toolMessage(output: unknown): Dict | undefined {
  if (!isObject(output)) return undefined;
  const { kwargs, data } = output;
  const fields = isObject(kwargs) ? kwargs : isObject(data) ? data : output;
  return typeof fields['tool_call_id'] === 'string' && 'content' in fields ? fields : undefined;
}

/** The tool call a span describes, if it does. One span may carry the attributes of several conventions. */
function callOf(span: Dict, attributes: Attributes, scope: string): Omit<Call, 'start' | 'spanId'> | undefined {
  const isMCP = attributes('mcp.method.name') === 'tools/call';
  const isGenAI = isMCP || attributes('gen_ai.operation.name') === 'execute_tool';
  const isOpenInference = attributes('openinference.span.kind') === 'TOOL';
  const isAISDK = attributes('ai.operationId') === 'ai.toolCall' || attributes('ai.toolCall.name') !== undefined;
  if (!isGenAI && !isOpenInference && !isAISDK) return undefined;

  const name = isGenAI || isOpenInference ? text(span['name'])?.replace(/^(execute_tool|tools\/call)\s*/, '') : undefined;
  const input = parseContent(firstOf(attributes, ['gen_ai.tool.call.arguments', 'input.value', 'ai.toolCall.args']));

  const result = attributes('gen_ai.tool.call.result');
  let output = parseContent(result ?? firstOf(attributes, ['output.value', 'ai.toolCall.result']));
  // The AI SDK (scope "gen_ai") records the tool's own output, never the wrapper.
  if (result !== undefined && scope !== 'gen_ai') output = unwrapResult(output);
  // LangChain's instrumentation for JS writes output that is not text as { output }.
  if (/langchain/i.test(scope) && isObject(output) && 'output' in output && Object.keys(output).length === 1) {
    output = parseOutput(output['output']);
  }
  let error = errorOf(span, attributes);
  const message = toolMessage(output);
  if (message) {
    output = flatten(message['content']);
    if (message['status'] === 'error') error ??= errorText(output);
  }

  return {
    id: text(firstOf(attributes, ['gen_ai.tool.call.id', 'tool_call.id', 'tool.id', 'ai.toolCall.id'])) ?? text(message?.['tool_call_id']),
    tool: text(firstOf(attributes, ['gen_ai.tool.name', 'tool.name', 'ai.toolCall.name'])) ?? text(name),
    input,
    output,
    error,
    isMCP,
  };
}

function readSpan(span: Dict, scopeName: unknown): Span {
  const attributes = attributesOf(span['attributes']);
  const own = span['spanContext'];
  const context: unknown = typeof own === 'function' ? own.call(span) : (own ?? span['context']);
  const { traceId, trace_id, spanId: contextId, span_id } = isObject(context) ? context : {};
  const parent = isObject(span['parentSpanContext']) ? span['parentSpanContext']['spanId'] : undefined;
  const scope = scopeName ?? (isObject(span['instrumentationScope']) ? span['instrumentationScope']['name'] : undefined);

  const nano = span['startTimeUnixNano'];
  const start = nano === undefined ? nanoseconds(span['startTime'] ?? span['start_time'] ?? span['timestamp']) : (digits(nano) ?? nanoseconds(nano));
  const id = spanId(span['spanId'] ?? contextId ?? span_id ?? span['id']);
  const operation = text(attributes('gen_ai.operation.name')) ?? text(attributes('ai.operationId'));
  const kind = attributes('openinference.span.kind');
  const call = callOf(span, attributes, text(scope) ?? '');
  return {
    traceId: spanId(span['traceId'] ?? traceId ?? trace_id),
    spanId: id,
    parentId: spanId(parent ?? span['parentSpanId'] ?? span['parent_id']),
    start,
    decides: call === undefined && (operation !== undefined || kind === 'LLM' || kind === 'AGENT'),
    call: call && { ...call, start, spanId: id },
  };
}

function readSpans(input: unknown): Span[] {
  const spans: Span[] = [];
  const add = (list: unknown, scope?: unknown): void => {
    for (const span of objects(list)) {
      const read = tryOr(() => readSpan(span, scope), undefined);
      if (read) spans.push(read);
    }
  };
  for (const item of objects(Array.isArray(input) ? input : [input])) {
    const resources = tryOr(() => item['resourceSpans'], undefined);
    if (resources === undefined) add([item]);
    for (const resource of objects(resources)) {
      for (const group of objects(resource['scopeSpans'])) {
        add(group['spans'], isObject(group['scope']) ? group['scope']['name'] : undefined);
      }
    }
  }
  return spans;
}

// Nested spans

/**
 * Whether a tool span and one inside it describe the same call, as with a
 * framework's span around the span of an MCP client. A tool can also call
 * itself, so call ids and arguments must agree when both spans have them.
 */
function isSameCall(outer: Call, inner: Call): boolean {
  if (outer.tool === undefined || inner.tool === undefined) return false;
  if (outer.id !== undefined && inner.id !== undefined) return outer.id === inner.id && outer.tool.endsWith(inner.tool);
  // Clients name MCP tools "mcp__<server>__<tool>".
  if (outer.tool !== inner.tool && !(inner.isMCP && outer.tool.endsWith(`__${inner.tool}`))) return false;
  const [a, b] = [plainInput(outer.input), plainInput(inner.input)];
  return a === undefined || b === undefined || sameInput(a, b);
}

/** One entry per tool call, in order of start time. */
function callsOf(spans: Span[]): Call[] {
  const keyOf = (traceId: string | undefined, id: string) => JSON.stringify([traceId, id]);
  const byId = new Map<string, Span>();
  for (const span of spans) {
    if (span.spanId === undefined) continue;
    const key = keyOf(span.traceId, span.spanId);
    if (!byId.has(key)) byId.set(key, span);
  }
  const find = (span: Span, id: string | undefined) => (id === undefined ? undefined : byId.get(keyOf(span.traceId, id)));

  const calls: Call[] = [];
  for (const span of spans) {
    const { call } = span;
    if (!call) continue;
    calls.push(call);

    // The same span, exported twice.
    const twin = find(span, span.spanId);
    if (twin?.call && twin !== span && twin.call.tool === call.tool) {
      call.owner = twin.call;
      continue;
    }
    // The nearest tool span above, unless a model or agent comes first.
    const seen = new Set<Span>([span]);
    let above = find(span, span.parentId);
    while (above && !above.call && !above.decides && !seen.has(above)) {
      seen.add(above);
      above = find(above, above.parentId);
    }
    if (!above?.call || !isSameCall(above.call, call)) continue;
    // Broken parent ids can form a loop, which would leave no span to report.
    let top: Call | undefined = above.call;
    while (top && top !== call) top = top.owner;
    if (!top) call.owner = above.call;
  }

  const depth = (call: Call): number => {
    let n = 0;
    for (let owner = call.owner; owner; owner = owner.owner) n++;
    return n;
  };
  calls.sort(byStart);
  // Innermost first. Of several attempts inside one call, the last one counts.
  const nested = calls.filter((call) => call.owner).map((call) => ({ call, depth: depth(call) }));
  nested.sort((a, b) => b.depth - a.depth);
  for (const call of [...nested.map((entry) => entry.call), ...calls.filter((entry) => !entry.owner)]) {
    const { inner, owner } = call;
    if (inner) {
      call.id ??= inner.id;
      call.input ??= inner.input;
      call.output ??= inner.output;
      call.error ??= inner.error;
    }
    if (owner) owner.inner = call;
  }
  return calls.filter((call) => !call.owner);
}

function receiptsOf(spans: Span[]): Receipt[] {
  const recorder = new Recorder();
  for (const { id, spanId: fallback, tool, input, output, error } of callsOf(spans)) {
    const info = { id: id ?? fallback, tool };
    recorder.call({ ...info, input });
    // Also when there is no output, so that a later result cannot be taken for this call's.
    recorder.result({ ...info, output, error });
  }
  return recorder.receipts();
}

/**
 * Receipts from OpenTelemetry spans that follow the GenAI conventions,
 * OpenInference or the Vercel AI SDK. A call whose output was not recorded has
 * no `output`, whatever the status of its span.
 */
export function receiptsFromOTel(trace: OTelInput): Receipt[] {
  return receiptsOf(readSpans(trace));
}

/**
 * The same receipts, separately for each trace, in order of start time. Traces
 * without tool calls are included, with an empty list.
 */
export function receiptsByTraceFromOTel(traces: OTelInput): TraceReceipts[] {
  const groups = new Map<string | undefined, Span[]>();
  for (const span of readSpans(traces)) {
    if (span.traceId === undefined && !span.call) continue;
    const group = groups.get(span.traceId);
    if (group) group.push(span);
    else groups.set(span.traceId, [span]);
  }
  return [...groups]
    .map(([traceId, spans]) => ({ traceId, start: [...spans].sort(byStart)[0]?.start, receipts: receiptsOf(spans) }))
    .sort(byStart)
    .map(({ traceId, receipts }) => ({ traceId, receipts }));
}
