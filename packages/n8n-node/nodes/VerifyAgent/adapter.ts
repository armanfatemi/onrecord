/**
 * Turns the data an n8n AI Agent node emits into input for the core library.
 * Plain data in, plain data out: this file must not import from n8n.
 */
import { getPath, parseOutput, summarize, verify } from '@onrecord/core';
import type { Claim, Receipt, SuccessRule, ToolRule, Verdict } from '@onrecord/core';

export type CheckConfig = {
	stepsField: string;
	claimsField: string;
	requiredTools: string[];
	rules: ToolRule[];
	failOnUnverified: boolean;
	failOnUnclaimedEffects: boolean;
	failOnRepeatedCalls: boolean;
};

export type CheckResult = {
	verdict: Verdict;
	summary: string;
	/** The steps field is absent, so the agent's tool calls cannot be seen at all. */
	stepsMissing: boolean;
};

/** One row of the Tool Rules parameter, as n8n hands it over. */
export type RuleRow = {
	tool?: unknown;
	effect?: unknown;
	successCheck?: unknown;
	path?: unknown;
	value?: unknown;
};

/** Argument names n8n removes from `toolInput`; see docs/assumptions.md, item 2. */
const UNRECORDED_ARGUMENTS = ['id', 'log', 'type'];

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function errorText(observation: unknown, fallback: string): string {
	const detail = isObject(observation) ? observation.error : observation;
	if (typeof detail === 'string' && detail.trim() !== '') return detail.trim();
	if (isObject(detail) && typeof detail.message === 'string') return detail.message;
	return fallback;
}

/**
 * Peels off the packaging n8n puts around a tool result, so rules and
 * heuristics see the result itself:
 * - a JSON string is parsed;
 * - a list with exactly one item becomes that item;
 * - an object whose only field is `response` (what the Code Tool and other
 *   text-returning tools produce) becomes the value of that field.
 * Longer lists, empty lists and plain text are kept as they are.
 */
export function unwrap(observation: unknown): unknown {
	let output = parseOutput(observation);
	for (let depth = 0; depth < 4; depth++) {
		if (Array.isArray(output) && output.length === 1) {
			output = output[0];
		} else if (isObject(output) && Object.keys(output).length === 1 && 'response' in output) {
			output = parseOutput(output.response);
		} else {
			break;
		}
	}
	return output;
}

/**
 * Maps the agent's intermediate steps to receipts, ids `step-<index>`.
 *
 * The current AI Agent node writes each tool result as a JSON string holding
 * the list of items the tool returned; see `unwrap`. Returns undefined when `steps` is not a list.
 */
export function receiptsFromSteps(steps: unknown): Receipt[] | undefined {
	if (!Array.isArray(steps)) return undefined;
	return steps.map((step: unknown, index): Receipt => {
		const action = isObject(step) && isObject(step.action) ? step.action : {};
		const receipt: Receipt = { id: `step-${index}`, tool: text(action.tool) || 'unknown tool' };
		if (action.toolInput !== undefined) receipt.input = action.toolInput;

		const output = unwrap(isObject(step) ? step.observation : undefined);
		if (output !== undefined) receipt.output = output;

		if (action.hitlDenied === true) {
			receipt.error = 'the call was denied in human review';
		} else if (action.errored === true) {
			receipt.error = errorText(output, 'the tool failed');
		}
		return receipt;
	});
}

/**
 * Reads `[{ tool, description?, input?, receiptId? }]`, given as a list or as a
 * JSON string. `input` may be a JSON string too; null and '' mean not given.
 */
export function claimsFromValue(value: unknown): { claims: Claim[]; problem?: string } {
	const list = parseOutput(value);
	if (!Array.isArray(list)) return { claims: [], problem: 'it is not a list' };
	const claims: Claim[] = [];
	for (const [index, entry] of list.entries()) {
		const tool = isObject(entry) ? text(entry.tool) : '';
		if (!isObject(entry) || tool === '') {
			return { claims: [], problem: `entry ${index + 1} has no tool name` };
		}
		const claim: Claim = { tool };
		if (text(entry.description) !== '') claim.description = text(entry.description);
		const input = parseOutput(entry.input);
		if (isObject(input)) {
			claim.input = input;
		} else if (input !== undefined && input !== null && input !== '') {
			return { claims: [], problem: `the input of entry ${index + 1} is not an object` };
		}
		if (text(entry.receiptId) !== '') claim.receiptId = text(entry.receiptId);
		claims.push(claim);
	}
	return { claims };
}

/** Rule values are typed as text in n8n. `true`, `200` and `"x"` are read as JSON. */
function ruleValue(raw: unknown): unknown {
	if (typeof raw !== 'string') return raw;
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
}

export function rulesFromRows(rows: RuleRow[]): ToolRule[] {
	const rules: ToolRule[] = [];
	for (const row of rows) {
		const tool = text(row.tool);
		if (tool === '') continue;
		const rule: ToolRule = { tool };
		if (row.effect === 'read' || row.effect === 'write') rule.effect = row.effect;
		const path = text(row.path);
		let success: SuccessRule | undefined;
		if (path !== '') {
			if (row.successCheck === 'pathEquals') {
				success = { kind: 'pathEquals', path, value: ruleValue(row.value) };
			} else if (row.successCheck === 'pathExists' || row.successCheck === 'pathAbsent') {
				success = { kind: row.successCheck, path };
			}
		}
		if (success) rule.success = success;
		rules.push(rule);
	}
	return rules;
}

/** Runs the whole check for one n8n item. Never throws. */
export function checkItem(json: Record<string, unknown>, config: CheckConfig): CheckResult {
	const receipts = receiptsFromSteps(getPath(json, config.stepsField));
	const stepsMissing = receipts === undefined;

	let claims: Claim[] = [];
	let claimsProblem: string | undefined;
	if (config.claimsField !== '') {
		const value = getPath(json, config.claimsField);
		const read =
			value === undefined || value === null
				? { claims: [], problem: 'it is missing' }
				: claimsFromValue(value);
		claims = read.claims;
		claimsProblem = read.problem;
	}

	const verdict = verify({
		claims,
		receipts: receipts ?? [],
		rules: config.rules,
		requiredTools: config.requiredTools,
		options: {
			failOnUnverified: config.failOnUnverified,
			failOnUnclaimedEffects: config.failOnUnclaimedEffects,
			failOnRepeatedCalls: config.failOnRepeatedCalls,
			unrecordedArguments: UNRECORDED_ARGUMENTS,
		},
	});

	if (stepsMissing) {
		verdict.ok = false;
		return {
			verdict,
			stepsMissing,
			summary: `Not verified: no tool-call steps found in "${config.stepsField}". Turn on Return Intermediate Steps in the AI Agent node's options.`,
		};
	}
	if (claimsProblem !== undefined) {
		verdict.ok = false;
		return {
			verdict,
			stepsMissing,
			summary: `Not verified: could not read claims from "${config.claimsField}": ${claimsProblem}.`,
		};
	}
	return { verdict, stepsMissing, summary: summarize(verdict) };
}
