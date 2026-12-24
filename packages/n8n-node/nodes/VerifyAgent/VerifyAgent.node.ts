import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { checkItem, rulesFromRows, rulesProblem } from './adapter';
import type { RuleRow } from './adapter';

// Not offered as an AI tool: it checks an agent's output, an agent has no use for calling it.
// eslint-disable-next-line @n8n/community-nodes/node-usable-as-tool
export class VerifyAgent implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Verify Agent',
		name: 'verifyAgent',
		icon: { light: 'file:verifyAgent.svg', dark: 'file:verifyAgent.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["claimsField"] ? "Tool calls and claims" : "Tool calls"}}',
		description:
			'Check that the actions an AI Agent reports were really carried out by its tools, and that the tools reported success',
		defaults: {
			name: 'Verify Agent',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main, NodeConnectionTypes.Main],
		outputNames: ['Verified', 'Not verified'],
		properties: [
			{
				displayName:
					"Place this node directly after an AI Agent node, and turn on <b>Return Intermediate Steps</b> in that node's options. Each item gets a <code>onrecord</code> field with the verdict.",
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Verify', value: 'verify', action: 'Verify agent actions' }],
				default: 'verify',
			},
			{
				displayName: 'Required Tools',
				name: 'requiredTools',
				type: 'string',
				typeOptions: {
					multipleValues: true,
					multipleValueButtonText: 'Add Tool',
				},
				default: [],
				placeholder: 'e.g. send_sms',
				description:
					'Tools the agent must have called successfully. An item with no successful call to one of these goes to Not verified. Names ignore case, spaces, underscores and hyphens.',
			},
			{
				displayName: 'Claims Field',
				name: 'claimsField',
				type: 'string',
				default: '',
				placeholder: 'e.g. output.actions',
				description:
					'Where in the item the agent lists the actions it says it took, as a list of objects with a "tool" name and an optional "description" and "input" (the arguments it used). Leave empty to check only failed calls and required tools.',
			},
			{
				displayName: 'Tool Rules',
				name: 'toolRules',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				placeholder: 'Add Tool Rule',
				default: {},
				description:
					'Per-tool settings. Without a rule, a call counts as failed when its result has success or ok set to false, a non-empty error, or a status of error or failed.',
				options: [
					{
						displayName: 'Rule',
						name: 'rule',
						// Tool comes first on purpose: it is what the rule is about.
						// eslint-disable-next-line n8n-nodes-base/node-param-fixed-collection-type-unsorted-items
						values: [
							{
								displayName: 'Tool',
								name: 'tool',
								type: 'string',
								default: '',
								placeholder: 'e.g. stripe_refund',
								description: 'Name of the tool this rule applies to',
							},
							{
								displayName: 'Effect',
								name: 'effect',
								type: 'options',
								options: [
									{
										name: 'Changes Something (Write)',
										value: 'write',
										description: 'A failed call sends the item to Not verified',
									},
									{
										name: 'Only Reads',
										value: 'read',
										description: 'A failed call alone does not send the item to Not verified',
									},
									{
										name: 'Unknown',
										value: 'unknown',
										description: 'Treated like a tool that changes something',
									},
								],
								default: 'unknown',
								description: 'Whether the tool changes anything outside the workflow',
							},
							{
								displayName: 'Success Check',
								name: 'successCheck',
								type: 'options',
								options: [
									{
										name: 'Automatic',
										value: 'auto',
										description: 'Look for common success and error fields in the result',
									},
									{
										name: 'Field Equals Value',
										value: 'pathEquals',
										description: 'The call succeeded only if the field has this exact value',
									},
									{
										name: 'Field Exists',
										value: 'pathExists',
										description: 'The call succeeded only if the result has this field',
									},
									{
										name: 'Field Is Absent',
										value: 'pathAbsent',
										description: 'The call succeeded only if the result does not have this field',
									},
								],
								default: 'auto',
								description: 'How to tell from the tool result that the call succeeded',
							},
							{
								displayName: 'Field',
								name: 'path',
								type: 'string',
								default: '',
								placeholder: 'e.g. data.status',
								description:
									'Field of the tool result to check, in dot notation. Required unless Success Check is Automatic.',
							},
							{
								displayName: 'Value',
								name: 'value',
								type: 'string',
								default: '',
								placeholder: 'e.g. succeeded',
								description:
									'Value the field must have. Only used with Field Equals Value. Write true, false and numbers without quotes.',
							},
							{
								displayName: 'Identifying Arguments',
								name: 'identity',
								type: 'string',
								default: '',
								placeholder: 'e.g. order_id, amount',
								description:
									'Comma-separated names of the arguments that tell one action from another. Calls that agree on all of them count as the same action for recovered and repeated calls. Leave empty to compare all arguments.',
							},
						],
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Allow Recovered Calls',
						name: 'allowRecoveredCalls',
						type: 'boolean',
						default: false,
						description:
							'Whether to accept a failed call when a later call to the same tool with the same arguments succeeded. A tool rule can limit which arguments count. If the first call only timed out, the action may have been done twice.',
					},
					{
						displayName: 'Fail on Repeated Calls',
						name: 'failOnRepeatedCalls',
						type: 'boolean',
						default: false,
						description:
							'Whether to send an item to Not verified when a tool that changes something was called again with the same arguments after a call that did not fail. A tool rule can limit which arguments count.',
					},
					{
						displayName: 'Fail on Unclaimed Effects',
						name: 'failOnUnclaimedEffects',
						type: 'boolean',
						default: false,
						description:
							'Whether to send an item to Not verified when a tool changed something that the agent did not list. Only meaningful when Claims Field is set.',
					},
					{
						displayName: 'Fail on Unverified',
						name: 'failOnUnverified',
						type: 'boolean',
						default: false,
						description:
							'Whether to send an item to Not verified when a tool was called but its result does not show whether it succeeded',
					},
					{
						displayName: 'Steps Field',
						name: 'stepsField',
						type: 'string',
						default: 'intermediateSteps',
						description: "Field of the item that holds the agent's tool calls",
					},
					{
						displayName: 'When Steps Are Missing',
						name: 'whenStepsMissing',
						type: 'options',
						options: [
							{
								name: 'Route to Not Verified',
								value: 'notVerified',
							},
							{
								name: 'Throw an Error',
								value: 'error',
							},
						],
						default: 'notVerified',
						description:
							'What to do when the item has no steps field at all, which usually means Return Intermediate Steps is turned off',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const verified: INodeExecutionData[] = [];
		const notVerified: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			const item = items[itemIndex];
			const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
			const rows = this.getNodeParameter('toolRules.rule', itemIndex, []) as RuleRow[];
			const requiredTools = this.getNodeParameter('requiredTools', itemIndex, []) as string[];
			const stepsField = String(options.stepsField ?? '').trim() || 'intermediateSteps';
			const problem = rulesProblem(rows);

			if (problem !== undefined && !this.continueOnFail()) {
				throw new NodeOperationError(this.getNode(), `Tool Rules are incomplete: ${problem}`, {
					itemIndex,
					description: 'Fill in Field, for example data.status, or set Success Check to Automatic.',
				});
			}

			const result = checkItem(item.json, {
				stepsField,
				claimsField: String(this.getNodeParameter('claimsField', itemIndex, '')).trim(),
				requiredTools: requiredTools
					.map((tool) => String(tool).trim())
					.filter((tool) => tool !== ''),
				rules: rulesFromRows(rows),
				rulesProblem: problem,
				failOnUnverified: options.failOnUnverified === true,
				failOnUnclaimedEffects: options.failOnUnclaimedEffects === true,
				failOnRepeatedCalls: options.failOnRepeatedCalls === true,
				allowRecoveredCalls: options.allowRecoveredCalls === true,
			});

			if (result.stepsMissing && options.whenStepsMissing === 'error' && !this.continueOnFail()) {
				throw new NodeOperationError(
					this.getNode(),
					`No tool-call steps found in "${stepsField}"`,
					{
						itemIndex,
						description:
							"Turn on Return Intermediate Steps in the AI Agent node's options, or change Steps Field.",
					},
				);
			}

			const output: INodeExecutionData = {
				json: {
					...item.json,
					onrecord: { ...result.verdict, summary: result.summary } as unknown as IDataObject,
				},
				pairedItem: { item: itemIndex },
			};
			if (item.binary) output.binary = item.binary;
			(result.verdict.ok ? verified : notVerified).push(output);
		}

		return [verified, notVerified];
	}
}
