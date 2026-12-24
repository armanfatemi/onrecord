# Adapters

`@onrecord/core/adapters` turns an agent's messages, or its
[OpenTelemetry traces](#opentelemetry-traces), into `Receipt[]`. It has no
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
- A turn is one assistant message or AI SDK step, and also ends at a result. In
  OpenAI Responses items and AI SDK content parts, which do not show where a step
  ends, it ends only at a result or, for Responses, at a user, system or developer
  message.
- A second result for a call replaces the first, unless the first was an error.

## OpenTelemetry traces

```ts
import { receiptsByTraceFromOTel, receiptsFromOTel } from '@onrecord/core/adapters';

receiptsFromOTel(trace); // one run

// Several runs in one export: one list per trace, earliest first
for (const { traceId, receipts } of receiptsByTraceFromOTel(exported)) {
  const verdict = verify({ claims: [], receipts, requiredTools: ['stripe_refund'] });
}
```

Both accept OTLP/JSON (`{ resourceSpans }`), a list of such exports, or a list of
spans, as the JS SDK's `ReadableSpan` or as written by the console exporters.

Three kinds of tool span are read:

| Convention | Recognised by |
| --- | --- |
| OpenTelemetry GenAI | `gen_ai.operation.name` = `execute_tool`, or `mcp.method.name` = `tools/call` |
| OpenInference | `openinference.span.kind` = `TOOL` |
| Vercel AI SDK, older form | `ai.operationId` = `ai.toolCall` |

- **Content is often not recorded.** The GenAI conventions make a tool's
  arguments and result opt-in. A span without a result gives an `undetermined`
  call, never a success, even when the span's status is OK: that status only says
  that nothing was thrown. Turn on content recording to check results and
  claimed arguments.
- An error status, an exception event or `error.type` becomes `Receipt.error`.
- Calls are ordered by start time. The id is the call id, or else the span id.
- When a tool span holds another one for the same call, such as a framework's
  span around an MCP client's, they give one receipt. They count as the same call
  when tool name, call id and arguments agree, as far as both have them, and no
  model or agent span lies between them.
- Pass whole traces. Sampling, or a span that was never exported, looks the same
  as a call that was not made.

## What was checked

Checked 2026-12-24 against published packages.

| Provider | Package | Read | Run |
| --- | --- | --- | --- |
| OpenAI Chat | `openai@7.82.1` | types | no |
| OpenAI Responses | `openai@7.82.1` | types, and the shell, apply patch and computer use guides | no |
| Anthropic | `@anthropic-ai/sdk@1.25.0` | types, and the bash and computer use guides | no |
| AI SDK | `ai@7.1.20`, `@ai-sdk/provider-utils@5.0.99` | types and source | yes, with a mock model |
| LangChain JS | `@langchain/core@1.5.7` | types and source | yes, with its message classes |
| LangChain Python | `langchain-core==1.9.6` | source | no |
| OTel GenAI conventions | `open-telemetry/semantic-conventions-genai` at `984cd33`, and tag `v0.1.0` | specification | Python SDK 1.46.2, spans written by hand |
| OpenInference | `@arizeai/openinference-semantic-conventions@2.18.1`; repository at `2bd706c` | source | yes, `@arizeai/openinference-instrumentation-langchain@4.2.6` |
| AI SDK telemetry | `@ai-sdk/otel@1.0.211` with `ai@7.1.20` | source | yes, current and older form, with a mock model |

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
  status `in_progress` or `incomplete` is not used, unless it shows a failure as
  listed below. `mcp_call` holds its own `output` and `error`, and its id is `id`.
  See also [the built-in tools](#openai-responses-built-in-tools).
- **Anthropic:** `tool_use` and `tool_result`. `is_error: true` and
  `status: "failed"` are errors; `status: "running"` is not a final result.
  `mcp_tool_use` and `mcp_tool_result` (beta) are read too. The tools Anthropic
  defines and you run (bash, text editor, memory, computer and browser use) are
  ordinary `tool_use` blocks. `Receipt.tool` is the block's `name`, which for
  computer and browser use is the action, such as `left_click`.
- **AI SDK:** steps hold `tool-call`, `tool-result` and `tool-error` parts with
  the tool's own output. Messages have no `tool-error`: the output is wrapped as
  `{ type, value }`, with `error-text`, `error-json` and `execution-denied` for
  failures. A refused approval counts as a failed call.
- **LangChain:** `tool_calls[]` with `{ id, name, args }`, and `ToolMessage` with
  `tool_call_id` and `status`. `invalid_tool_calls` are kept, after the valid
  ones of the same message.

- **Traces:** arguments and results are in `gen_ai.tool.call.arguments` and
  `gen_ai.tool.call.result`, `input.value` and `output.value`, or
  `ai.toolCall.args` and `ai.toolCall.result`. The GenAI conventions are still in
  development. Since after `v0.1.0` they wrap a result as `{ value, parts }`;
  both forms are read.

### OpenAI Responses: built-in tools

Tools that your own code runs are read:

| Items | `Receipt.tool` | `input` | `output` | Failed when |
| --- | --- | --- | --- | --- |
| `apply_patch_call`, `apply_patch_call_output` | `apply_patch` | `operation` | `{ status, output }` | `status` is `failed` |
| `shell_call`, `shell_call_output` | `shell` | `action` | the list of `{ stdout, stderr, outcome }` | any `outcome` is `timeout`, or has an `exit_code` other than 0 |
| `local_shell_call`, `local_shell_call_output` | `local_shell` | `action` | `output`, parsed | `output` is a JSON object with an `exit_code` other than 0 |
| `computer_call`, `computer_call_output` | `computer` | `{ actions }` | the screenshot | `status` is `failed` |

- Without a failure these calls are `undetermined`. A rule can say what success is:
  `{ kind: 'pathEquals', path: 'status', value: 'completed' }` for `apply_patch`,
  `{ kind: 'pathEquals', path: '[0].outcome.exit_code', value: 0 }` for `shell`.
  A `shell_call` can hold several commands, and that rule names only the first
  entry. A failure in any other entry still fails the call.
- Some commands use an exit code other than 0 for a normal answer, such as `grep`
  when it finds nothing. These count as failed too.
- The types do not say what the JSON of a `local_shell` output holds, so a failure
  written in another way is not seen. OpenAI has retired this tool. Its output is
  joined by `call_id`, or by `id` if there is none: the types have only `id`, and
  OpenAI's Agents SDK for Python writes `call_id`.

Not read:

- What OpenAI runs: `web_search_call`, `file_search_call`, `code_interpreter_call`,
  `image_generation_call`, `clock_call`, `program`, and a `shell_call` whose
  `environment` is a `container_reference`. A `shell_call` without an
  `environment` is read. `mcp_call` is the exception: OpenAI runs it, and it is read.
- `tool_search_call`, `video_metadata_call` and `video_read_call`, whoever runs
  them. They only look something up, and their outputs have no field for failure.

## Known limits

- Traces: OTLP/JSON with snake_case names (`resource_spans`) and OTLP protobuf are
  not read and give an empty list. The OTLP specification uses lowerCamelCase.
- Traces: a result kept elsewhere (`gen_ai.tool.call.result_ref`) is not fetched.
- Traces: a tool whose own result has only the key `value` cannot be told from the
  wrapper, and is unwrapped.

- Tools the provider runs itself, such as web search and code execution, give no
  receipts, except MCP calls ([list for OpenAI](#openai-responses-built-in-tools);
  for Anthropic, every `server_tool_use` block). For the AI SDK they do, as ordinary parts.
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
