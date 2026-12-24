import type { IExecuteFunctions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { VerifyAgent } from '../nodes/VerifyAgent/VerifyAgent.node';

/** Runs the node on one item, with n8n's functions replaced by simple ones. */
const run = (rows: unknown[], continueOnFail = false) => {
	const steps = [{ action: { tool: 'send_sms', toolInput: {} }, observation: '[{"success":true}]' }];
	const context = {
		getInputData: () => [{ json: { intermediateSteps: steps } }],
		getNodeParameter: (name: string, _: number, fallback: unknown) =>
			name === 'toolRules.rule' ? rows : fallback,
		continueOnFail: () => continueOnFail,
		getNode: () => ({ name: 'Verify Agent' }),
	};
	return new VerifyAgent().execute.call(context as unknown as IExecuteFunctions);
};

describe('a Success Check without a Field', () => {
	const rows = [{ tool: 'send_sms', effect: 'unknown', successCheck: 'pathExists', path: '' }];

	it('stops the node with an error that names the tool', async () => {
		await expect(run(rows)).rejects.toMatchObject({
			name: 'NodeOperationError',
			message: 'Tool Rules are incomplete: the rule for "send_sms" has a Success Check but no Field',
			context: { itemIndex: 0 },
		});
	});

	it('goes to Not verified when the node continues on errors', async () => {
		const [verified, notVerified] = await run(rows, true);
		expect(verified).toEqual([]);
		expect(notVerified).toMatchObject([{ json: { onrecord: { ok: false } } }]);
	});

	it('is no problem for the automatic check', async () => {
		const [verified] = await run([{ ...rows[0], successCheck: 'auto' }]);
		expect(verified).toHaveLength(1);
	});
});
