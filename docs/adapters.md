# Adapters

`@onrecord/core/adapters` turns an agent's messages into `Receipt[]`. It has no
dependencies and does not import any provider SDK.

```ts
import { verify } from '@onrecord/core';
import { receiptsFromOpenAIChat } from '@onrecord/core/adapters';

const receipts = receiptsFromOpenAIChat(messages);
const verdict = verify({ claims, receipts, requiredTools: ['stripe_refund'] });
```

## Usage per provider

Pass the whole run, oldest first, including the last tool results.

```ts
// OpenAI Chat Completions: the messages you keep, with assistant and tool messages
receiptsFromOpenAIChat(messages);

// OpenAI Responses: the items you sent and the items you got back
receiptsFromOpenAIResponses([...input, ...response.output]);

// Anthropic Messages: assistant messages and the user messages with tool results
receiptsFromAnthropic(messages);

// Vercel AI SDK: a generateText result, or its steps
receiptsFromAISDK(result);
receiptsFromAISDK(await stream.steps); // streamText holds promises
receiptsFromAISDK([...messages, ...result.responseMessages]); // model messages

// LangChain and LangGraph: message objects or their serialized form
receiptsFromLangChain(state.messages);
```

## What every adapter does

- One receipt per tool call, in call order. `Receipt.id` is the provider's call id.
- A call without a result has no `output` and no `error`, so it evaluates to
  `undetermined`.
- Arguments sent as a JSON string are parsed, or kept as the raw string.
- Text parts of a result are joined with newlines. Text holding a JSON object or
  list is parsed. Images and files next to text are left out.
- A failure reported by the provider becomes `Receipt.error`.
- A result whose call is not in the list is ignored, and so is anything
  unrecognisable. Nothing throws.

Missing and repeated ids:

- A call without an id gets `call-<index>`. A repeated id gets `#2`, `#3`.
- A result belongs to the latest turn that used its id. If several calls in that
  turn share the id (or have none), results are given out in order, but only
  when the calls are to the same tool or the result names its tool. Otherwise
  the calls stay `undetermined`, and a failure among those results is not seen.
- A second result for a call replaces the first, unless the first was an error.

## What was checked

Checked 2026-12-24 against published packages.

| Provider | Package | Read | Run |
| --- | --- | --- | --- |
| OpenAI Chat | `openai@7.82.1` | types | no |
| OpenAI Responses | `openai@7.82.1` | types | no |
| Anthropic | `@anthropic-ai/sdk@1.25.0` | types | no |
| AI SDK | `ai@7.1.20`, `@ai-sdk/provider-utils@5.0.99` | types and source | yes, with a mock model |
| LangChain JS | `@langchain/core@1.5.7` | types and source | yes, with its message classes |
| LangChain Python | `langchain-core==1.9.6` | source | no |

"Run" was done by hand, outside this repository, and is not part of
`npm run check`:

- `generateText` and `streamText` with parallel calls: success, reported
  failure, thrown error, unknown tool, unparseable arguments, waiting for
  approval, and no `execute` function. The result, steps, content and response
  messages gave the same outcomes.
- LangChain messages as classes, after `toDict()`, after `JSON.stringify`, and
  merged from chunks.
- The functions accept the SDKs' own TypeScript types, and a `streamText` result
  that was not awaited is a type error.

No provider API was called. The repository's tests use hand-written messages.

Shapes used:

- **OpenAI Chat:** `tool_calls[]` with `function: { name, arguments }` or
  `custom: { name, input }`; tool messages with `tool_call_id`. There is no error
  field, so failure shows only in the content.
- **OpenAI Responses:** `function_call`, `custom_tool_call` and their `_output`
  items, joined by `call_id`, not `id`. There is no error field. An output with
  status `in_progress` or `incomplete` is not used. `mcp_call` holds its own
  `output` and `error`, and its id is `id`.
- **Anthropic:** `tool_use` and `tool_result`. `is_error: true` and
  `status: "failed"` are errors; `status: "running"` is not a final result.
  `mcp_tool_use` and `mcp_tool_result` (beta) are read too.
- **AI SDK:** steps hold `tool-call`, `tool-result` and `tool-error` parts with
  the tool's own output. Messages have no `tool-error`: the output is wrapped as
  `{ type, value }`, with `error-text`, `error-json` and `execution-denied` for
  failures. A refused approval counts as a failed call.
- **LangChain:** `tool_calls[]` with `{ id, name, args }`, and `ToolMessage` with
  `tool_call_id` and `status`. `invalid_tool_calls` are kept, after the valid
  ones of the same message.

## Known limits

- Tools the provider runs itself, such as web search and code execution, give no
  receipts, except MCP calls. For the AI SDK they do, as ordinary parts.
- OpenAI's old `function_call` / `role: "function"` messages are not read.
- MCP server names and OpenAI namespaces are not part of `Receipt.tool`.
- AI SDK: UI messages (from `useChat`) are not read and give an empty list;
  convert them with `convertToModelMessages` first. A call approved in an earlier
  run has its result in `result.responseMessages`, not in `steps`, so pass
  messages as shown above. AI SDK 5 and 6 were not checked.
- AI SDK: an `Error` saved with `JSON.stringify` usually loses its message. The
  receipt still fails, with a general error text.
- LangChain before 1.0 has no `type` field on its classes; `_getType()` is used
  instead. This was tested with a stand-in class only.
- An empty list means no tool calls were recognised, which is also what the wrong
  input gives.
