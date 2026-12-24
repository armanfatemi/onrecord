import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { expectRejected, file, run } from './helpers.js';

type Attributes = Record<string, string>;
type Fields = { trace?: string; id?: string; start?: number; attributes?: Attributes };

const span = ({ trace = 'aa01', id = 's1', start = 1, attributes = {} }: Fields) => ({
  traceId: trace,
  spanId: id,
  name: 'span',
  startTimeUnixNano: `${1_798_131_351_664_000_000n + BigInt(start)}`,
  attributes: Object.entries(attributes).map(([key, stringValue]) => ({ key, value: { stringValue } })),
});
/** One OTLP/JSON export: what the collector's file exporter writes on one line. */
const otlp = (...spans: Fields[]) => ({
  resourceSpans: [{ resource: {}, scopeSpans: [{ scope: { name: 'lib' }, spans: spans.map(span) }] }],
});
const jsonl = (...values: unknown[]) => `${values.map((v) => JSON.stringify(v)).join('\n')}\n`;

const OK = '{"success":true}';
const BAD = '{"success":false}';
const tool = (output?: string, id = 'a'): Attributes => ({
  'gen_ai.operation.name': 'execute_tool',
  'gen_ai.tool.name': 'refund',
  'gen_ai.tool.call.id': id,
  ...(output === undefined ? {} : { 'gen_ai.tool.call.result': output }),
});
const model: Attributes = { 'gen_ai.operation.name': 'chat' };
const http: Attributes = { 'http.request.method': 'GET' };

const check = (content: unknown, ...more: string[]) => run(['check', file(content), '--format', 'otel', ...more]);

describe('otel: runs', () => {
  it('checks each trace as one run, earliest first, and names it', async () => {
    const name = file(otlp({ trace: 'bb02', start: 5, attributes: tool(BAD) }, { trace: 'aa01', attributes: tool(OK) }));
    expect(await run(['check', name, '--format', 'otel'])).toEqual({
      code: 1,
      out:
        `PASS  ${name}#1 (trace aa01): Verified: nothing failed.\n` +
        `FAIL  ${name}#2 (trace bb02): Not verified\n` +
        '      - Call a: refund responded with success: false.\n' +
        '\n2 runs: 1 verified, 1 not verified.\n',
      err: '',
    });
  });

  it('adds the trace id to --json, and only for traces', async () => {
    const { out } = await check(otlp({ attributes: tool(OK) }), '--json');
    expect(JSON.parse(out)).toMatchObject({ schemaVersion: 1, ok: true, total: { runs: 1, skippedTraces: 0 }, runs: [{ run: 1, traceId: 'aa01' }] });
    const other = JSON.parse((await run(['check', '--json', '-'], '{"claims":[],"receipts":[]}')).out);
    expect(other.runs[0]).not.toHaveProperty('traceId');
    expect(other.total).not.toHaveProperty('skippedTraces');
  });

  it('joins a trace that is split across lines', async () => {
    const lines = jsonl(
      otlp({ id: 'm', attributes: model }),
      otlp({ trace: 'bb02', start: 9, attributes: tool(OK) }),
      otlp({ id: 't1', start: 2, attributes: tool(OK, 'a') }),
      otlp({ id: 't2', start: 3, attributes: tool(BAD, 'b') }),
    );
    const { code, out } = await check(lines, '--require', 'refund');
    expect(code).toBe(1);
    expect(out).toContain('#1 (trace aa01): Not verified\n      - Call b: refund responded');
    expect(out).toContain('2 runs: 1 verified, 1 not verified.');
    expect(out).not.toContain('Required tool');
  });

  it.each([
    ['a list of exports', [otlp({ attributes: tool(OK) }), otlp({ id: 's2', attributes: tool(BAD, 'b') })]],
    ['a list of spans', [span({ attributes: tool(OK) }), span({ id: 's2', attributes: tool(BAD, 'b') })]],
    ['one span per line', jsonl(span({ attributes: tool(OK) }), span({ id: 's2', attributes: tool(BAD, 'b') }))],
    ['a single span', span({ attributes: tool(BAD, 'b') })],
    ['an indented export', JSON.stringify(otlp({ attributes: tool(BAD, 'b') }), null, 2)],
    [
      'spans as the Python console exporter writes them',
      [{ name: 'x', context: { trace_id: '0xaa01', span_id: '0x01' }, parent_id: null, start_time: '2026-12-24T10:00:00.000000Z', attributes: tool(BAD, 'b') }],
    ],
    ['lines of other signals between the traces', jsonl({ resourceMetrics: [] }, otlp({ attributes: tool(BAD, 'b') }), { resourceLogs: [] })],
  ])('reads %s', async (_, content) => {
    const { code, out, err } = await check(content);
    expect(err).toBe('');
    expect(out).toContain('(trace aa01)');
    expect(out).toContain('- Call b: refund responded with success: false.');
    expect(out).toContain('1 run: ');
    expect(code).toBe(1);
  });

  it('does not take a call without a recorded result for a success', async () => {
    expect((await check(otlp({ attributes: tool() }))).code).toBe(0);
    expect((await check(otlp({ attributes: tool() }), '--fail-on-unverified')).code).toBe(1);
  });

  it('applies the config and reads stdin', async () => {
    const config = file({ rules: [{ tool: 'refund', success: { kind: 'pathExists', path: 'refund_id' } }] });
    const { code, out } = await run(['check', '-', '--format', 'otel', '--config', config], JSON.stringify(otlp({ attributes: tool(OK) })));
    expect(code).toBe(1);
    expect(out).toContain('FAIL  stdin (trace aa01): Not verified\n      - Call a: refund did not return refund_id.');
  });

  it('cleans the trace id', async () => {
    const { out } = await check(otlp({ trace: 'a\u001b[2J\nPASS  fake', attributes: tool(OK) }));
    expect(out).toMatch(/^PASS .*\(trace a PASS fake\)/);
    expect(out).not.toContain('\u001b');
  });
});

describe('otel: traces without a tool span', () => {
  it.each([
    ['GenAI', model],
    ['OpenInference', { 'openinference.span.kind': 'AGENT' }],
    ['the AI SDK', { 'ai.operationId': 'ai.generateText' }],
    ['OpenLLMetry', { 'traceloop.span.kind': 'workflow' }],
  ])('checks an agent that called nothing: %s', async (_, attributes) => {
    const content = otlp({ id: 'root', attributes: http }, { attributes });
    expect(await check(content)).toMatchObject({ code: 0, err: '' });
    const { code, out } = await check(content, '--require', 'refund');
    expect(code).toBe(1);
    expect(out).toContain('(trace aa01): Not verified\n      - Required tool refund: no successful call.');
  });

  it('skips unrelated traces, and says how many', async () => {
    const web = Array.from({ length: 30 }, (_v, i) => ({ trace: `cc${i}`, attributes: http }));
    const content = otlp(...web, { attributes: tool(OK) });
    const { code, out } = await check(content, '--require', 'refund');
    expect(code).toBe(0);
    expect(out).not.toContain('cc1');
    expect(out).toMatch(/\n1 run: 1 verified, 0 not verified\.\n30 traces skipped: no model, agent or tool span\.\n$/);
    const json = JSON.parse((await check(content, '--json')).out);
    expect(json.total).toEqual({ runs: 1, verified: 1, notVerified: 0, skippedTraces: 30 });
  });

  it('refuses a file with unrelated traces only', async () => {
    expectRejected(await check(otlp({ attributes: http })), 'none of its traces (1) has a model, agent or tool span');
    const [good, web] = [file(otlp({ attributes: tool(OK) })), file(otlp({ attributes: http }))];
    expectRejected(await run(['check', good, web, '--format', 'otel']), `${web}: `);
  });
});

describe('otel: what is refused', () => {
  const snake = { resource_spans: [{ scope_spans: [{ spans: [{ trace_id: 'aa01', span_id: 's1', name: 'x' }] }] }] };
  const inner = (group: unknown) => ({ resourceSpans: [{ scopeSpans: [group] }] });
  it.each([
    ['an empty file', '', /no runs/],
    ['an empty list', '[]', /no runs/],
    ['an export without spans', { resourceSpans: [] }, /no spans/],
    ['only other signals', { resourceMetrics: [] }, /no spans/],
    ['snake_case OTLP', snake, /snake_case.*lowerCamelCase/],
    ['snake_case OTLP on a later line', jsonl(otlp({ attributes: tool(OK) }), snake), /item 2: .*snake_case/],
    ['snake_case groups', { resourceSpans: snake.resource_spans }, /snake_case/],
    ['snake_case spans', inner({ spans: snake.resource_spans[0]?.scope_spans[0]?.spans }), /snake_case/],
    ['snake_case values', inner({ spans: [{ ...span({}), attributes: [{ key: 'a', value: { string_value: 'b' } }] }] }), /snake_case/],
    ['protobuf', '\n\u0092\u0001\n\u001e\n\u001c\n\u000cservice.name', /protobuf.*OTLP\/JSON/],
    ['compressed bytes', '(\ufffd/\ufffd\u0004', /protobuf.*OTLP\/JSON/],
    ['a line that was cut off', `${JSON.stringify(otlp({ attributes: tool(OK) }))}\n{"resourceSpans":[{`, /line 2: not valid JSON/],
    ['a value', '7', /item 1: .*--format/],
    ['chat messages', [{ role: 'user', content: 'hi' }], /item 1: .*--format/],
    ['our own form', { claims: [], receipts: [] }, /item 1: .*--format/],
    ['the form of another trace store', { data: [{ traceID: 'a', spans: [] }] }, /item 1: .*--format/],
    ['an export whose list is not one', { resourceSpans: {} }, /"resourceSpans" must be a list/],
    ['groups under an old name', { resourceSpans: [{ instrumentationLibrarySpans: [] }] }, /"scopeSpans"/],
    ['a group without its spans', inner({ scope: {}, logRecords: [] }), /"spans"/],
    ['a value in place of a span', inner({ spans: [1] }), /not a span/],
    ['a span without a trace id', [{ ...span({ attributes: tool(OK) }), traceId: '' }], /no trace id/],
    ['attributes written as text', [{ ...span({}), attributes: '{"gen_ai.operation.name":"chat"}' }], /"attributes"/],
    ['attributes in an unknown list', [{ ...span({}), attributes: [['a', 'b']] }], /"attributes"/],
    ['tool spans of OpenLLMetry', otlp({ attributes: { 'traceloop.span.kind': 'tool', 'traceloop.entity.name': 'refund' } }), /tool span.*not read/],
    ['tool spans that lack the operation', otlp({ attributes: { 'gen_ai.tool.name': 'refund' } }), /tool span.*not read/],
  ])('refuses %s', async (_, content, message) => {
    expectRejected(await check(content), message);
  });

  it('refuses --claims', async () => {
    expectRejected(await check(otlp({ attributes: tool(OK) }), '--claims', 'claims'), /--claims cannot be used with --format otel/);
  });

  it('refuses the other formats, and they refuse traces', async () => {
    const names = ['onrecord', 'openai-chat', 'openai-responses', 'anthropic', 'ai-sdk', 'langchain'];
    const results = await Promise.all(
      names.flatMap((name) =>
        [otlp({ attributes: tool(OK) }), [span({ attributes: tool(OK) })]].map((content) => run(['check', file(content), '--format', name])),
      ),
    );
    for (const result of results) expectRejected(result, /--format/);
  });
});

it('README: the trace example works', async () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const example = readme.split('## Traces')[1]?.split('```json\n')[1]?.split('```')[0];
  const { code, out } = await check(example);
  expect(code).toBe(1);
  expect(out).toContain('- Call a: stripe_refund responded with success: false.');
});
