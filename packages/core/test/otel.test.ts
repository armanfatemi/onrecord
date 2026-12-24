import { describe, expect, it } from 'vitest';
import { evaluateReceipt, verify, type Receipt } from '../src/index.js';
import { receiptsByTraceFromOTel, receiptsFromOTel } from '../src/adapters/index.js';

const outcomes = (receipts: Receipt[]) => receipts.map((r) => evaluateReceipt(r).outcome);
const ids = (receipts: Receipt[]) => receipts.map((r) => r.id);

type Attributes = Record<string, unknown>;
type Fields = {
  name?: string;
  id?: string;
  parent?: string;
  trace?: string;
  start?: bigint;
  attributes?: Attributes;
  status?: 'ok' | 'error';
  message?: string;
  exception?: string;
  scope?: string;
};

/** OTLP/JSON's AnyValue. */
function anyValue(v: unknown): Attributes {
  if (v === null) return {};
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { boolValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(anyValue) } };
  return { kvlistValue: { values: keyValues(v as Attributes) } };
}
const keyValues = (o: Attributes) => Object.entries(o).map(([key, v]) => ({ key, value: anyValue(v) }));

const T0 = 1_798_131_351_664_000_000n;
const defaults = { name: 'span', id: 's1', trace: 't1', start: T0, attributes: {}, scope: 'lib' };

const otlpSpan = (fields: Fields) => {
  const s = { ...defaults, ...fields };
  return {
    traceId: s.trace,
    spanId: s.id,
    parentSpanId: s.parent ?? '',
    name: s.name,
    startTimeUnixNano: String(s.start),
    attributes: keyValues(s.attributes),
    events: s.exception === undefined ? [] : [{ name: 'exception', attributes: keyValues({ 'exception.message': s.exception }) }],
    status: s.status === undefined ? {} : { code: s.status === 'error' ? 2 : 1, message: s.message },
  };
};

/** The same spans as each kind of source writes them. */
const shapes: Record<string, (spans: Fields[]) => unknown> = {
  'OTLP/JSON': (spans) => ({
    resourceSpans: [{ scopeSpans: spans.map((s) => ({ scope: { name: s.scope ?? 'lib' }, spans: [otlpSpan(s)] })) }],
  }),
  'a list of OTLP/JSON exports': (spans) =>
    spans.map((s) => ({ resourceSpans: [{ scopeSpans: [{ scope: { name: s.scope ?? 'lib' }, spans: [otlpSpan(s)] }] }] })),
  'JS SDK spans': (spans) =>
    spans.map((fields) => {
      const s = { ...defaults, ...fields };
      return {
        name: s.name,
        spanContext: () => ({ traceId: s.trace, spanId: s.id }),
        parentSpanContext: s.parent === undefined ? undefined : { traceId: s.trace, spanId: s.parent },
        startTime: [Number(s.start / 1_000_000_000n), Number(s.start % 1_000_000_000n)],
        attributes: s.attributes,
        events: s.exception === undefined ? [] : [{ name: 'exception', attributes: { 'exception.message': s.exception } }],
        status: { code: s.status === 'error' ? 2 : s.status === 'ok' ? 1 : 0, message: s.message },
        instrumentationScope: { name: s.scope },
      };
    }),
  'Python SDK to_json': (spans) =>
    spans.map((fields) => {
      const s = { ...defaults, ...fields };
      const seconds = new Date(Number(s.start / 1_000_000n)).toISOString().slice(0, 19);
      return {
        name: s.name,
        context: { trace_id: `0x${s.trace}`, span_id: `0x${s.id}` },
        parent_id: s.parent === undefined ? null : `0x${s.parent}`,
        start_time: `${seconds}.${String(s.start % 1_000_000_000n).padStart(9, '0')}Z`,
        attributes: s.attributes,
        events: s.exception === undefined ? [] : [{ name: 'exception', attributes: { 'exception.message': s.exception } }],
        status: { status_code: s.status === 'error' ? 'ERROR' : s.status === 'ok' ? 'OK' : 'UNSET', description: s.message },
      };
    }),
};
const otlp = shapes['OTLP/JSON'] as (spans: Fields[]) => { resourceSpans: unknown[] };
const read = (...spans: Fields[]) => receiptsFromOTel(otlp(spans));

type Call = { tool?: string; id?: string; input?: unknown; output?: unknown };
const defined = (o: Attributes): Attributes => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const json = (v: unknown) => (v === undefined ? undefined : JSON.stringify(v));

const genAI = ({ tool = 'refund', id, input, output }: Call = {}): Attributes =>
  defined({
    'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': tool,
    'gen_ai.tool.call.id': id,
    'gen_ai.tool.call.arguments': json(input),
    'gen_ai.tool.call.result': json(output),
  });
const openInference = ({ tool = 'refund', id, input, output }: Call = {}): Attributes =>
  defined({ 'openinference.span.kind': 'TOOL', 'tool.name': tool, 'tool_call.id': id, 'input.value': json(input), 'output.value': json(output) });
const aiSDK = ({ tool = 'refund', id, input, output }: Call = {}): Attributes =>
  defined({ 'ai.operationId': 'ai.toolCall', 'ai.toolCall.name': tool, 'ai.toolCall.id': id, 'ai.toolCall.args': json(input), 'ai.toolCall.result': json(output) });
const mcp = (call: Call = {}): Attributes => ({ ...genAI(call), 'mcp.method.name': 'tools/call' });

const OK = { success: true };
const BAD = { success: false };
const conventions = { 'GenAI conventions': genAI, OpenInference: openInference, 'AI SDK': aiSDK };

describe.each(Object.entries(shapes))('%s', (_shape, write) => {
  const run = (...spans: Fields[]) => receiptsFromOTel(write(spans) as never);

  it.each(Object.entries(conventions))('reads tool spans of %s, and only those', (_name, attributes) => {
    const receipts = run(
      { id: 'llm', name: 'chat', attributes: { 'gen_ai.operation.name': 'chat', 'openinference.span.kind': 'LLM', 'output.value': 'x' } },
      { id: 'a', attributes: attributes({ id: 'c1', input: { amount: 1 }, output: OK }) },
      { id: 'b', start: T0 + 1n, attributes: attributes({ id: 'c2', input: { amount: 2 }, output: BAD }) },
    );
    expect(receipts).toEqual([
      { id: 'c1', tool: 'refund', input: { amount: 1 }, output: OK },
      { id: 'c2', tool: 'refund', input: { amount: 2 }, output: BAD },
    ]);
    expect(outcomes(receipts)).toEqual(['success', 'failure']);
  });

  it.each(Object.entries(conventions))('does not take an OK status for success: %s', (_name, attributes) => {
    const receipts = run({ status: 'ok', attributes: attributes({ id: 'c1' }) });
    expect(receipts).toEqual([{ id: 'c1', tool: 'refund' }]);
    expect(outcomes(receipts)).toEqual(['undetermined']);
  });

  it('turns an error status or an exception event into an error', () => {
    const receipts = run(
      { id: 'a', status: 'error', message: 'declined', attributes: genAI({ output: OK }) },
      { id: 'b', status: 'error', attributes: genAI() },
      { id: 'c', exception: 'boom', attributes: genAI() },
      { id: 'd', status: 'error', exception: 'boom', attributes: genAI() },
    );
    expect(receipts.map((r) => r.error)).toEqual(['declined', 'the tool failed', 'boom', 'boom']);
    expect(outcomes(receipts)).toEqual(['failure', 'failure', 'failure', 'failure']);
  });

  it('orders by start time to the nanosecond, whatever the order of the input', () => {
    const at = (id: string, ns: bigint): Fields => ({ id, start: T0 + ns, attributes: genAI({ id }) });
    expect(ids(run(at('c', 2n), at('d', 1_000_000_000n), at('b', 1n), at('a', 0n)))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('reports a call once when nested spans describe it', () => {
    const receipts = run(
      { id: 'server', parent: 'http', attributes: mcp() },
      { id: 'http', parent: 'client' },
      { id: 'client', parent: 'outer', attributes: mcp() },
      { id: 'outer', attributes: genAI({ id: 'c1', input: {}, output: OK }) },
    );
    expect(receipts).toEqual([{ id: 'c1', tool: 'refund', input: {}, output: OK }]);
  });

  it('separates traces', () => {
    const groups = receiptsByTraceFromOTel(
      write([
        { trace: 'b', id: 'x', start: T0 + 5n, attributes: genAI({ id: 'c1' }) },
        { trace: 'a', id: 'x', start: T0, attributes: genAI({ id: 'c1' }) },
        { trace: 'b', id: 'y', start: T0 + 4n, attributes: genAI({ id: 'c0' }) },
        { trace: 'c', id: 'z', start: T0 + 9n, name: 'chat' },
      ]) as never,
    );
    expect(groups.map((g) => [g.traceId, ids(g.receipts)])).toEqual([
      ['a', ['c1']],
      ['b', ['c0', 'c1']],
      ['c', []],
    ]);
  });
});

describe('nested tool spans', () => {
  it.each([
    ['another tool', { tool: 'sms' }, {}],
    ['another call id', { id: 'c1' }, { id: 'c2' }],
    ['other arguments', { input: { n: 1 } }, { input: { n: 2 } }],
  ])('keeps a nested call to %s', (_name, outer, inner) => {
    const receipts = read({ id: 'a', attributes: genAI(outer) }, { id: 'b', parent: 'a', start: T0 + 1n, attributes: genAI(inner) });
    expect(receipts).toHaveLength(2);
  });
  it.each([
    { 'gen_ai.operation.name': 'invoke_agent' },
    { 'gen_ai.operation.name': 'chat' },
    { 'openinference.span.kind': 'AGENT' },
    { 'ai.operationId': 'ai.generateText' },
  ])('keeps a call that an agent below the tool decided on: %j', (attributes) => {
    const receipts = read(
      { id: 'a', attributes: genAI() },
      { id: 'agent', parent: 'a', attributes },
      { id: 'b', parent: 'agent', start: T0 + 1n, attributes: genAI() },
    );
    expect(receipts).toHaveLength(2);
  });
  it('compares arguments as data, whatever the order of the keys', () => {
    const receipts = read({ id: 'a', attributes: genAI({ input: { x: 1, y: 2 } }) }, { id: 'b', parent: 'a', attributes: openInference({ input: { y: 2, x: 1 } }) });
    expect(receipts).toHaveLength(1);
  });
  it('knows an MCP tool by the name a client gives it', () => {
    const inner = { id: 'b', parent: 'a' };
    const outer = { id: 'a', attributes: genAI({ tool: 'mcp__stripe__refund' }) };
    expect(read(outer, { ...inner, attributes: mcp({ output: OK }) })).toEqual([{ id: 'a', tool: 'mcp__stripe__refund', output: OK }]);
    expect(read(outer, { ...inner, attributes: genAI() })).toHaveLength(2);
  });
  it('takes what the outer span lacks from the inner one', () => {
    const receipts = read(
      { id: 'a', attributes: genAI({ id: 'c1' }) },
      { id: 'b', parent: 'a', attributes: mcp({ input: { n: 1 }, output: BAD }) },
    );
    expect(receipts).toEqual([{ id: 'c1', tool: 'refund', input: { n: 1 }, output: BAD }]);
  });
  it('does not lose an error of the inner span', () => {
    const receipts = read({ id: 'a', status: 'ok', attributes: genAI() }, { id: 'b', parent: 'a', status: 'error', message: 'down', attributes: mcp() });
    expect(receipts.map((r) => r.error)).toEqual(['down']);
  });
  it('goes by the last attempt when the outer span covers retries', () => {
    const receipts = read(
      { id: 'c', parent: 'a', start: T0 + 2n, attributes: mcp({ output: OK }) },
      { id: 'b', parent: 'a', start: T0 + 1n, status: 'error', attributes: mcp() },
      { id: 'a', attributes: genAI() },
    );
    expect(outcomes(receipts)).toEqual(['success']);
  });
  it('merges an inner span whose clock is behind', () => {
    expect(read({ id: 'a', attributes: genAI({ id: 'c1' }) }, { id: 'b', parent: 'a', start: T0 - 9n, attributes: mcp() })).toHaveLength(1);
  });
  it('keeps two calls next to each other, even with the same arguments', () => {
    const attributes = genAI({ input: {} });
    expect(read({ id: 'root' }, { id: 'a', parent: 'root', attributes }, { id: 'b', parent: 'root', attributes })).toHaveLength(2);
  });
  it('reports a span that was exported twice once', () => {
    expect(read({ id: 'a', attributes: genAI() }, { id: 'a', attributes: genAI({ output: OK }) })).toEqual([{ id: 'a', tool: 'refund', output: OK }]);
  });
  it('does not join spans of different traces', () => {
    expect(read({ trace: 't1', id: 'a', attributes: genAI() }, { trace: 't2', id: 'b', parent: 'a', attributes: genAI() })).toHaveLength(2);
  });
  it('keeps the calls when parents form a loop', () => {
    expect(read({ id: 'a', parent: 'a', attributes: genAI() })).toHaveLength(1);
    expect(read({ id: 'a', parent: 'b', attributes: genAI() }, { id: 'b', parent: 'a', attributes: genAI() })).toHaveLength(1);
    expect(read({ id: 'a', parent: 'b', attributes: genAI() }, { id: 'b', parent: 'c' }, { id: 'c', parent: 'b' })).toHaveLength(1);
  });
});

describe('values', () => {
  const result = (value: unknown, more: Fields = {}) =>
    read({ ...more, attributes: { ...genAI(), 'gen_ai.tool.call.result': value } })[0] as Receipt;

  it('reads structured attributes, keeping integers that a number cannot hold', () => {
    const attributes = { ...genAI(), 'gen_ai.tool.call.arguments': { a: [1, 1.5, null, true], b: { c: 'x' } } };
    expect(read({ attributes })[0]?.input).toEqual({ a: [1, 1.5, null, true], b: { c: 'x' } });
    const span = { ...otlpSpan({}), attributes: [...keyValues(genAI()), { key: 'gen_ai.tool.call.arguments', value: { intValue: '9007199254740993' } }] };
    expect(receiptsFromOTel([span])[0]?.input).toBe('9007199254740993');
  });
  it('opens the wrapper of the current GenAI conventions, as a map or as JSON', () => {
    for (const write of [(v: unknown) => v, JSON.stringify]) {
      expect(result(write({ value: BAD })).output).toEqual(BAD);
      expect(result(write({ value: BAD, parts: [{ type: 'text', content: 'x' }] })).output).toEqual(BAD);
      expect(result(write({ parts: [{ type: 'text', content: '{"success":' }, { type: 'text', content: 'false}' }] })).output).toEqual(BAD);
    }
  });
  it('leaves a result alone that only looks like the wrapper', () => {
    expect(result({ value: 1, unit: 'C' }).output).toEqual({ value: 1, unit: 'C' });
    expect(result({ parts: [{ sku: 1 }] }).output).toEqual({ parts: [{ sku: 1 }] });
    expect(result('{"value":{"n":1}}', { scope: 'gen_ai' }).output).toEqual({ value: { n: 1 } });
  });
  it('does not take a reference to stored content for a result', () => {
    const attributes = { ...genAI(), 'gen_ai.tool.call.result_ref': 's3://b/x.json' };
    expect(outcomes(read({ attributes }))).toEqual(['undetermined']);
  });
  it('decodes text that was written as JSON twice', () => {
    expect(result(JSON.stringify(JSON.stringify(BAD))).output).toEqual(BAD);
    expect(result('"done"').output).toBe('done');
    expect(result('"cut o').output).toBe('"cut o');
  });
  it('treats hidden content as not recorded', () => {
    const attributes = { ...openInference(), 'input.value': '__REDACTED__', 'output.value': '__REDACTED__' };
    expect(read({ attributes })).toEqual([{ id: 's1', tool: 'refund' }]);
  });
  it('reads a LangChain ToolMessage, and the output key its instrumentation adds', () => {
    const scope = '@arizeai/openinference-instrumentation-langchain';
    const fields = { status: 'error', content: 'declined', tool_call_id: 'c1' };
    const expected = [{ id: 'c1', tool: 'refund', output: 'declined', error: 'declined' }];
    const lc = { lc: 1, type: 'constructor', id: ['langchain_core', 'messages', 'ToolMessage'], kwargs: fields };
    expect(read({ scope, attributes: openInference({ output: { output: lc } }) })).toEqual(expected);
    expect(read({ scope, attributes: openInference({ output: { type: 'tool', data: fields } }) })).toEqual(expected);
    expect(read({ scope, attributes: openInference({ output: { output: BAD } }) })[0]?.output).toEqual(BAD);
    expect(read({ attributes: openInference({ output: { output: BAD } }) })[0]?.output).toEqual({ output: BAD });
  });
  it('reads one span that carries two conventions once', () => {
    expect(read({ attributes: { ...aiSDK({ id: 'c1', output: OK }), ...openInference({ id: 'c1', output: OK }) } })).toEqual([{ id: 'c1', tool: 'refund', output: OK }]);
  });
  it('takes error.type as a sign of failure', () => {
    expect(read({ attributes: { ...genAI(), 'error.type': 'timeout' } })[0]?.error).toBe('timeout');
    expect(read({ attributes: { ...genAI(), 'error.type': '_OTHER' } })[0]?.error).toBe('the tool failed');
  });
  it('names the tool from the span name when the attribute is missing', () => {
    const attributes = { 'gen_ai.operation.name': 'execute_tool' };
    expect(read({ name: 'execute_tool refund', attributes })[0]?.tool).toBe('refund');
    expect(read({ name: '', attributes })[0]?.tool).toBe('unknown tool');
  });
  it('uses the span id when there is no call id, and never repeats an id', () => {
    expect(ids(read({ id: 'a', attributes: genAI() }, { id: 'b', attributes: genAI({ id: 'c' }) }, { id: 'd', attributes: genAI({ id: 'c' }) }))).toEqual(['a', 'c', 'c#2']);
  });
  it('does not hand a result to an earlier call that has none', () => {
    const plain = { name: 'x', attributes: genAI() };
    expect(outcomes(receiptsFromOTel([plain, { ...plain, attributes: genAI({ output: OK }) }]))).toEqual(['undetermined', 'success']);
  });
});

describe('start times', () => {
  const order = (field: string, ...times: unknown[]) =>
    receiptsFromOTel(times.map((time, i) => ({ [field]: time, attributes: genAI({ id: String(i) }) }))).map((r) => r.id).join('');

  it('reads every way a time is written', () => {
    expect(order('startTimeUnixNano', '1798131351664000002', '1798131351664000001')).toBe('10');
    expect(order('startTimeUnixNano', 1798131351665000000, 1798131351664000000)).toBe('10');
    expect(order('startTimeUnixNano', [1798131351, 2], [1798131351, 1])).toBe('10');
    expect(order('startTime', [2, 0], [1, 999_999_999])).toBe('10');
    expect(order('startTime', new Date(2), new Date(1))).toBe('10');
    expect(order('timestamp', 1798131351664002, 1798131351664001)).toBe('10');
    expect(order('start_time', '2026-12-24T16:55:56.262513Z', '2026-12-24T16:55:56.262466Z', '2026-12-24T16:55:56Z')).toBe('210');
  });
  it.each(['Z', '+00:00', '+05:30', '-08:00', '+0000', ''])('keeps digits below a millisecond with the offset "%s"', (offset) => {
    const at = (time: string) => `2026-12-24T16:55:${time}${offset}`;
    expect(order('start_time', at('56.123900'), at('56.123100'), at('56'))).toBe('210');
    expect(order('start_time', at('56.123100'), at('56.123900'))).toBe('01');
  });
  it('applies the offset', () => {
    expect(order('start_time', '2026-12-24T17:55:56.123200+01:00', '2026-12-24T16:55:56.123100Z', '2026-12-24T08:55:56.123300-08:00')).toBe('102');
  });
  it('compares milliseconds, microseconds and nanoseconds', () => {
    expect(order('startTime', '1798131351664000001', 1798131351664, [1798131351, 663_000_000])).toBe('210');
  });
  it('keeps the order of the input for equal times, and puts unknown times last', () => {
    expect(order('startTime', 'x', [1, 0], undefined, [1, 0], Number.NaN, [1, 'x'], new Date(Number.NaN))).toBe('1302456');
  });
});

describe('malformed input', () => {
  const junk: unknown[] = [undefined, null, 1, 'x', {}, [], [null], [[]], [1, 'x', {}], new Map(), () => 1, Number.NaN, 1n];

  it('never throws', () => {
    for (const value of junk) {
      expect(receiptsFromOTel(value as never)).toEqual([]);
      expect(receiptsByTraceFromOTel(value as never)).toEqual([]);
      expect(receiptsFromOTel({ resourceSpans: value } as never)).toEqual([]);
      expect(receiptsFromOTel({ resourceSpans: [{ scopeSpans: value }] })).toEqual([]);
      expect(receiptsFromOTel({ resourceSpans: [{ scopeSpans: [{ spans: value }] }] })).toEqual([]);
    }
    for (const write of Object.values(shapes)) {
      const spans = write([{ exception: 'x', attributes: genAI({ id: 'c', input: {}, output: OK }) }]);
      const [span] = (Array.isArray(spans) ? spans : otlp([{}]).resourceSpans) as Attributes[];
      for (const key of Object.keys(span ?? {})) {
        for (const value of junk) {
          expect(() => receiptsFromOTel([{ ...span, [key]: value }])).not.toThrow();
          expect(() => receiptsByTraceFromOTel([{ ...span, [key]: value }])).not.toThrow();
        }
      }
    }
    for (const value of junk) {
      expect(() => receiptsFromOTel([{ ...otlpSpan({}), attributes: [...keyValues(genAI()), { key: 'gen_ai.tool.call.result', value }] }])).not.toThrow();
      expect(() => receiptsFromOTel([{ ...otlpSpan({}), attributes: { ...genAI(), 'gen_ai.tool.call.result': value, 'gen_ai.tool.call.id': value } }])).not.toThrow();
    }
  });
  it('keeps a call whose result cannot be read, as undetermined', () => {
    const cyclic: Attributes = {};
    cyclic['arrayValue'] = { values: [cyclic] };
    const span = { ...otlpSpan({}), attributes: [...keyValues(genAI()), { key: 'gen_ai.tool.call.result', value: cyclic }] };
    expect(outcomes(receiptsFromOTel([span]))).toEqual(['undetermined']);
  });
  it('survives a getter that throws, and reads the other spans', () => {
    const hostile = new Proxy({}, { get: () => { throw new Error('no'); } });
    expect(ids(receiptsFromOTel([hostile, otlpSpan({ attributes: genAI({ id: 'a' }) })]))).toEqual(['a']);
  });
});

it('feeds verify', () => {
  const receipts = read({ attributes: genAI({ id: 'a', input: { amount: 5 }, output: BAD }) });
  expect(verify({ claims: [{ tool: 'refund', input: { amount: 5 } }], receipts }).claims[0]).toMatchObject({ status: 'failed', receiptId: 'a' });
});
