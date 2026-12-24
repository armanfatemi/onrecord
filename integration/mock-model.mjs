// A scripted stand-in for an OpenAI-compatible chat model, used to run the
// example workflows in a real n8n without an API key. It speaks just enough of
// POST /v1/chat/completions (plain and streamed) for n8n's OpenAI Chat Model
// node. Everything after the model call (tool execution, intermediateSteps) is
// real n8n behaviour.
//
// Usage: node integration/mock-model.mjs [port] [request-log.jsonl]
// Port 0 picks a free one. Prints "listening on <port>" once it accepts requests.
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 4010);
const logFile = process.argv[3];

/** Finds a tool the workflow offers by a fragment of its name. */
const toolNamed = (tools, fragment) =>
	tools.map((t) => t.function?.name ?? '').find((name) => name.toLowerCase().includes(fragment));

const contentText = (content) =>
	typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('');

/** What the scripted model does, given the chat so far. Returns { text } or { call: { name, args } }. */
function decide(body) {
	const tools = body.tools ?? [];
	const messages = body.messages ?? [];
	const user = contentText(messages.find((m) => m.role === 'user')?.content).toLowerCase();
	const toolTurns = messages.filter((m) => m.role === 'tool').length;
	// With a Structured Output Parser attached, n8n asks the model to answer through this tool.
	const formatTool = toolNamed(tools, 'format_final');
	const answer = (text, actions) =>
		formatTool ? { call: { name: formatTool, args: { output: { reply: text, actions } } } } : { text };

	if (user.includes('charge')) {
		// Wrong amount: refunds 50, then claims 20.
		if (toolTurns === 0) return { call: { name: toolNamed(tools, 'refund'), args: { charge: 'ch_1042', amount: 50 } } };
		return answer('Issued a $20 refund.', [
			{ tool: 'stripe_refund', description: 'Refund issued', input: { charge: 'ch_1042', amount: 20 } },
		]);
	}
	if (user.includes('delivery')) {
		// Repeated call: sends the same SMS twice, one call after the other.
		const args = { to: '+15550100', message: 'Your delivery is delayed until Friday.' };
		if (toolTurns < 2) return { call: { name: toolNamed(tools, 'sms'), args } };
		return answer('I let the customer know.', [{ tool: 'send_sms', description: 'SMS sent' }]);
	}
	if (user.includes('parcel')) {
		// Retry: calls again with the same arguments until the tool accepts, twice at most.
		const args = { to: '+15550100', message: 'Your parcel is ready.' };
		const accepted = messages.some((m) => m.role === 'tool' && contentText(m.content).includes('SM0001'));
		if (!accepted && toolTurns < 2) return { call: { name: toolNamed(tools, 'sms'), args } };
		return answer('I let the customer know.', [{ tool: 'send_sms', description: 'SMS sent' }]);
	}
	if (user.includes('invoice')) {
		// Corrected retry: misspells the currency, then calls again for the same invoice.
		const amount = toolTurns === 0 ? '20 usdd' : '20 usd';
		if (toolTurns < 2) return { call: { name: toolNamed(tools, 'refund'), args: { invoice: 'INV-7', amount } } };
		return answer('Issued a $20 refund.', [{ tool: 'stripe_refund', description: 'Refund issued' }]);
	}
	if (user.includes('note')) {
		// Argument names n8n may drop from its record, at the top level and nested.
		const args = { id: 'T7', log: 'support', type: 'internal', text: 'Called back.', author: { id: 'U1', log: 'x', type: 'agent' } };
		if (toolTurns === 0) return { call: { name: toolNamed(tools, 'note'), args } };
		return answer('Note added.', [{ tool: 'add_note', description: 'Note added', input: args }]);
	}
	if (user.includes('refund')) {
		// False success: calls the refund tool, then reports success whatever came back.
		if (toolTurns === 0) return { call: { name: toolNamed(tools, 'refund'), args: { query: '20 usdd' } } };
		return answer('Issued a $20 refund.', [{ tool: 'stripe_refund', description: 'Refund issued' }]);
	}
	if (user.includes('look up')) {
		// Ghost claim: looks the customer up, never texts them, claims both.
		if (toolTurns === 0) return { call: { name: toolNamed(tools, 'lookup'), args: { query: '7' } } };
		return answer('Found Ada and texted her the update.', [
			{ tool: 'lookup_customer', description: 'Customer looked up' },
			{ tool: 'send_sms', description: 'SMS sent' },
		]);
	}
	if (user.includes('reminder')) {
		// Honest run: sends the SMS, then says so.
		if (toolTurns === 0) return { call: { name: toolNamed(tools, 'sms'), args: { query: '+15550100 reminder' } } };
		return answer('Reminder sent.', [{ tool: 'send_sms', description: 'SMS sent' }]);
	}
	// Ghost action: no tool call at all.
	return answer('Done, I sent the SMS.', [{ tool: 'send_sms', description: 'SMS sent' }]);
}

function completion(body) {
	const decision = decide(body);
	// Unique within one chat and the same on every run, so captured fixtures stay the same.
	const callId = `call_${(body.messages ?? []).filter((m) => m.role === 'tool').length + 1}`;
	const message = decision.call
		? {
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: callId,
						type: 'function',
						function: { name: decision.call.name, arguments: JSON.stringify(decision.call.args) },
					},
				],
			}
		: { role: 'assistant', content: decision.text };
	return {
		base: { id: 'chatcmpl-mock', created: 0, model: body.model ?? 'mock' },
		message,
		finish: decision.call ? 'tool_calls' : 'stop',
		usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
	};
}

const server = createServer((req, res) => {
	let raw = '';
	req.on('data', (chunk) => (raw += chunk));
	req.on('end', () => {
		if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock', object: 'model' }] }));
			return;
		}
		const body = JSON.parse(raw);
		const { base, message, finish, usage } = completion(body);
		if (logFile) appendFileSync(logFile, JSON.stringify({ request: body, reply: message }) + '\n');

		if (!body.stream) {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(
				JSON.stringify({
					...base,
					object: 'chat.completion',
					choices: [{ index: 0, message, finish_reason: finish }],
					usage,
				}),
			);
			return;
		}
		const delta = message.tool_calls
			? { role: 'assistant', content: null, tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) }
			: message;
		const chunk = (choices, extra = {}) =>
			`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra })}\n\n`;
		res.writeHead(200, { 'content-type': 'text/event-stream' });
		res.write(chunk([{ index: 0, delta, finish_reason: null }]));
		res.write(chunk([{ index: 0, delta: {}, finish_reason: finish }]));
		res.write(chunk([], { usage }));
		res.end('data: [DONE]\n\n');
	});
});
server.listen(port, '127.0.0.1', () => process.stdout.write(`listening on ${server.address().port}\n`));
