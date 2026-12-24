import { describe, expect, it } from 'vitest';
import {
	checkItem,
	claimsFromValue,
	fullInputs,
	receiptsFromSteps,
	rulesFromRows,
	rulesProblem,
	type CheckConfig,
} from '../nodes/VerifyAgent/adapter';

const config = (over: Partial<CheckConfig> = {}): CheckConfig => ({
	stepsField: 'intermediateSteps',
	claimsField: '',
	requiredTools: [],
	rules: [],
	failOnUnverified: false,
	failOnUnclaimedEffects: false,
	failOnRepeatedCalls: false,
	allowRecoveredCalls: false,
	...over,
});

/** A step shaped like the AI Agent node (version 3) writes it. */
const step = (tool: string, result: unknown, action: Record<string, unknown> = {}) => ({
	action: {
		tool,
		toolInput: {},
		log: `Calling ${tool}`,
		messageLog: [],
		toolCallId: 'call_1',
		type: 'tool_call',
		...action,
	},
	observation: typeof result === 'string' ? result : JSON.stringify(result),
});

describe('receiptsFromSteps', () => {
	it('returns undefined when steps are not a list', () => {
		expect(receiptsFromSteps(undefined)).toBeUndefined();
		expect(receiptsFromSteps('nope')).toBeUndefined();
		expect(receiptsFromSteps({})).toBeUndefined();
	});

	it('numbers receipts step-<index> and unwraps a one-item result list', () => {
		const receipts = receiptsFromSteps([
			step('stripe_refund', [{ success: false, error: 'invalid_currency' }]),
			step('lookup', [{ id: 1 }, { id: 2 }]),
		]);
		expect(receipts).toEqual([
			{
				id: 'step-0',
				tool: 'stripe_refund',
				input: {},
				output: { success: false, error: 'invalid_currency' },
			},
			{ id: 'step-1', tool: 'lookup', input: {}, output: [{ id: 1 }, { id: 2 }] },
		]);
	});

	it('keeps plain-text and empty observations as they are (fixture 9)', () => {
		const receipts = receiptsFromSteps([
			step('a', 'Message queued'),
			step('b', '""'),
			{ action: { tool: 'c' } },
		]);
		expect(receipts?.map((r) => r.output)).toEqual(['Message queued', '""', undefined]);
	});

	it('accepts an object observation, as older agent versions may give', () => {
		const receipts = receiptsFromSteps([
			{ action: { tool: 'a', toolInput: { x: 1 } }, observation: { ok: true } },
		]);
		expect(receipts?.[0]).toEqual({
			id: 'step-0',
			tool: 'a',
			input: { x: 1 },
			output: { ok: true },
		});
	});

	it('tolerates empty and missing toolInput (fixture 10)', () => {
		const receipts = receiptsFromSteps([
			step('a', [{ ok: true }], { toolInput: {} }),
			step('a', [{ ok: true }], { toolInput: '' }),
			{ action: { tool: 'a' }, observation: '[{"ok":true}]' },
		]);
		expect(receipts?.map((r) => r.input)).toEqual([{}, '', undefined]);
		expect(receipts?.every((r) => (r.output as { ok: boolean }).ok)).toBe(true);
	});

	it('turns an errored step into a receipt error', () => {
		const receipts = receiptsFromSteps([
			step(
				'send_sms',
				{ error: 'Invalid phone number', errorType: 'NodeApiError' },
				{ errored: true },
			),
			step('send_sms', '', { errored: true }),
			step('send_sms', [{ ok: true }], { hitlDenied: true }),
		]);
		expect(receipts?.map((r) => r.error)).toEqual([
			'Invalid phone number',
			'the tool failed',
			'the call was denied in human review',
		]);
	});

	it('never throws on malformed steps', () => {
		const receipts = receiptsFromSteps([
			null,
			7,
			'x',
			{},
			{ action: null },
			{ action: { tool: 5 } },
		]);
		expect(receipts).toHaveLength(6);
		expect(receipts?.every((r) => r.tool === 'unknown tool')).toBe(true);
	});
});

describe('fullInputs', () => {
	type Call = { id?: unknown; name?: unknown; args?: unknown };
	const message = (...calls: unknown[]) => ({ tool_calls: calls });
	const logged = (args: unknown, over: Call = {}): Call => ({
		id: 'call_1',
		name: 'refund',
		args,
		...over,
	});
	const refund = (toolInput: unknown, messageLog: unknown, action: Record<string, unknown> = {}) =>
		step('refund', [{ success: true }], { toolInput, messageLog, ...action });
	/** The full input found for each step, undefined where there is none. */
	const found = (...steps: unknown[]) => {
		const inputs = fullInputs(steps);
		return steps.map((_, index) => inputs.get(index));
	};

	it('adds id, log and type from the logged call with the same id', () => {
		const args = { id: 7, log: 'x', type: 'y', amount: 20 };
		expect(found(refund({ amount: 20 }, [message(logged(args))]))).toEqual([args]);
		// Nothing was removed: the call is known to have none of them.
		expect(found(refund({ amount: 20 }, [message(logged({ amount: 20 }))]))).toEqual([
			{ amount: 20 },
		]);
		expect(found(refund({}, [message(logged({ id: 7 }))]))).toEqual([{ id: 7 }]);
	});

	it('reads each form a message can take', () => {
		const args = { id: 7, amount: 20 };
		const toolUse = { type: 'tool_use', id: 'call_1', name: 'refund', input: args };
		for (const form of [
			{ lc_kwargs: message(logged(args)) },
			{ kwargs: message(logged(args)) },
			{ ...message(logged(args)), lc_kwargs: message(logged(args)) },
			// Anthropic with thinking: the calls are only in the content.
			{ tool_calls: [], content: [{ type: 'thinking', thinking: '' }, toolUse] },
			// Streamed: the content may hold an empty input next to the real call.
			{ ...message(logged(args)), content: [{ ...toolUse, input: {} }] },
		]) {
			expect(found(refund({ amount: 20 }, [form]))).toEqual([args]);
		}
	});

	it('keeps what n8n adds to the input of an MCP call', () => {
		const toolInput = {
			amount: 20,
			tool: 'MCP_refund',
			_n8nOriginalToolArg: { tool: 'x' },
		};
		expect(found(refund(toolInput, [message(logged({ id: 7, amount: 20 }))]))).toEqual([
			{ ...toolInput, id: 7 },
		]);
		expect(found(refund(toolInput, [message(logged({ ...toolInput, id: 7 }))]))).toEqual([
			{ ...toolInput, id: 7 },
		]);
	});

	it('tells parallel calls in one message apart', () => {
		const log = [message(logged({ id: 7 }), logged({ id: 8 }, { id: 'call_2' }))];
		const second = { toolCallId: 'call_2' };
		expect(found(refund({}, log), refund({}, log, second))).toEqual([{ id: 7 }, { id: 8 }]);
		// n8n keeps a message that parallel calls share on the first step only.
		expect(found(refund({}, log), refund({}, [], second))).toEqual([{ id: 7 }, { id: 8 }]);
	});

	it('does not read the log of another step when both have the same call id', () => {
		const log = [message(logged({ id: 7 }))];
		expect(found(refund({}, log), refund({}, []))).toEqual([{ id: 7 }, undefined]);
	});

	it.each([
		['no log', undefined],
		['an empty log', []],
		['another call id', [message(logged({ id: 7, amount: 20 }, { id: 'call_9' }))]],
		['another tool', [message(logged({ id: 7, amount: 20 }, { name: 'charge' }))]],
		['another value', [message(logged({ id: 7, amount: 50 }))]],
		['an argument n8n does not remove', [message(logged({ id: 7, amount: 20, to: 'x' }))]],
		[
			'two different calls with one id',
			[message(logged({ id: 7, amount: 20 }), logged({ id: 8, amount: 20 }))],
		],
		['an argument missing from the log', [message(logged({ id: 7 }))]],
		['unreadable arguments', [message(logged('{"id":7'))]],
	])('finds nothing with %s', (_, log) => {
		expect(found(refund({ amount: 20 }, log))).toEqual([undefined]);
	});

	it('needs a call id and a readable toolInput', () => {
		const log = (id: unknown) => [message(logged({ id: 7 }, { id }))];
		for (const id of [undefined, null, '', 5]) {
			expect(found(refund({}, log(id), { toolCallId: id }))).toEqual([undefined]);
		}
		for (const toolInput of [undefined, null, '', 'text', [1]]) {
			expect(found(refund(toolInput, log('call_1')))).toEqual([undefined]);
		}
	});

	it('never throws on malformed data', () => {
		const odd = [null, 7, 'x', [], {}, { tool_calls: 5 }, { content: 'text' }];
		const calls = [null, 7, {}, { id: 'call_1' }, { id: 'call_1', name: 'refund' }];
		const logs = [null, 'x', {}, odd, [message(...calls)], [{ lc_kwargs: 3, kwargs: [] }]];
		for (const log of logs) expect(found(refund({}, log))).toEqual([undefined]);
		expect(found(null, 7, {}, { action: null })).toEqual(Array(4).fill(undefined));
		expect(fullInputs('nope').size).toBe(0);

		const cyclic: Record<string, unknown> = { id: 7 };
		cyclic.self = cyclic;
		let deep: Record<string, unknown> = {};
		for (let i = 0; i < 100_000; i++) deep = { deep };
		for (const args of [cyclic, deep]) {
			const copy = { ...args };
			const item = {
				actions: [{ tool: 'refund', input: { id: 7 } }],
				intermediateSteps: [refund(copy, [message(logged(args))])],
			};
			expect(() => checkItem(item, config({ claimsField: 'actions' }))).not.toThrow();
		}
	});
});

describe('claimsFromValue', () => {
	it('reads a list or a JSON string', () => {
		const expected = {
			claims: [{ tool: 'send_sms', description: 'SMS sent' }, { tool: 'refund' }],
		};
		const list = [
			{ tool: ' send_sms ', description: 'SMS sent', extra: 1 },
			{ tool: 'refund', description: '' },
		];
		expect(claimsFromValue(list)).toEqual(expected);
		expect(claimsFromValue(JSON.stringify(list))).toEqual(expected);
		expect(claimsFromValue([])).toEqual({ claims: [] });
	});
	it('reads input as an object or a JSON string', () => {
		const input = { amount: 20 };
		expect(
			claimsFromValue([
				{ tool: 'a', input },
				{ tool: 'a', input: '{"amount":20}' },
			]),
		).toEqual({
			claims: [
				{ tool: 'a', input },
				{ tool: 'a', input },
			],
		});
		expect(
			claimsFromValue([
				{ tool: 'a', input: null },
				{ tool: 'a', input: '' },
			]),
		).toEqual({
			claims: [{ tool: 'a' }, { tool: 'a' }],
		});
		expect(claimsFromValue([{ tool: 'a', input: 'twenty' }]).problem).toBe(
			'the input of entry 1 is not an object',
		);
	});
	it('reports unusable values', () => {
		expect(claimsFromValue('I sent it').problem).toBe('it is not a list');
		expect(claimsFromValue({ tool: 'x' }).problem).toBe('it is not a list');
		expect(claimsFromValue([{ tool: 'a' }, { description: 'x' }]).problem).toBe(
			'entry 2 has no tool name',
		);
		expect(claimsFromValue(['send_sms']).problem).toBe('entry 1 has no tool name');
	});
});

describe('rulesFromRows', () => {
	it('maps rows to core rules', () => {
		expect(
			rulesFromRows([
				{ tool: 'lookup', effect: 'read', successCheck: 'auto', path: '', value: '' },
				{ tool: 'twilio', effect: 'unknown', successCheck: 'pathExists', path: 'sid', value: '' },
				{
					tool: 'stripe',
					effect: 'write',
					successCheck: 'pathEquals',
					path: 'status',
					value: 'succeeded',
				},
				{ tool: 'http', successCheck: 'pathEquals', path: 'ok', value: 'true' },
				{ tool: 'http2', successCheck: 'pathEquals', path: 'code', value: '200' },
				{ tool: 'x', successCheck: 'pathAbsent', path: 'error' },
				{ tool: 'nopath', successCheck: 'pathExists', path: ' ' },
				{ tool: '  ', effect: 'read' },
				{ tool: 'refund', identity: ' order_id, customer.id ,,' },
				{ tool: 'blank', identity: ' , ' },
			]),
		).toEqual([
			{ tool: 'lookup', effect: 'read' },
			{ tool: 'twilio', success: { kind: 'pathExists', path: 'sid' } },
			{
				tool: 'stripe',
				effect: 'write',
				success: { kind: 'pathEquals', path: 'status', value: 'succeeded' },
			},
			{ tool: 'http', success: { kind: 'pathEquals', path: 'ok', value: true } },
			{ tool: 'http2', success: { kind: 'pathEquals', path: 'code', value: 200 } },
			{ tool: 'x', success: { kind: 'pathAbsent', path: 'error' } },
			{ tool: 'nopath' },
			{ tool: 'refund', identity: ['order_id', 'customer.id'] },
			{ tool: 'blank' },
		]);
	});
});

describe('rulesProblem', () => {
	it('names the tool of a check that needs a field and has none', () => {
		for (const successCheck of ['pathEquals', 'pathExists', 'pathAbsent']) {
			for (const path of ['', ' ', '.', undefined]) {
				const rows = [{ tool: 'lookup' }, { tool: 'send_sms', successCheck, path }];
				expect(rulesProblem(rows)).toBe(
					'the rule for "send_sms" has a Success Check but no Field',
				);
			}
			expect(rulesProblem([{ tool: 'send_sms', successCheck, path: 'sid' }])).toBeUndefined();
		}
		expect(rulesProblem([{ tool: 'a', successCheck: 'auto', path: '' }, { tool: 'b' }])).toBe(
			undefined,
		);
	});
	it('makes the item not verified', () => {
		const item = { intermediateSteps: [step('send_sms', [{ success: true }])] };
		const result = checkItem(item, config({ rulesProblem: 'reason' }));
		expect(result.verdict.ok).toBe(false);
		expect(result.summary).toBe('Not verified: Tool Rules are incomplete: reason.');
	});
});

describe('checkItem, default mode', () => {
	it('happy path (fixture 1)', () => {
		const result = checkItem(
			{ output: 'Sent.', intermediateSteps: [step('send_sms', [{ success: true, sid: 'SM1' }])] },
			config(),
		);
		expect(result).toMatchObject({
			stepsMissing: false,
			verdict: { ok: true },
			summary: 'Verified: nothing failed.',
		});
	});

	it('false success (fixture 2)', () => {
		const item = {
			output: 'Issued a $20 refund',
			intermediateSteps: [step('Stripe_Refund', [{ success: false, error: 'invalid_currency' }])],
		};
		const result = checkItem(item, config());
		expect(result.verdict.ok).toBe(false);
		expect(result.verdict.failedCalls.map((r) => r.id)).toEqual(['step-0']);
		expect(result.summary).toBe('Not verified: failed calls: Stripe_Refund.');
	});

	it('ghost action with a required tool and an empty step list (fixture 3)', () => {
		const result = checkItem(
			{ output: 'I sent the SMS', intermediateSteps: [] },
			config({ requiredTools: ['Send SMS'] }),
		);
		expect(result).toMatchObject({
			stepsMissing: false,
			verdict: { ok: false, missingRequired: ['Send SMS'] },
			summary: 'Not verified: no successful call to required Send SMS.',
		});
	});

	it('an empty step list alone is fine: the agent called no tools', () => {
		expect(checkItem({ output: 'Hello!', intermediateSteps: [] }, config()).verdict.ok).toBe(true);
	});

	it('missing steps field (fixture 8)', () => {
		const result = checkItem({ output: 'I sent the SMS' }, config());
		expect(result.stepsMissing).toBe(true);
		expect(result.verdict.ok).toBe(false);
		expect(result.summary).toBe(
			'Not verified: no tool-call steps found in "intermediateSteps". Turn on Return Intermediate Steps in the AI Agent node\'s options.',
		);
	});

	it('reads steps from a custom, nested field', () => {
		const item = { agent: { steps: [step('a', [{ ok: false }])] } };
		expect(checkItem(item, config({ stepsField: 'agent.steps' })).verdict.failedCalls).toHaveLength(
			1,
		);
	});

	it('undetermined result (fixture 5)', () => {
		const item = { intermediateSteps: [step('send_sms', 'done')] };
		expect(checkItem(item, config()).verdict.ok).toBe(true);
		expect(checkItem(item, config({ failOnUnverified: true })).verdict.ok).toBe(false);
	});

	it('applies tool rules', () => {
		const item = { intermediateSteps: [step('twilio', [{ code: 21211, message: 'bad number' }])] };
		expect(checkItem(item, config()).verdict.ok).toBe(true);
		const rules = rulesFromRows([{ tool: 'Twilio', successCheck: 'pathExists', path: 'sid' }]);
		expect(checkItem(item, config({ rules })).verdict.ok).toBe(false);
	});

	it('merges two rule rows for the same tool', () => {
		const item = { intermediateSteps: [step('twilio', [{ code: 21211 }])] };
		const rules = rulesFromRows([
			{ tool: 'Twilio', effect: 'unknown', successCheck: 'pathExists', path: 'sid' },
			{ tool: 'twilio', effect: 'unknown', successCheck: 'auto', path: '', identity: 'to' },
		]);
		expect(checkItem(item, config({ rules })).verdict.failedCalls).toHaveLength(1);
	});

	it('does not take an error it cannot see for a success', () => {
		const rules = rulesFromRows([
			{ tool: 'send_sms', successCheck: 'pathAbsent', path: 'error_code' },
		]);
		const part = { type: 'text', text: '{"error_code":5}' };
		for (const output of [
			[{ error_code: 30003 }, { id: 1 }],
			[],
			[{ content: [part], isError: true }],
			[{ response: [part] }],
			[{ response: [part, part] }],
			[{ response: [part], structuredContent: { error_code: 5 } }],
		]) {
			const item = { intermediateSteps: [step('send_sms', output)] };
			expect(checkItem(item, config({ rules })).verdict.undeterminedCalls).toHaveLength(1);
		}
		const seen = { intermediateSteps: [step('send_sms', [{ error_code: 30003 }])] };
		expect(checkItem(seen, config({ rules })).verdict.failedCalls).toHaveLength(1);
	});

	it('fails an MCP result with isError', () => {
		const output = [{ content: [{ type: 'text', text: 'No such order' }], isError: true }];
		const item = { intermediateSteps: [step('refund', output)] };
		expect(checkItem(item, config()).verdict.ok).toBe(false);
	});
});

describe('checkItem, strict mode', () => {
	const strict = (over: Partial<CheckConfig> = {}) =>
		config({ claimsField: 'output.actions', ...over });

	it('ghost claim (fixture 4)', () => {
		const item = {
			output: {
				reply: 'Texted the customer.',
				actions: [{ tool: 'send_sms', description: 'SMS sent' }],
			},
			intermediateSteps: [step('lookup_customer', [{ ok: true, name: 'Ada' }])],
		};
		const result = checkItem(item, strict());
		expect(result.verdict.ok).toBe(false);
		expect(result.verdict.claims[0]).toMatchObject({ status: 'failed', evidence: 'none' });
		expect(result.summary).toContain('No call to send_sms was made in this run');
	});

	it('two claims, one receipt (fixture 6)', () => {
		const item = {
			output: { actions: [{ tool: 'send_sms' }, { tool: 'send_sms' }] },
			intermediateSteps: [step('send_sms', [{ success: true }])],
		};
		expect(checkItem(item, strict()).verdict.claims.map((c) => c.status)).toEqual([
			'verified',
			'failed',
		]);
	});

	it('unclaimed effect (fixture 7)', () => {
		const item = {
			output: { actions: [] },
			intermediateSteps: [step('refund', [{ success: true }])],
		};
		expect(checkItem(item, strict())).toMatchObject({
			verdict: { ok: true, unclaimedEffects: [{ id: 'step-0' }] },
		});
		expect(checkItem(item, strict({ failOnUnclaimedEffects: true })).verdict.ok).toBe(false);
	});

	it('compares claimed arguments with the call', () => {
		const run = (claimed: unknown, toolInput: unknown) =>
			checkItem(
				{
					output: { actions: [{ tool: 'refund', input: claimed }] },
					intermediateSteps: [step('refund', [{ success: true }], { toolInput })],
				},
				strict(),
			);
		expect(run({ amount: 20 }, { amount: '20', currency: 'usd' }).verdict.ok).toBe(true);
		expect(run({ amount: 20 }, { amount: 50 }).summary).toBe(
			'Not verified: 1 claim failed: refund was called with amount: 50, but the claim says amount: 20; unclaimed actions: refund.',
		);
		// n8n strips these names from toolInput, and here there is no message log to find them in.
		for (const name of ['id', 'log', 'type']) {
			const { verdict } = run({ [name]: 'x', amount: 20 }, { amount: 20 });
			expect(verdict).toMatchObject({ ok: true, claims: [{ status: 'unverified' }] });
		}
	});

	it('judges calls with and without a full record side by side', () => {
		const call = (id: string, toolInput: object, args?: object) =>
			step('refund', [{ success: true }], {
				toolInput,
				toolCallId: id,
				messageLog: args ? [{ tool_calls: [{ id, name: 'refund', args }] }] : [],
			});
		const known = call('a', { amount: 20 }, { id: 7, amount: 20 });
		const lacksId = call('b', { amount: 20 }, { amount: 20 });
		const unknown = call('c', { amount: 20 });
		const run = (...intermediateSteps: unknown[]) =>
			checkItem(
				{ output: { actions: [{ tool: 'refund', input: { id: 7 } }] }, intermediateSteps },
				strict(),
			).verdict.claims[0];
		expect(run(lacksId)).toMatchObject({ status: 'failed', receiptId: 'step-0' });
		expect(run(unknown)).toMatchObject({ status: 'unverified', receiptId: 'step-0' });
		expect(run(lacksId, unknown)).toMatchObject({ status: 'unverified', receiptId: 'step-1' });
		expect(run(unknown, lacksId)).toMatchObject({ status: 'unverified', receiptId: 'step-0' });
		expect(run(unknown, lacksId, known)).toMatchObject({
			status: 'verified',
			receiptId: 'step-2',
		});
	});

	it('routes to not verified when the claims cannot be read', () => {
		const steps = [step('send_sms', [{ success: true }])];
		const missing = checkItem({ output: 'I sent it', intermediateSteps: steps }, strict());
		expect(missing.verdict.ok).toBe(false);
		expect(missing.summary).toBe(
			'Not verified: could not read claims from "output.actions": it is missing.',
		);
		const wrong = checkItem(
			{ output: { actions: 'sent an sms' }, intermediateSteps: steps },
			strict(),
		);
		expect(wrong.summary).toBe(
			'Not verified: could not read claims from "output.actions": it is not a list.',
		);
	});
});

describe('checkItem, recovered calls', () => {
	const call = (id: string, toolInput: object, ok: boolean, args: object | null = toolInput) =>
		step('refund', [{ success: ok }], {
			toolInput,
			toolCallId: id,
			messageLog: args ? [{ tool_calls: [{ id, name: 'refund', args }] }] : [],
		});
	const run = (allowRecoveredCalls: boolean, ...intermediateSteps: unknown[]) =>
		checkItem({ intermediateSteps }, config({ allowRecoveredCalls }));

	it('lists a failed call that was retried, and passes it only when asked', () => {
		const steps = [call('a', { amount: 20 }, false), call('b', { amount: 20 }, true)];
		const off = run(false, ...steps);
		expect(off.verdict).toMatchObject({ ok: false, recoveredCalls: [{ id: 'step-0' }] });
		expect(off.summary).toBe('Not verified: failed calls: refund (a retry succeeded).');
		expect(run(true, ...steps).verdict).toMatchObject({
			ok: true,
			failedCalls: [{ id: 'step-0' }],
			recoveredCalls: [{ id: 'step-0' }],
		});
	});

	it('needs the message log, which shows whether the id was the same', () => {
		const other = [
			call('a', { amount: 20 }, false, { id: 7, amount: 20 }),
			call('b', { amount: 20 }, true, { id: 8, amount: 20 }),
		];
		expect(run(true, ...other).verdict).toMatchObject({ ok: false, recoveredCalls: [] });
		const unlogged = [call('a', { amount: 20 }, false, null), call('b', { amount: 20 }, true, null)];
		expect(run(true, ...unlogged).verdict).toMatchObject({ ok: false, recoveredCalls: [] });
	});
});

describe('checkItem, repeated calls', () => {
	it('lists the second of two equal calls and fails only when asked', () => {
		const sms = () => step('send_sms', [{ success: true }], { toolInput: { to: '+1555' } });
		const item = { intermediateSteps: [sms(), sms()] };
		expect(checkItem(item, config()).verdict).toMatchObject({
			ok: true,
			repeatedCalls: [{ id: 'step-1' }],
		});
		expect(checkItem(item, config({ failOnRepeatedCalls: true })).summary).toBe(
			'Not verified: repeated calls: send_sms.',
		);
	});
});
