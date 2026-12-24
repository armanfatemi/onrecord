import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { expectRejected, file, run } from './helpers.js';

type Shape = {
  /** One refund call, its result and a final answer. */
  run: (output: string, answer?: string) => unknown[];
  /** The agent says it is done, but called nothing. */
  ghost: unknown[];
  /** The list inside the object the provider or framework keeps it in. */
  wrap: (items: unknown[]) => object;
};

const user = { role: 'user', content: 'Refund order 7' };
const DONE = 'Refund issued.';
const args = { order: 7 };

const chatCall = { id: 'a', type: 'function', function: { name: 'refund', arguments: '{"order":7}' } };
const sdkCall = { toolCallId: 'a', toolName: 'refund', input: args };
const lc = (name: string, kwargs: object) => ({ lc: 1, type: 'constructor', id: ['langchain_core', 'messages', name], kwargs });

const shapes: Record<string, Shape & { format: string }> = {
  'openai-chat': {
    format: 'openai-chat',
    run: (output, answer = DONE) => [
      user,
      { role: 'assistant', content: null, tool_calls: [chatCall] },
      { role: 'tool', tool_call_id: 'a', content: output },
      { role: 'assistant', content: answer, refusal: null },
    ],
    ghost: [{ role: 'developer', content: 'Help.' }, user, { role: 'assistant', content: DONE }],
    wrap: (messages) => ({ model: 'm', messages, tools: [] }),
  },
  'openai-responses': {
    format: 'openai-responses',
    run: (output, answer = DONE) => [
      user,
      { type: 'reasoning', id: 'rs_1', summary: [] },
      { type: 'function_call', id: 'fc_1', call_id: 'a', name: 'refund', arguments: '{"order":7}', status: 'completed' },
      { type: 'function_call_output', call_id: 'a', output },
      { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answer, annotations: [] }] },
    ],
    ghost: [{ type: 'reasoning', id: 'rs_1', summary: [] }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: DONE }] }],
    wrap: (output) => ({ object: 'response', status: 'completed', output }),
  },
  anthropic: {
    format: 'anthropic',
    run: (output, answer = DONE) => [
      user,
      { role: 'assistant', content: [{ type: 'text', text: 'One moment.' }, { type: 'tool_use', id: 'a', name: 'refund', input: args }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: output }] },
      { role: 'assistant', content: [{ type: 'text', text: answer }] },
    ],
    ghost: [user, { role: 'assistant', content: [{ type: 'text', text: DONE }] }],
    wrap: (messages) => ({ model: 'm', system: 'Help.', messages }),
  },
  'ai-sdk steps': {
    format: 'ai-sdk',
    run: (output, answer = DONE) => [
      {
        stepNumber: 0,
        content: [{ type: 'tool-call', ...sdkCall }, { type: 'tool-result', ...sdkCall, output: JSON.parse(output) }],
        finishReason: 'tool-calls',
      },
      { stepNumber: 1, content: [{ type: 'text', text: answer }], finishReason: 'stop' },
    ],
    ghost: [{ stepNumber: 0, content: [{ type: 'text', text: DONE }], finishReason: 'stop' }],
    wrap: (steps) => ({ initialResponseMessages: [], steps, totalUsage: {} }),
  },
  'ai-sdk messages': {
    format: 'ai-sdk',
    run: (output, answer = DONE) => [
      user,
      { role: 'assistant', content: [{ type: 'tool-call', ...sdkCall }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'refund', output: { type: 'json', value: JSON.parse(output) } }] },
      { role: 'assistant', content: [{ type: 'text', text: answer }] },
    ],
    ghost: [user, { role: 'assistant', content: DONE }],
    wrap: (items) => ({ messages: items.slice(0, 1), responseMessages: items.slice(1) }),
  },
  langchain: {
    format: 'langchain',
    run: (output, answer = DONE) => [
      { type: 'human', content: 'Refund order 7' },
      { type: 'ai', content: '', tool_calls: [{ id: 'a', name: 'refund', args, type: 'tool_call' }], invalid_tool_calls: [] },
      { type: 'tool', content: output, tool_call_id: 'a', status: 'success' },
      { type: 'ai', content: answer, tool_calls: [] },
    ],
    ghost: [{ type: 'human', content: 'Refund order 7' }, { type: 'ai', content: DONE, tool_calls: [], invalid_tool_calls: [] }],
    wrap: (messages) => ({ messages, thread: 1 }),
  },
  'langchain stored': {
    format: 'langchain',
    run: (output, answer = DONE) => [
      { type: 'human', data: { content: 'Refund order 7' } },
      { type: 'ai', data: { content: [{ type: 'tool_use', id: 'a', name: 'refund', input: args }], tool_calls: [{ id: 'a', name: 'refund', args }] } },
      { type: 'tool', data: { content: output, tool_call_id: 'a' } },
      { type: 'ai', data: { content: answer } },
    ],
    ghost: [{ type: 'human', data: { content: 'Refund order 7' } }, { type: 'ai', data: { content: DONE } }],
    wrap: (messages) => ({ messages }),
  },
  'langchain serialized': {
    format: 'langchain',
    run: (output, answer = DONE) => [
      lc('HumanMessage', { content: 'Refund order 7' }),
      lc('AIMessage', { content: '', tool_calls: [{ id: 'a', name: 'refund', args }] }),
      lc('ToolMessage', { content: output, tool_call_id: 'a' }),
      lc('AIMessage', { content: answer }),
    ],
    ghost: [lc('HumanMessage', { content: 'Refund order 7' }), lc('AIMessage', { content: DONE })],
    wrap: (messages) => ({ messages }),
  },
};

const names = ['openai-chat', 'openai-responses', 'anthropic', 'ai-sdk', 'langchain'];
const OK = '{"success":true}';
const BAD = '{"success":false}';
const check = (format: string, content: unknown, ...more: string[]) => run(['check', file(content), '--format', format, ...more]);

describe.each(Object.entries(shapes))('%s', (_, { format, run: make, ghost, wrap }) => {
  it('reads a list and an object, and checks the calls', async () => {
    for (const items of [make(OK), wrap(make(OK))]) {
      expect(await check(format, items, '--require', 'refund')).toMatchObject({ code: 0, err: '' });
    }
    for (const items of [make(BAD), wrap(make(BAD))]) {
      const { code, out } = await check(format, items);
      expect(code).toBe(1);
      expect(out).toContain('- Call a: refund responded with success: false.');
    }
  });

  it('accepts a run without tool calls, and lets --require decide', async () => {
    for (const items of [ghost, wrap(ghost)]) {
      expect(await check(format, items)).toMatchObject({ code: 0, err: '' });
      const { code, out } = await check(format, items, '--require', 'refund');
      expect(code).toBe(1);
      expect(out).toContain('- Required tool refund: no successful call.');
    }
  });

  it('reads several transcripts from an array and from JSONL', async () => {
    const lists = [make(OK), make(BAD)];
    const objects = lists.map(wrap);
    const jsonl = (runs: unknown[]) => runs.map((r) => JSON.stringify(r)).join('\n');
    for (const content of [lists, objects, [lists[0], objects[1]], jsonl(lists), jsonl(objects)]) {
      const { code, out } = await check(format, content);
      expect(code).toBe(1);
      expect(out).toMatch(/^PASS .*#1: .*\nFAIL .*#2: /);
      expect(out).toContain('2 runs:');
    }
  });

  it('is refused by every other format, as a list and as an object', async () => {
    const others = ['onrecord', ...names].filter((name) => name !== format);
    const results = await Promise.all(others.flatMap((name) => [check(name, make(BAD)), check(name, wrap(make(BAD)))]));
    for (const result of results) expectRejected(result, /--format/);
  });

  it('refuses single messages, one per line or alone', async () => {
    const items = make(BAD);
    expectRejected(await check(format, items.map((item) => JSON.stringify(item)).join('\n')), 'a single message, not a whole transcript');
    expectRejected(await check(format, items.at(-1)), 'a single message');
  });

  it('refuses results whose calls are missing', async () => {
    const isStep = format === 'ai-sdk' && !('role' in (make(OK)[0] as object));
    const items = isStep
      ? [{ content: [{ type: 'tool-error', ...sdkCall, error: 'boom' }] }]
      : make(BAD).filter((_item, i, all) => i >= all.length - 2);
    expectRejected(await check(format, items), /item 1 has a tool result \("a"\) whose call is not in the transcript before it/);
  });

  it('refuses a result without its call next to a complete call', async () => {
    const rename = (items: unknown[]) => JSON.parse(JSON.stringify(items).replaceAll('"a"', '"gone"')) as unknown[];
    const isStep = format === 'ai-sdk' && !('role' in (make(OK)[0] as object));
    const [step] = rename(make(BAD)) as { content: unknown[] }[];
    const stray = isStep ? { content: step?.content.slice(1) } : rename(make(BAD)).at(-2);
    const message = /tool result \("gone"\) whose call is not in the transcript before it/;
    expectRejected(await check(format, [stray, ...make(OK)]), message);
    expectRejected(await check(format, [...make(OK), stray]), message);
    // The adapters join a result only with an earlier call.
    expectRejected(await check(format, [stray, ...rename(make(OK))]), message);
  });

  it('reads claims from the final message of a list', async () => {
    const claims = [{ tool: 'refund', description: 'Refund issued', input: { order: 7 } }];
    const answer = JSON.stringify({ result: { claims } });
    const { code, out } = await check(format, make(OK, answer), '--claims', 'result.claims', '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out).runs[0].claims).toMatchObject([{ tool: 'refund', status: 'verified', receiptId: 'a' }]);
    expect((await check(format, make(BAD, answer), '--claims', 'result.claims')).out).toContain('- Claim "Refund issued"');
    expectRejected(await check(format, make(OK, answer), '--claims', 'claims'), '--claims claims: no list there in the final assistant message');
    expectRejected(await check(format, make(OK), '--claims', 'claims'), 'the final assistant message is not JSON');
  });

  it('reads claims from the object around the list', async () => {
    const claims = [{ tool: 'send_sms' }];
    const { code, out } = await check(format, { ...wrap(make(OK)), state: { claims } }, '--claims', 'state.claims');
    expect(code).toBe(1);
    expect(out).toContain('- Claim (send_sms): No call to send_sms');
    // The final message is only read when there is no object.
    expectRejected(await check(format, wrap(make(OK, JSON.stringify({ claims }))), '--claims', 'claims'), 'in the transcript object');
  });
});

describe.each(names)('%s: what is not a transcript', (format) => {
  it.each([
    ['an empty list', '[]', /no runs/],
    ['an empty file', '', /no runs/],
    ['an empty transcript', { messages: [], steps: [], output: [] }, /the transcript is empty/],
    ['an empty transcript in an array', [[], []], /run 1: the transcript is empty/],
    ['an object without the list', { id: 1 }, /no list of messages/],
    ['a value', '7', /no list of messages/],
    ['a list of values', '["hi"]', /item 1 is not readable/],
    ['a list with one unknown object', [user, { hello: 1 }], /item 2 is not readable/],
    ['an unknown role', [{ role: 'model', content: 'hi' }], /item 1 is not readable/],
    ['a message without content', [user, { role: 'assistant' }], /item 2 is not readable/],
    ['old OpenAI function calls', [user, { role: 'assistant', content: null, function_call: { name: 'refund', arguments: '{}' } }], /function_call/],
    ['a chat UI message', [user, { role: 'assistant', content: '', parts: [{ type: 'tool-refund', state: 'output-error' }] }], /"parts"/],
    ['an AI SDK 4 UI message', [user, { role: 'assistant', content: '', toolInvocations: [{ toolName: 'refund' }] }], /"toolInvocations"/],
    ['tool calls in no known shape', [user, { role: 'assistant', content: '', tool_calls: [{ id: 'a' }] }], /tool_calls/],
    ['our own form', { claims: [], receipts: [] }, /no list of messages/],
  ])('refuses %s', async (_, content, message) => {
    expectRejected(await check(format, content), message);
  });

  it('names the bad transcript in an array, and prints nothing for the good one', async () => {
    const shape = Object.values(shapes).find((s) => s.format === format) as Shape;
    expectRejected(await check(format, [shape.wrap(shape.run(OK)), { id: 1 }]), /run 2: /);
  });
});

describe('README', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  it.each(names)('has a working example for %s', async (format) => {
    // The name on a line of its own, then the first JSON block after it.
    const example = readme.split(`\n\`${format}\``)[1]?.split('```json\n')[1]?.split('```')[0];
    const { code, out } = await check(format, example);
    expect(code).toBe(1);
    expect(out).toContain('- Call a: stripe_refund responded with success: false.');
  });
});

describe('details per format', () => {
  it('openai-chat: accepts tool calls saved without the null content', async () => {
    const [first, call, ...rest] = (shapes['openai-chat'] as Shape).run(BAD) as Record<string, unknown>[];
    const { content: _, ...bare } = call as Record<string, unknown>;
    expect((await check('openai-chat', [first, bare, ...rest])).code).toBe(1);
  });

  it('refuses an object with more tool calls under a key it does not read', async () => {
    const messages = (shapes['openai-chat'] as Shape).run(OK);
    const response = { messages, choices: [{ message: { role: 'assistant', tool_calls: [chatCall] } }] };
    expectRejected(await check('openai-chat', response), '"choices" holds tool calls that would not be read');
    const steps = (shapes['ai-sdk steps'] as Shape).run(OK);
    const earlier = (shapes['ai-sdk messages'] as Shape).run(BAD);
    expectRejected(await check('ai-sdk', { steps, messages: earlier }), '"messages" holds tool calls');
    expectRejected(await check('ai-sdk', { steps, initialResponseMessages: earlier }), '"initialResponseMessages" holds tool calls');
    expect((await check('ai-sdk', { steps, messages: [user] })).code).toBe(0);
  });

  it('openai-responses: joins input and output', async () => {
    const items = (shapes['openai-responses'] as Shape).run(BAD);
    expect((await check('openai-responses', { input: items.slice(0, 3), output: items.slice(3) })).code).toBe(1);
    expect((await check('openai-responses', { input: 'Refund order 7', output: items.slice(1) })).code).toBe(1);
    expectRejected(await check('openai-responses', { input: items, output: 'x' }), '"output" must be a list');
    expectRejected(await check('openai-responses', { input: 'Refund order 7' }), 'no list of messages');
  });

  it('openai-responses: accepts tools the provider runs, but not a reference to a missing item', async () => {
    const [, answer] = (shapes['openai-responses'] as Shape).ghost;
    expect((await check('openai-responses', [{ type: 'web_search_call', id: 'ws', status: 'completed' }, answer])).code).toBe(0);
    expectRejected(await check('openai-responses', [{ type: 'item_reference', id: 'fc_1' }, answer]), 'item_reference');
  });

  const answer = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: DONE }] };
  const pair = (type: string, call: object, output: object) => [
    { type, id: 'i1', call_id: 'c1', status: 'completed', ...call },
    { type: `${type}_output`, call_id: 'c1', ...output },
    answer,
  ];
  it.each([
    ['apply_patch_call', pair('apply_patch_call', { operation: { type: 'delete_file', path: 'a' } }, { status: 'failed', output: 'no such file' })],
    ['shell_call', pair('shell_call', { action: { commands: ['x'] }, environment: { type: 'local' } }, { output: [{ stdout: '', stderr: 'no', outcome: { type: 'exit', exit_code: 1 } }] })],
    ['local_shell_call', pair('local_shell_call', { action: { type: 'exec', command: ['x'], env: {} } }, { call_id: undefined, id: 'c1', output: '{"exit_code":1}' })],
    ['computer_call', pair('computer_call', { action: { type: 'screenshot' }, pending_safety_checks: [] }, { status: 'failed', output: { type: 'computer_screenshot', image_url: 'x' } })],
  ])('openai-responses: sees a failed %s, and refuses its output alone', async (_type, items) => {
    const { code, out } = await check('openai-responses', items);
    expect(code).toBe(1);
    expect(out).toContain('- Call c1: ');
    expect((await check('openai-responses', [items[0], answer])).code).toBe(0);
    expect((await check('openai-responses', [items[0], answer], '--fail-on-unverified')).code).toBe(1);
    expectRejected(await check('openai-responses', [items[1], answer]), 'a tool result ("c1") whose call is not');
  });

  it('openai-responses: refuses calls and outputs of a type it does not know', async () => {
    const [call, output] = pair('teleport_call', {}, { output: 'x' });
    expectRejected(await check('openai-responses', [call, answer]), 'item 1 is a "teleport_call", which is not read');
    const known = { type: 'function_call', call_id: 'c1', name: 'refund', arguments: '{}' };
    expectRejected(await check('openai-responses', [known, output, answer]), 'item 2 is a "teleport_call_output", which is not read');
    expectRejected(await check('openai-responses', { output: [answer], other: [call] }), '"other" holds tool calls');
  });

  it('openai-responses: accepts only what the provider ran itself', async () => {
    const search = (execution?: string) => [
      { type: 'tool_search_call', call_id: null, arguments: {}, execution },
      { type: 'tool_search_output', call_id: null, tools: [], execution },
      answer,
    ];
    const hosted = pair('shell_call', { action: { commands: ['x'] }, environment: { type: 'container_reference', container_id: 'k' } }, { output: [{ stdout: 'x', stderr: '', outcome: { type: 'exit', exit_code: 0 } }] });
    for (const items of [search('server'), hosted, pair('clock_call', {}, { output: '2026-01-01T00:00:00Z' })]) {
      expect(await check('openai-responses', items)).toMatchObject({ code: 0, err: '' });
    }
    for (const items of [search('client'), search()]) {
      expectRejected(await check('openai-responses', items), '"tool_search_call", which is not read');
    }
  });

  it('openai-responses: joins by call_id only, and lets an unfinished output through as unknown', async () => {
    const call = { type: 'function_call', id: 'fc_1', call_id: 'a', name: 'refund', arguments: '{}' };
    const output = { type: 'function_call_output', call_id: 'fc_1', output: BAD };
    expectRejected(await check('openai-responses', [call, output, answer]), 'a tool result ("fc_1") whose call is not');
    const partial = { ...output, call_id: 'a', status: 'incomplete' };
    expect((await check('openai-responses', [call, partial, answer])).code).toBe(0);
    expect((await check('openai-responses', [call, partial, answer], '--fail-on-unverified')).code).toBe(1);
  });

  it('langchain: joins calls and results without ids, one each', async () => {
    const call = { type: 'ai', content: '', tool_calls: [{ id: null, name: 'refund', args }] };
    const result = { type: 'tool', content: BAD, tool_call_id: null };
    expect((await check('langchain', [call, result])).code).toBe(1);
    expectRejected(await check('langchain', [call, { ...result, content: OK }, result]), 'item 3 has a tool result (without an id)');
    // Core gives results only to the calls of the latest message.
    expectRejected(await check('langchain', [call, call, { ...result, content: OK }, result]), 'item 4 has a tool result (without an id)');
    const bare = { type: 'function_call', name: 'refund', arguments: '{}' };
    const output = (text: string) => ({ type: 'function_call_output', output: text });
    expect((await check('openai-responses', [bare, bare, output(OK), output(BAD)])).code).toBe(1);
    expectRejected(await check('openai-responses', [bare, user, bare, output(OK), output(BAD)]), 'item 5 has a tool result (without an id)');
  });

  it('ai-sdk: refuses the denial of a call that is not there', async () => {
    const denial = { role: 'tool', content: [{ type: 'tool-approval-response', approvalId: 'p', approved: false }] };
    const call = { type: 'tool-call', ...sdkCall };
    const request = { type: 'tool-approval-request', approvalId: 'p', toolCallId: 'a' };
    expect((await check('ai-sdk', [{ role: 'assistant', content: [call, request] }, denial])).code).toBe(1);
    expectRejected(await check('ai-sdk', [{ role: 'assistant', content: [call] }, denial]), 'item 2 has a tool result');
  });

  it('ai-sdk: refuses a step whose toolCalls or toolResults are not all in its content', async () => {
    const call = { type: 'tool-call', ...sdkCall };
    const result = { type: 'tool-result', ...sdkCall, output: { success: true } };
    const step = { content: [call, result], toolCalls: [call], toolResults: [result] };
    expect(await check('ai-sdk', [step])).toMatchObject({ code: 0, err: '' });
    const lost = { ...sdkCall, toolCallId: 'b' };
    for (const [key, value] of [
      ['toolCalls', [call, lost]],
      ['toolCalls', [call, call]],
      ['toolCalls', { a: call }],
      ['toolResults', [result, { ...lost, output: { success: false } }]],
      ['toolResults', [{ ...result, output: { success: false } }]],
      ['toolResults', ['x']],
    ] as const) {
      expectRejected(await check('ai-sdk', [{ ...step, [key]: value }]), `its "${key}" are not all in its "content"`);
    }
    expectRejected(await check('ai-sdk', [{ content: [], toolResults: [result] }]), '"toolResults"');
    expectRejected(await check('ai-sdk', [{ role: 'assistant', content: 'x', toolResults: [result] }]), '"toolResults" is not read');
  });

  it('openai-responses: does not take an output with its own list for a transcript', async () => {
    const [first, , call, , last] = (shapes['openai-responses'] as Shape).run(OK);
    const output = { type: 'function_call_output', call_id: 'a', output: [{ type: 'input_text', text: BAD }] };
    expect((await check('openai-responses', [first, call, output, last])).out).toContain('success: false');
  });

  it('anthropic: accepts server tools and MCP blocks', async () => {
    const content = [
      { type: 'server_tool_use', id: 's', name: 'web_search', input: {} },
      { type: 'web_search_tool_result', tool_use_id: 's', content: [] },
      { type: 'mcp_tool_use', id: 'm', name: 'send', input: {} },
      { type: 'mcp_tool_result', tool_use_id: 'm', is_error: true, content: 'down' },
    ];
    const { code, out } = await check('anthropic', [user, { role: 'assistant', content }]);
    expect(code).toBe(1);
    expect(out).toContain('Call m');
    expectRejected(await check('langchain', [user, { role: 'assistant', content }]), 'mcp_tool_use');
  });

  it('ai-sdk: refuses parts from version 4, whose data would be lost', async () => {
    const messages = [
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'refund', args }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'refund', result: { success: false } }] },
    ];
    expectRejected(await check('ai-sdk', messages), 'AI SDK 4');
  });

  it('langchain: refuses calls that are only in the form of the provider', async () => {
    const human = { type: 'human', content: 'hi' };
    const block = { type: 'ai', content: [{ type: 'tool_use', id: 'a', name: 'refund', input: args }], tool_calls: [] };
    const extra = { type: 'ai', content: '', additional_kwargs: { tool_calls: [chatCall] } };
    expectRejected(await check('langchain', [human, block]), 'tool_use');
    expectRejected(await check('langchain', [human, extra]), 'tool_calls');
    const both = { ...extra, tool_calls: [{ id: 'a', name: 'refund', args }] };
    expect((await check('langchain', [human, both], '--fail-on-unverified')).code).toBe(1);
  });

  it('refuses claims that are not claims', async () => {
    const { run: make } = shapes['openai-chat'] as Shape;
    expectRejected(await check('openai-chat', make(OK, '{"claims":[{"name":"refund"}]}'), '--claims', 'claims'), 'claims[0].tool');
    expect((await check('openai-chat', make(OK, '{"claims":[]}'), '--claims', 'claims')).code).toBe(0);
  });

  it('applies the config, and reads stdin', async () => {
    const config = file({ rules: [{ tool: 'refund', success: { kind: 'pathExists', path: 'refund_id' } }] });
    const stdin = JSON.stringify((shapes['anthropic'] as Shape).run(OK));
    const { code, out } = await run(['check', '-', '--format', 'anthropic', '--config', config], stdin);
    expect(code).toBe(1);
    expect(out).toContain('FAIL  stdin: Not verified\n      - Call a: refund did not return refund_id.');
  });
});
