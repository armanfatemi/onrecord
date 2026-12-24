import { describe, expect, it } from 'vitest';
import { checkItem, rulesFromRows, unwrap, type CheckConfig } from '../nodes/VerifyAgent/adapter';
import ghostSms from '../../../fixtures/n8n-2.50.9/ghost-sms-required-tool.agent-output.json';
import smsVerified from '../../../fixtures/n8n-2.50.9/sms-verified.agent-output.json';
import strictClaims from '../../../fixtures/n8n-2.50.9/strict-structured-claims.agent-output.json';
import falseSuccess from '../../../fixtures/n8n-2.50.9/stripe-false-success.agent-output.json';

const files: Record<string, unknown> = {
	'ghost-sms-required-tool': ghostSms,
	'sms-verified': smsVerified,
	'strict-structured-claims': strictClaims,
	'stripe-false-success': falseSuccess,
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
			unwrap('[{"response":[{"type":"text","text":"hi"}],"structuredContent":{"a":1}}]'),
		).toEqual({
			response: [{ type: 'text', text: 'hi' }],
			structuredContent: { a: 1 },
		});
	});
	it('stops on deeply nested wrappers instead of looping', () => {
		expect(() => unwrap([[[[[[[[{ ok: true }]]]]]]]])).not.toThrow();
	});
});
