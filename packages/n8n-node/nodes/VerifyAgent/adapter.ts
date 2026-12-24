/**
 * Turns the data an n8n AI Agent node emits into input for the core library.
 * Plain data in, plain data out: this file must not import from n8n.
 */
import { getPath, parseOutput, sameInput, summarize, verify } from '@onrecord/core';
import type { Claim, Receipt, SuccessRule, ToolRule, Verdict } from '@onrecord/core';

export type CheckConfig = {
	stepsField: string;
	claimsField: string;
	requiredTools: string[];
	rules: ToolRule[];
	failOnUnverified: boolean;
	failOnUnclaimedEffects: boolean;
	failOnRepeatedCalls: boolean;
	allowRecoveredCalls: boolean;
	/** From `rulesProblem`. The item is not verified when this is set. */
	rulesProblem?: string;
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
	identity?: unknown;
};

/** Argument names n8n removes from `toolInput`; see docs/assumptions.md, item 2. */
const UNRECORDED_ARGUMENTS = ['id', 'log', 'type'];
/** Names n8n adds to `toolInput` for calls to MCP tools. */
const ADDED_ARGUMENTS = ['tool', '_n8nOriginalToolArg'];
/** The kinds of parts in the content of an MCP tool result. */
const MCP_PART_TYPES = ['text', 'image', 'audio', 'resource', 'resource_link'];

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const has = (object: object, key: string): boolean =>
	Object.prototype.hasOwnProperty.call(object, key);

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function errorText(observation: unknown, fallback: string): string {
	const detail = isObject(observation) ? observation.error : observation;
	if (typeof detail === 'string' && detail.trim() !== '') return detail.trim();
	if (isObject(detail) && typeof detail.message === 'string') return detail.message;
	return fallback;
}

/** Whether a value is the `content` of an MCP tool result: a list of texts, images and the like. */
const isMcpContent = (v: unknown): v is unknown[] =>
	Array.isArray(v) &&
	v.length > 0 &&
	v.every((part) => isObject(part) && MCP_PART_TYPES.includes(text(part.type)));

/**
 * Peels off the packaging n8n puts around a tool result, so rules and
 * heuristics see the result itself:
 * - a JSON string is parsed;
 * - a list with exactly one item becomes that item;
 * - an object whose only field is `response` (what the Code Tool and other
 *   text-returning tools produce) becomes the value of that field;
 * - an object whose `response` is the content of an MCP result gets the form MCP
 *   itself uses, `{ content: [...] }`, by which the core library knows it.
 * Longer lists, empty lists and plain text are kept as they are.
 */
export function unwrap(observation: unknown): unknown {
	let output = parseOutput(observation);
	for (let depth = 0; depth < 4; depth++) {
		if (Array.isArray(output) && output.length === 1) {
			output = output[0];
		} else if (isObject(output) && isMcpContent(output.response)) {
			const { response: content, ...rest } = output;
			return { content, ...rest };
		} else if (isObject(output) && Object.keys(output).length === 1 && 'response' in output) {
			output = parseOutput(output.response);
		} else {
			break;
		}
	}
	return output;
}

type LoggedCall = { id: unknown; name: unknown; args: unknown };

/** The tool calls in a step's `messageLog`: the messages in which the model asked for them. */
function loggedCalls(messageLog: unknown): LoggedCall[] {
	return list(messageLog)
		.filter(isObject)
		.flatMap((message) => {
			// The same fields can also sit under `lc_kwargs`, or `kwargs` in LangChain's own JSON.
			const forms = [message, message.lc_kwargs, message.kwargs].filter(isObject);
			const calls = forms
				.flatMap((form) => list(form.tool_calls))
				.filter(isObject)
				.map(({ id, name, args }): LoggedCall => ({ id, name, args }));
			// With Anthropic thinking on, n8n puts the calls only in the message content.
			const blocks = forms
				.flatMap((form) => list(form.content))
				.filter(isObject)
				.filter(({ type, id }) => type === 'tool_use' && !calls.some((call) => call.id === id))
				.map(({ id, name, input }): LoggedCall => ({ id, name, args: input }));
			return [...calls, ...blocks];
		});
}

/** True when what n8n removes and adds explains every difference between the two. */
const explains = (args: Record<string, unknown>, toolInput: Record<string, unknown>): boolean =>
	Object.keys(args).every((key) =>
		has(toolInput, key) ? sameInput(args[key], toolInput[key]) : UNRECORDED_ARGUMENTS.includes(key),
	) && Object.keys(toolInput).every((key) => has(args, key) || ADDED_ARGUMENTS.includes(key));

/**
 * The complete input of each step for which `messageLog` settles it, by step
 * index. A step is left out when its call is not in the log, or when the log
 * leaves any doubt about which call it was or what its arguments were.
 */
export function fullInputs(steps: unknown): Map<number, Record<string, unknown>> {
	const actions = list(steps).map((step) =>
		isObject(step) && isObject(step.action) ? step.action : {},
	);
	const logs = actions.map((action) => loggedCalls(action.messageLog));
	const everyCall = logs.flat();

	const inputs = new Map<number, Record<string, unknown>>();
	actions.forEach(({ toolCallId: id, tool, toolInput }, index) => {
		if (text(id) === '' || !isObject(toolInput)) return;
		let logged = logs[index].filter((call) => call.id === id);
		// A message that parallel calls share can be in the log of the first one only.
		if (logged.length === 0 && actions.filter((a) => a.toolCallId === id).length === 1) {
			logged = everyCall.filter((call) => call.id === id);
		}
		const [first, ...others] = logged
			.filter((call) => text(call.name) !== '' && text(call.name) === text(tool))
			.map((call) => call.args);
		if (!isObject(first) || !others.every((args) => sameInput(first, args))) return;
		if (explains(first, toolInput)) inputs.set(index, { ...first, ...toolInput });
	});
	return inputs;
}

const receiptId = (index: number): string => `step-${index}`;

/**
 * Maps the agent's intermediate steps to receipts, ids `step-<index>`.
 *
 * The current AI Agent node writes each tool result as a JSON string holding
 * the list of items the tool returned; see `unwrap`. The input comes from
 * `inputs` where it has the step, otherwise from `toolInput`. Returns undefined
 * when `steps` is not a list.
 */
export function receiptsFromSteps(
	steps: unknown,
	inputs = fullInputs(steps),
): Receipt[] | undefined {
	if (!Array.isArray(steps)) return undefined;
	return steps.map((step: unknown, index): Receipt => {
		const action = isObject(step) && isObject(step.action) ? step.action : {};
		const receipt: Receipt = {
			id: receiptId(index),
			tool: text(action.tool) || 'unknown tool',
		};
		const input = inputs.get(index) ?? action.toolInput;
		if (input !== undefined) receipt.input = input;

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

const PATH_CHECKS = ['pathEquals', 'pathExists', 'pathAbsent'];

/** What is wrong with the rows, if anything: a check that needs a field but names none would be skipped. */
export function rulesProblem(rows: RuleRow[]): string | undefined {
	const row = rows.find(
		({ tool, successCheck, path }) =>
			text(tool) !== '' &&
			PATH_CHECKS.includes(text(successCheck)) &&
			!/[^.\s]/.test(text(path)),
	);
	return row && `the rule for "${text(row.tool)}" has a Success Check but no Field`;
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
		const identity = text(row.identity)
			.split(',')
			.map((name) => name.trim())
			.filter((name) => name !== '');
		if (identity.length > 0) rule.identity = identity;
		rules.push(rule);
	}
	return rules;
}

/** Runs the whole check for one n8n item. Never throws. */
export function checkItem(json: Record<string, unknown>, config: CheckConfig): CheckResult {
	const steps = getPath(json, config.stepsField);
	const inputs = fullInputs(steps);
	const receipts = receiptsFromSteps(steps, inputs);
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
			allowRecoveredCalls: config.allowRecoveredCalls,
			unrecordedArguments: UNRECORDED_ARGUMENTS,
			completeReceipts: [...inputs.keys()].map(receiptId),
		},
	});

	if (config.rulesProblem !== undefined) {
		verdict.ok = false;
		return {
			verdict,
			stepsMissing,
			summary: `Not verified: Tool Rules are incomplete: ${config.rulesProblem}.`,
		};
	}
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
