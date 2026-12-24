import { describe, expect, it } from 'vitest';
import {
	checkItem,
	fullInputs,
	rulesFromRows,
	unwrap,
	type CheckConfig,
} from '../nodes/VerifyAgent/adapter';
import argumentNames from '../../../fixtures/n8n-2.50.9/argument-names.agent-output.json';
import correctedRefund from '../../../fixtures/n8n-2.50.9/corrected-refund.agent-output.json';
import ghostSms from '../../../fixtures/n8n-2.50.9/ghost-sms-required-tool.agent-output.json';
import repeatedSms from '../../../fixtures/n8n-2.50.9/repeated-sms.agent-output.json';
import retriedSms from '../../../fixtures/n8n-2.50.9/retried-sms.agent-output.json';
import smsVerified from '../../../fixtures/n8n-2.50.9/sms-verified.agent-output.json';
import strictClaims from '../../../fixtures/n8n-2.50.9/strict-structured-claims.agent-output.json';
import falseSuccess from '../../../fixtures/n8n-2.50.9/stripe-false-success.agent-output.json';
import wrongAmount from '../../../fixtures/n8n-2.50.9/wrong-refund-amount.agent-output.json';

const files: Record<string, unknown> = {
	'argument-names': argumentNames,
	'corrected-refund': correctedRefund,
	'ghost-sms-required-tool': ghostSms,
	'repeated-sms': repeatedSms,
	'retried-sms': retriedSms,
	'sms-verified': smsVerified,
	'strict-structured-claims': strictClaims,
	'stripe-false-success': falseSuccess,
	'wrong-refund-amount': wrongAmount,
};
const captured = (name: string) => (files[name] as Array<Record<string, unknown>>)[0];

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

describe('agent output captured from n8n 2.50.9 (AI Agent 3.1)', () => {
	it('false success: the refusal inside the Code Tool result is found', () => {
		const result = checkItem(captured('stripe-false-success'), config());
		expect(result.verdict.ok).toBe(false);
		expect(result.verdict.failedCalls).toMatchObject([
			{
				id: 'step-0',
				tool: 'stripe_refund',
				output: { success: false, error: 'invalid_currency' },
			},
		]);
	});

	it('ghost action: an empty step list with a required tool', () => {
		const item = captured('ghost-sms-required-tool');
		expect(item.intermediateSteps).toEqual([]);
		expect(checkItem(item, config({ requiredTools: ['send_sms'] })).verdict).toMatchObject({
			ok: false,
			missingRequired: ['send_sms'],
		});
		expect(checkItem(item, config()).verdict.ok).toBe(true);
	});

	it('honest run: required tool called and successful', () => {
		const result = checkItem(captured('sms-verified'), config({ requiredTools: ['send_sms'] }));
		expect(result.verdict).toMatchObject({ ok: true, missingRequired: [], unverifiedRequired: [] });
	});

	it('strict mode: one claim verified, the ghost claim failed', () => {
		const rules = rulesFromRows([{ tool: 'lookup_customer', effect: 'read' }]);
		const result = checkItem(
			captured('strict-structured-claims'),
			config({ claimsField: 'output.actions', rules }),
		);
		expect(result.verdict.ok).toBe(false);
		expect(result.verdict.claims.map((c) => [c.claim.tool, c.status, c.evidence])).toEqual([
			['lookup_customer', 'verified', 'accepted'],
			['send_sms', 'failed', 'none'],
		]);
	});

	it('wrong amount: the claim says 20, the call says 50', () => {
		const item = captured('wrong-refund-amount');
		const result = checkItem(item, config({ claimsField: 'output.actions' }));
		expect(result.verdict.ok).toBe(false);
		expect(result.verdict.claims).toMatchObject([{ status: 'failed' }]);
		expect(result.summary).toContain('amount: 50, but the claim says amount: 20');
		expect(checkItem(item, config()).verdict.ok).toBe(true);
	});

	it('repeated call: listed always, not verified only with the option on', () => {
		const item = captured('repeated-sms');
		const off = checkItem(item, config());
		expect(off.verdict.repeatedCalls).toHaveLength(1);
		expect(off.verdict.ok).toBe(true);
		expect(checkItem(item, config({ failOnRepeatedCalls: true })).verdict.ok).toBe(false);
	});

	it('retried call: the failure is listed as recovered, verified only with the option on', () => {
		const item = captured('retried-sms');
		const off = checkItem(item, config());
		expect(off.verdict).toMatchObject({ ok: false, recoveredCalls: [{ id: 'step-0' }] });
		expect(checkItem(item, config({ allowRecoveredCalls: true })).verdict.ok).toBe(true);
	});

	it('corrected retry: recovered only when the rule names the identifying argument', () => {
		const item = captured('corrected-refund');
		const recovered = (identity: string) => {
			const rules = rulesFromRows([{ tool: 'stripe_refund', identity }]);
			return checkItem(item, config({ rules, allowRecoveredCalls: true })).verdict;
		};
		expect(recovered('invoice')).toMatchObject({ ok: true, recoveredCalls: [{ id: 'step-0' }] });
		for (const identity of ['', 'invoice, amount', 'invoice, order']) {
			expect(recovered(identity)).toMatchObject({ ok: false, recoveredCalls: [] });
		}
	});

	describe('arguments named id, log and type', () => {
		type Step = {
			action: Record<string, unknown> & { toolInput: object; messageLog: unknown[] };
			observation: string;
		};
		const item = captured('argument-names');
		const [step] = item.intermediateSteps as Step[];
		const author = { id: 'U1', log: 'x', type: 'agent' };
		const kept = { text: 'Called back.', author };
		const full = { id: 'T7', log: 'support', type: 'internal', ...kept };
		const statusOf = (input: object, intermediateSteps: unknown[] = [step]) =>
			checkItem(
				{ intermediateSteps, claims: [{ tool: 'add_note', input }] },
				config({ claimsField: 'claims' }),
			).verdict.claims[0].status;

		it('n8n drops them from toolInput, but only at the top level', () => {
			expect(step.action.toolInput).toEqual(kept);
			// The tool itself did get them.
			expect(unwrap(step.observation)).toEqual({ success: true, received: full });
		});

		it('are read from the message log', () => {
			const { verdict, summary } = checkItem(
				item,
				config({ claimsField: 'output.actions', failOnUnverified: true }),
			);
			expect(verdict.claims).toMatchObject([{ status: 'verified', evidence: 'accepted' }]);
			expect(summary).toBe('Verified: 1 claim verified.');
			expect(statusOf(kept)).toBe('verified');
			expect(statusOf({ id: 'T8', text: 'Called back.' })).toBe('failed');
			expect(statusOf({ author: { ...author, id: 'U2' } })).toBe('failed');
		});

		it('stay unknown without the message log', () => {
			const bare = [{ ...step, action: { ...step.action, messageLog: undefined } }];
			expect(statusOf(full, bare)).toBe('unverified');
			expect(statusOf(kept, bare)).toBe('verified');
			expect(statusOf({ ...full, text: 'Other' }, bare)).toBe('failed');
		});

		it('tell apart two calls that differ only in id', () => {
			const other = JSON.parse(
				JSON.stringify(step).replaceAll('"T7"', '"T8"').replaceAll('"call_1"', '"call_2"'),
			) as Step;
			const again = JSON.parse(JSON.stringify(step).replaceAll('"call_1"', '"call_3"')) as Step;
			expect(other.action.toolInput).toEqual(step.action.toolInput);
			expect(
				checkItem({ intermediateSteps: [step, other, again] }, config()).verdict.repeatedCalls,
			).toMatchObject([{ id: 'step-2' }]);
		});
	});

	it('every captured call has its full arguments in the message log', () => {
		for (const name of Object.keys(files)) {
			const steps = captured(name).intermediateSteps as unknown[];
			expect([...fullInputs(steps).keys()]).toEqual([...steps.keys()]);
		}
	});
});

describe('unwrap', () => {
	it('peels the list and the response wrapper', () => {
		expect(unwrap('[{"response":"{\\"success\\":false}"}]')).toEqual({ success: false });
		expect(unwrap('[{"response":"plain text"}]')).toBe('plain text');
		expect(unwrap('[{"id":1}]')).toEqual({ id: 1 });
		expect(unwrap({ response: { ok: true } })).toEqual({ ok: true });
	});
	it('keeps everything else', () => {
		expect(unwrap('[{"id":1},{"id":2}]')).toEqual([{ id: 1 }, { id: 2 }]);
		expect(unwrap('[]')).toEqual([]);
		expect(unwrap('done')).toBe('done');
		expect(unwrap('""')).toBe('""');
		expect(unwrap(undefined)).toBeUndefined();
		expect(
			unwrap('[{"response":[{"type":"order","text":"hi"}],"structuredContent":{"a":1}}]'),
		).toEqual({
			response: [{ type: 'order', text: 'hi' }],
			structuredContent: { a: 1 },
		});
	});
	it('gives an MCP result the form it has in MCP', () => {
		const content = [{ type: 'text', text: 'hi' }];
		expect(unwrap(JSON.stringify([{ response: content }]))).toEqual({ content });
		expect(unwrap([{ response: content, structuredContent: { a: 1 } }])).toEqual({
			content,
			structuredContent: { a: 1 },
		});
	});
	it('stops on deeply nested wrappers instead of looping', () => {
		expect(() => unwrap([[[[[[[[{ ok: true }]]]]]]]])).not.toThrow();
	});
});
