import { describe, expect, it } from 'vitest';
import { evaluateReceipt, verify, type Receipt } from '../src/index.js';
import {
  receiptsFromAISDK,
  receiptsFromAnthropic,
  receiptsFromLangChain,
  receiptsFromOpenAIChat,
  receiptsFromOpenAIResponses,
} from '../src/adapters/index.js';

const outcomes = (receipts: Receipt[]) => receipts.map((r) => evaluateReceipt(r).outcome);
const ids = (receipts: Receipt[]) => receipts.map((r) => r.id);

type Call = { id?: string; tool: string; input: Record<string, unknown> };
type Result = { id?: string; tool: string; text: string };

/** Writes the same run in each provider's shape. */
const providers: Record<string, { read: (value: never) => Receipt[]; calls: (c: Call[]) => unknown[]; results: (r: Result[]) => unknown[] }> = {
  'OpenAI Chat': {
    read: receiptsFromOpenAIChat,
    calls: (calls) => [
      {
        role: 'assistant',
        content: null,
        tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.tool, arguments: JSON.stringify(c.input) } })),
      },
    ],
    results: (results) => results.map((r) => ({ role: 'tool', tool_call_id: r.id, content: r.text })),
  },
  'OpenAI Responses': {
    read: receiptsFromOpenAIResponses,
    calls: (calls) => calls.map((c) => ({ type: 'function_call', id: 'fc_x', call_id: c.id, name: c.tool, arguments: JSON.stringify(c.input) })),
    results: (results) => results.map((r) => ({ type: 'function_call_output', call_id: r.id, output: r.text })),
  },
  Anthropic: {
    read: receiptsFromAnthropic,
    calls: (calls) => [{ role: 'assistant', content: calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.tool, input: c.input })) }],
    results: (results) => [{ role: 'user', content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.text })) }],
  },
  'AI SDK messages': {
    read: receiptsFromAISDK,
    calls: (calls) => [{ role: 'assistant', content: calls.map((c) => ({ type: 'tool-call', toolCallId: c.id, toolName: c.tool, input: c.input })) }],
    results: (results) => [
      { role: 'tool', content: results.map((r) => ({ type: 'tool-result', toolCallId: r.id, toolName: r.tool, output: { type: 'text', value: r.text } })) },
    ],
  },
  LangChain: {
    read: receiptsFromLangChain,
    calls: (calls) => [{ type: 'ai', content: '', tool_calls: calls.map((c) => ({ type: 'tool_call', id: c.id, name: c.tool, args: c.input })) }],
    results: (results) => results.map((r) => ({ type: 'tool', tool_call_id: r.id, content: r.text })),
  },
};

const OK = '{"success":true}';
const BAD = '{"success":false}';

describe.each(Object.entries(providers))('%s: every adapter', (_name, { read, calls, results }) => {
  const run = (...messages: unknown[][]) => read(messages.flat() as never);

  it('joins parallel calls by id, in call order, whatever order the results come in', () => {
    const receipts = run(
      calls([
        { id: 'a', tool: 'refund', input: { amount: 1 } },
        { id: 'b', tool: 'refund', input: { amount: 2 } },
        { id: 'c', tool: 'sms', input: {} },
      ]),
      results([
        { id: 'c', tool: 'sms', text: 'queued' },
        { id: 'b', tool: 'refund', text: BAD },
        { id: 'a', tool: 'refund', text: OK },
      ]),
    );
    expect(receipts).toEqual([
      { id: 'a', tool: 'refund', input: { amount: 1 }, output: { success: true } },
      { id: 'b', tool: 'refund', input: { amount: 2 }, output: { success: false } },
      { id: 'c', tool: 'sms', input: {}, output: 'queued' },
    ]);
    expect(outcomes(receipts)).toEqual(['success', 'failure', 'undetermined']);
  });

  it('keeps a call with no result, as undetermined', () => {
    const receipts = run(
      calls([
        { id: 'a', tool: 'refund', input: {} },
        { id: 'b', tool: 'refund', input: {} },
      ]),
      results([{ id: 'b', tool: 'refund', text: OK }]),
    );
    expect(receipts[0]).toEqual({ id: 'a', tool: 'refund', input: {} });
    expect(outcomes(receipts)).toEqual(['undetermined', 'success']);
  });

  it('ignores a result whose call is not in the list', () => {
    expect(run(results([{ id: 'zzz', tool: 'refund', text: OK }]))).toEqual([]);
    const receipts = run(calls([{ id: 'a', tool: 'refund', input: {} }]), results([{ id: 'zzz', tool: 'refund', text: OK }]));
    expect(outcomes(receipts)).toEqual(['undetermined']);
  });

  it('separates an id that is used again in a later turn', () => {
    const receipts = run(
      calls([{ id: 'a', tool: 'refund', input: { n: 1 } }]),
      results([{ id: 'a', tool: 'refund', text: BAD }]),
      calls([{ id: 'a', tool: 'refund', input: { n: 2 } }]),
      results([{ id: 'a', tool: 'refund', text: OK }]),
    );
    expect(ids(receipts)).toEqual(['a', 'a#2']);
    expect(outcomes(receipts)).toEqual(['failure', 'success']);
  });

  it('does not let a missing id borrow the result of another call', () => {
    const receipts = run(
      calls([
        { tool: 'refund', input: {} },
        { id: 'b', tool: 'sms', input: {} },
      ]),
      results([{ id: 'b', tool: 'sms', text: OK }]),
    );
    expect(ids(receipts)).toEqual(['call-0', 'b']);
    expect(outcomes(receipts)).toEqual(['undetermined', 'success']);
  });

  it('joins a single call and result that both lack an id', () => {
    const receipts = run(calls([{ tool: 'refund', input: {} }]), results([{ tool: 'refund', text: BAD }]));
    expect(ids(receipts)).toEqual(['call-0']);
    expect(outcomes(receipts)).toEqual(['failure']);
  });

  it('never throws on malformed input', () => {
    const junk: unknown[] = [undefined, null, 1, 'x', {}, [], [null], [[]], [1, 'x', {}], new Map(), () => 1];
    for (const value of junk) expect(read(value as never)).toEqual([]);
    const [message] = calls([{ id: 'a', tool: 'refund', input: {} }]) as Record<string, unknown>[];
    for (const key of Object.keys(message ?? {})) {
      for (const value of junk) expect(() => read([{ ...message, [key]: value }] as never)).not.toThrow();
    }
    const [result] = results([{ id: 'a', tool: 'refund', text: OK }]) as Record<string, unknown>[];
    for (const key of Object.keys(result ?? {})) {
      for (const value of junk) expect(() => read([message, { ...result, [key]: value }] as never)).not.toThrow();
    }
  });

  it('survives a getter that throws, and reads the other messages', () => {
    const hostile = new Proxy({}, { get: () => { throw new Error('no'); } });
    expect(ids(run([hostile], calls([{ id: 'a', tool: 'refund', input: {} }])))).toEqual(['a']);
  });
});

describe('ambiguous ids', () => {
  const chat = (names: string[], results: string[]) =>
    receiptsFromOpenAIChat([
      { role: 'assistant', tool_calls: names.map((name) => ({ id: 'same', type: 'function', function: { name, arguments: '{}' } })) },
      ...results.map((content) => ({ role: 'tool', tool_call_id: 'same', content })),
    ]);

  it('gives results out in order when the calls are to one tool', () => {
    const receipts = chat(['refund', 'refund', 'refund'], [OK, BAD]);
    expect(ids(receipts)).toEqual(['same', 'same#2', 'same#3']);
    expect(outcomes(receipts)).toEqual(['success', 'failure', 'undetermined']);
  });
  it('does not guess between different tools', () => {
    expect(outcomes(chat(['refund', 'sms'], [OK]))).toEqual(['undetermined', 'undetermined']);
  });
  it('uses the tool name when the result carries one', () => {
    const receipts = receiptsFromLangChain([
      { type: 'ai', tool_calls: [{ name: 'refund', args: {} }, { name: 'sms', args: {} }] },
      { type: 'tool', name: 'sms', content: OK },
    ]);
    expect(outcomes(receipts)).toEqual(['undetermined', 'success']);
  });
  it('makes ids that do not clash with real ones', () => {
    const receipts = receiptsFromOpenAIChat([
      { role: 'assistant', tool_calls: ['call-1', undefined, 'a', 'a', 'a#2'].map((id) => ({ id, function: { name: 't', arguments: '{}' } })) },
    ]);
    expect(new Set(ids(receipts)).size).toBe(5);
    expect(ids(receipts)[0]).toBe('call-1');
    expect(ids(receipts)[4]).toBe('a#2');
  });
  it('does not let a repeated result hide an error', () => {
    const receipts = receiptsFromAnthropic([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 't', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'boom' }, { type: 'tool_result', tool_use_id: 'a', content: OK }] },
    ]);
    expect(outcomes(receipts)).toEqual(['failure']);
  });
});

describe('receiptsFromOpenAIChat', () => {
  const one = (call: unknown, content?: unknown) =>
    receiptsFromOpenAIChat([{ role: 'assistant', tool_calls: [call] }, { role: 'tool', tool_call_id: 'a', content }])[0];

  it('keeps unparseable arguments as the raw string', () => {
    expect(one({ id: 'a', type: 'function', function: { name: 't', arguments: '{"x":' } })?.input).toBe('{"x":');
  });
  it('reads custom tool calls, whose input is free text', () => {
    expect(one({ id: 'a', type: 'custom', custom: { name: 'sql', input: '[1]' } }, 'done')).toEqual({ id: 'a', tool: 'sql', input: '[1]', output: 'done' });
  });
  it('flattens text parts', () => {
    const receipt = one({ id: 'a', function: { name: 't', arguments: '{}' } }, [{ type: 'text', text: '{"ok":' }, { type: 'text', text: 'false}' }]);
    expect(receipt?.output).toEqual({ ok: false });
  });
  it('keeps a call that has no name', () => {
    expect(one({ id: 'a', type: 'function' })?.tool).toBe('unknown tool');
  });
  it('takes calls from assistant messages and results from tool messages only', () => {
    const tool_calls = [{ id: 'a', function: { name: 't', arguments: '{}' } }];
    expect(receiptsFromOpenAIChat([{ role: 'user', tool_calls }])).toEqual([]);
    const receipts = receiptsFromOpenAIChat([{ role: 'assistant', tool_calls }, { role: 'user', tool_call_id: 'a', content: OK }]);
    expect(outcomes(receipts)).toEqual(['undetermined']);
  });
  it('feeds verify', () => {
    const receipts = receiptsFromOpenAIChat([
      { role: 'assistant', tool_calls: [{ id: 'a', type: 'function', function: { name: 'stripe_refund', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'a', content: '{"success":false,"error":"invalid_currency"}' },
    ]);
    expect(verify({ claims: [{ tool: 'stripe_refund' }], receipts }).claims[0]).toMatchObject({ status: 'failed', receiptId: 'a' });
  });
});

describe('receiptsFromOpenAIResponses', () => {
  const call = { type: 'function_call', id: 'fc_1', call_id: 'a', name: 't', arguments: '{}', status: 'completed' };

  it('flattens input_text parts', () => {
    const [receipt] = receiptsFromOpenAIResponses([call, { type: 'function_call_output', call_id: 'a', output: [{ type: 'input_text', text: OK }] }]);
    expect(receipt?.output).toEqual({ success: true });
  });
  it.each(['in_progress', 'incomplete'])('does not trust an output that is %s', (status) => {
    expect(outcomes(receiptsFromOpenAIResponses([call, { type: 'function_call_output', call_id: 'a', output: OK, status }]))).toEqual(['undetermined']);
  });
  it('reads custom tool calls', () => {
    const receipts = receiptsFromOpenAIResponses([
      { type: 'custom_tool_call', call_id: 'a', name: 'sql', input: '{}' },
      { type: 'custom_tool_call_output', call_id: 'a', output: OK },
    ]);
    expect(receipts).toEqual([{ id: 'a', tool: 'sql', input: '{}', output: { success: true } }]);
  });
  it('reads MCP calls, which carry their own result', () => {
    const mcp = { type: 'mcp_call', server_label: 's', name: 'send', arguments: '{"to":1}' };
    const receipts = receiptsFromOpenAIResponses([
      { ...mcp, id: 'm1', status: 'completed', output: OK, error: null },
      { ...mcp, id: 'm2', status: 'failed', error: { type: 'http_error', code: 500, message: 'down' } },
      { ...mcp, id: 'm3', status: 'completed', error: { type: 'mcp_tool_execution_error', content: [{ type: 'text', text: 'bad number' }] } },
      { ...mcp, id: 'm4', status: 'calling' },
      { ...mcp, id: 'm5', status: 'failed' },
    ]);
    expect(outcomes(receipts)).toEqual(['success', 'failure', 'failure', 'undetermined', 'failure']);
    expect(receipts.map((r) => r.error)).toEqual([undefined, 'down', 'bad number', undefined, 'the tool failed']);
    expect(receipts[0]).toEqual({ id: 'm1', tool: 'send', input: { to: 1 }, output: { success: true } });
  });
});

describe('receiptsFromAnthropic', () => {
  const run = (...results: Record<string, unknown>[]) =>
    receiptsFromAnthropic([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'a', name: 't', input: { x: 1 } }] },
      ...results.map((r) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', ...r }] })),
    ])[0] as Receipt;

  it('turns is_error into an error and keeps the output', () => {
    expect(run({ is_error: true, content: [{ type: 'text', text: 'card declined' }] })).toEqual({ id: 'a', tool: 't', input: { x: 1 }, output: 'card declined', error: 'card declined' });
  });
  it('sets an error even when the error has no text', () => {
    expect(evaluateReceipt(run({ is_error: true })).outcome).toBe('failure');
    expect(evaluateReceipt(run({ is_error: true, content: '' })).outcome).toBe('failure');
  });
  it('flattens text blocks, and leaves out other blocks next to them', () => {
    expect(run({ content: [{ type: 'text', text: 'one' }, { type: 'image', source: {} }, { type: 'text', text: 'two' }] }).output).toBe('one\ntwo');
  });
  it('keeps content that has no text as it is', () => {
    const content = [{ type: 'image', source: {} }];
    expect(run({ content }).output).toEqual(content);
  });
  it('waits for the final result of a running call', () => {
    expect(evaluateReceipt(run({ status: 'running', content: OK })).outcome).toBe('undetermined');
    expect(evaluateReceipt(run({ status: 'running', content: OK }, { status: 'failed', content: 'x' })).outcome).toBe('failure');
    expect(evaluateReceipt(run({ status: 'running', content: 'wait' }, { status: 'completed', content: OK })).outcome).toBe('success');
  });
  it('reads MCP blocks, both in the assistant message', () => {
    const receipts = receiptsFromAnthropic([
      {
        role: 'assistant',
        content: [
          { type: 'mcp_tool_use', id: 'm', name: 'send', server_name: 's', input: {} },
          { type: 'mcp_tool_result', tool_use_id: 'm', is_error: false, content: [{ type: 'text', text: OK }] },
        ],
      },
    ]);
    expect(outcomes(receipts)).toEqual(['success']);
  });
  it('does not accept a tool_result from the assistant', () => {
    const receipts = receiptsFromAnthropic([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 't', input: {} }, { type: 'tool_result', tool_use_id: 'a', content: OK }] },
    ]);
    expect(outcomes(receipts)).toEqual(['undetermined']);
  });
});

describe('receiptsFromAISDK', () => {
  const call = { type: 'tool-call', toolCallId: 'a', toolName: 't', input: { x: 1 } };
  const step = { content: [{ type: 'text', text: 'hi' }, call, { ...call, type: 'tool-result', output: { success: true } }] };
  const receipt = { id: 'a', tool: 't', input: { x: 1 }, output: { success: true } };

  it('reads a result, its steps, one step and a content list alike', () => {
    expect(receiptsFromAISDK({ steps: [step], content: step.content })).toEqual([receipt]);
    expect(receiptsFromAISDK([step])).toEqual([receipt]);
    expect(receiptsFromAISDK(step)).toEqual([receipt]);
    expect(receiptsFromAISDK(step.content)).toEqual([receipt]);
  });
  it('joins a result that arrives in a later step', () => {
    const [first, second, result] = step.content;
    expect(receiptsFromAISDK([{ content: [first, second] }, { content: [result] }])).toEqual([receipt]);
  });
  it('reads tool-error parts', () => {
    const errors = [new Error('boom'), 'boom', { message: 'boom' }].map((error) => receiptsFromAISDK([call, { ...call, type: 'tool-error', error }])[0]?.error);
    expect(errors).toEqual(['boom', 'boom', 'boom']);
    expect(outcomes(receiptsFromAISDK([call, { ...call, type: 'tool-error' }]))).toEqual(['failure']);
  });
  it('marks a call the SDK could not parse as failed', () => {
    const [bad] = receiptsFromAISDK([{ ...call, input: '{"x":', dynamic: true, invalid: true, error: new Error('invalid input') }]);
    expect(bad).toEqual({ id: 'a', tool: 't', input: '{"x":', error: 'invalid input' });
  });
  it('does not trust a preliminary result', () => {
    expect(outcomes(receiptsFromAISDK([call, { ...call, type: 'tool-result', output: { success: true }, preliminary: true }]))).toEqual(['undetermined']);
  });
  it('does not mistake a tool\'s own output for the message wrapper', () => {
    const output = { type: 'error-text', value: 'x' };
    expect(receiptsFromAISDK([call, { ...call, type: 'tool-result', output }])[0]).toEqual({ ...receipt, output });
  });
  it.each([
    [{ type: 'json', value: { success: false } }, 'failure', undefined],
    [{ type: 'text', value: 'done' }, 'undetermined', undefined],
    [{ type: 'content', value: [{ type: 'text', text: OK }] }, 'success', undefined],
    [{ type: 'error-text', value: 'boom' }, 'failure', 'boom'],
    [{ type: 'error-json', value: { message: 'boom' } }, 'failure', 'boom'],
    [{ type: 'error-json', value: {} }, 'failure', 'the tool failed'],
    [{ type: 'execution-denied', reason: 'too much' }, 'failure', 'the call was denied: too much'],
    [{ type: 'execution-denied' }, 'failure', 'the call was denied'],
    [{ type: 'something-new', value: { success: true } }, 'undetermined', undefined],
  ])('unwraps %j in a message', (output, outcome, error) => {
    const [r] = receiptsFromAISDK([
      { role: 'assistant', content: [call] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 't', output }] },
    ]);
    expect(evaluateReceipt(r as Receipt).outcome).toBe(outcome);
    expect(r?.error).toBe(error);
  });
  it('reads a refused approval, from messages and from step content', () => {
    const inMessages = receiptsFromAISDK([
      { role: 'assistant', content: [call, { type: 'tool-approval-request', approvalId: 'p', toolCallId: 'a' }] },
      { role: 'tool', content: [{ type: 'tool-approval-response', approvalId: 'p', approved: false, reason: 'no' }] },
    ]);
    const inStep = receiptsFromAISDK([call, { type: 'tool-approval-response', approvalId: 'p', toolCall: call, approved: false }]);
    expect(inMessages[0]?.error).toBe('the call was denied: no');
    expect(inStep[0]?.error).toBe('the call was denied');
  });
  it('leaves an approved call without a result undetermined', () => {
    expect(outcomes(receiptsFromAISDK([call, { type: 'tool-approval-response', approvalId: 'p', toolCall: call, approved: true }]))).toEqual(['undetermined']);
  });
});

describe('receiptsFromLangChain', () => {
  const ai = { content: '', tool_calls: [{ id: 'a', name: 't', args: { x: 1 } }] };
  const tool = { content: 'Error: boom', tool_call_id: 'a', status: 'error' };
  const expected = [{ id: 'a', tool: 't', input: { x: 1 }, output: 'Error: boom', error: 'Error: boom' }];

  it('reads flat, stored, constructor and role shapes', () => {
    const lc = (name: string, kwargs: unknown) => ({ lc: 1, type: 'constructor', id: ['langchain_core', 'messages', name], kwargs });
    expect(receiptsFromLangChain([{ type: 'ai', ...ai }, { type: 'tool', ...tool }])).toEqual(expected);
    expect(receiptsFromLangChain([{ type: 'AIMessageChunk', ...ai }, { type: 'tool', ...tool }])).toEqual(expected);
    expect(receiptsFromLangChain([{ type: 'ai', data: ai }, { type: 'tool', data: tool }])).toEqual(expected);
    expect(receiptsFromLangChain([lc('AIMessage', ai), lc('ToolMessage', tool)])).toEqual(expected);
    expect(receiptsFromLangChain([{ role: 'assistant', ...ai }, { role: 'tool', ...tool }])).toEqual(expected);
  });
  it('reads class instances, including older ones without a type field', () => {
    class Old {
      constructor(private kind: string, fields: object) {
        Object.assign(this, fields);
      }
      _getType() {
        return this.kind;
      }
    }
    expect(receiptsFromLangChain([new Old('ai', ai), new Old('tool', tool)])).toEqual(expected);
  });
  it('keeps calls whose arguments could not be parsed', () => {
    const receipts = receiptsFromLangChain([{ type: 'ai', tool_calls: [], invalid_tool_calls: [{ id: 'a', name: 't', args: '{"x":', error: 'Malformed args.' }] }]);
    expect(receipts).toEqual([{ id: 'a', tool: 't', input: '{"x":' }]);
  });
  it('flattens content lists, which may hold plain strings', () => {
    const [r] = receiptsFromLangChain([{ type: 'ai', ...ai }, { type: 'tool', tool_call_id: 'a', content: ['one', { type: 'text', text: 'two' }] }]);
    expect(r?.output).toBe('one\ntwo');
  });
});
