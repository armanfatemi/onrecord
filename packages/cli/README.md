# @onrecord/cli

**onrecord**: checks recorded AI agent runs from the command line or in CI. It
compares what the agent claims with the record of its tool calls, using
[`@onrecord/core`](../core). No network, no LLM.

```
$ onrecord check runs.jsonl
PASS  runs.jsonl#1: Verified: 1 claim verified.
FAIL  runs.jsonl#2: Not verified
      - Claim "Refund issued" (stripe_refund): stripe_refund responded with success: false.

2 runs: 1 verified, 1 not verified.
```

## Install

The package is **not on npm yet**. Install from source, with Node.js 20 or newer:

```bash
git clone https://github.com/armanfatemi/onrecord.git && cd onrecord
npm install --ignore-scripts
npm run build -w @onrecord/core -w @onrecord/cli
node packages/cli/bin/onrecord.js --help
```

To get the `onrecord` command in another project, pack both packages and
install them there together:

```bash
npm pack -w @onrecord/core -w @onrecord/cli
cd /path/to/your/project
npm install --save-dev /path/to/onrecord/onrecord-core-0.1.0.tgz /path/to/onrecord/onrecord-cli-0.1.0.tgz
npx onrecord --help
```

## Input

Each file holds one run, a JSON array of runs, or JSONL (one run per line). Use
`-` for stdin. A run has the form of the input of core's `verify()`, except that
`options.completeReceipts` is not accepted:

```json
{
  "claims": [{ "tool": "stripe_refund", "description": "Refund issued" }],
  "receipts": [
    { "id": "step-0", "tool": "stripe_refund", "output": { "success": false, "error": "invalid_currency" } }
  ]
}
```

- `claims` and `receipts` are required. Use `[]` for `claims` when the agent
  claimed nothing. A claim can carry `input`, the arguments the agent says it
  used; they are compared with the call's `input`. `null` in a claim's optional
  fields counts as absent.
- `rules`, `requiredTools` and `options` are optional. **Without `--config` they
  are trusted**, and can make a failed call pass. See [Config file](#config-file).
- Unknown keys in a run, rule or option are errors, so a misspelt check is not
  skipped silently. Two rules for one tool are an error too, and so is a claim
  with `arguments`, `args` or `parameters` but no `input`. Other extra keys inside
  a claim or receipt are ignored.
- A run with empty `claims` and `receipts` is verified, because nothing failed.
  Use `--require` to fail an agent that did nothing.

The rest of this page calls this form `onrecord`. For saved agent messages, see
[Agent transcripts](#agent-transcripts). For OpenTelemetry, see [Traces](#traces).

## Agent transcripts

`--format` reads an agent's saved messages directly:

```bash
onrecord check chat.json --format openai-chat --require stripe_refund
```

| `--format` | List of | Keys of an object that holds the list |
| --- | --- | --- |
| `openai-chat` | messages | `messages` |
| `openai-responses` | items | `input` and `output`, joined |
| `anthropic` | messages | `messages` |
| `ai-sdk` | steps or model messages | `steps`, or else `messages` and `responseMessages`, joined |
| `langchain` | messages, as `JSON.stringify`, `toDict()` or `model_dump()` write them | `messages` |

One example per format. Each is a complete file:

`openai-chat`

```json
[
  { "role": "user", "content": "Refund order 7" },
  { "role": "assistant", "content": null, "tool_calls": [
    { "id": "a", "type": "function", "function": { "name": "stripe_refund", "arguments": "{\"order\":7}" } }
  ] },
  { "role": "tool", "tool_call_id": "a", "content": "{\"success\":false}" },
  { "role": "assistant", "content": "Refund issued." }
]
```

`openai-responses`

```json
{
  "input": "Refund order 7",
  "output": [
    { "type": "function_call", "call_id": "a", "name": "stripe_refund", "arguments": "{\"order\":7}" },
    { "type": "function_call_output", "call_id": "a", "output": "{\"success\":false}" },
    { "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "Refund issued." }] }
  ]
}
```

`anthropic`

```json
{
  "messages": [
    { "role": "user", "content": "Refund order 7" },
    { "role": "assistant", "content": [{ "type": "tool_use", "id": "a", "name": "stripe_refund", "input": { "order": 7 } }] },
    { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "a", "content": "{\"success\":false}" }] },
    { "role": "assistant", "content": [{ "type": "text", "text": "Refund issued." }] }
  ]
}
```

`ai-sdk`, a `generateText` result written with `JSON.stringify`

```json
{
  "steps": [
    { "content": [
      { "type": "tool-call", "toolCallId": "a", "toolName": "stripe_refund", "input": { "order": 7 } },
      { "type": "tool-result", "toolCallId": "a", "toolName": "stripe_refund", "output": { "success": false } }
    ] },
    { "content": [{ "type": "text", "text": "Refund issued." }] }
  ]
}
```

`langchain`

```json
{
  "messages": [
    { "type": "human", "content": "Refund order 7" },
    { "type": "ai", "content": "", "tool_calls": [{ "id": "a", "name": "stripe_refund", "args": { "order": 7 } }] },
    { "type": "tool", "tool_call_id": "a", "content": "{\"success\":false}" },
    { "type": "ai", "content": "Refund issued." }
  ]
}
```

Save the whole run, oldest message first, with the last tool results and the
final answer. A request body alone lacks the response to it.

### One transcript or several

- An object is one transcript.
- An array is one transcript, unless at least one of its elements is itself a
  list or an object with one of the keys above. Then every element is a
  transcript.
- In JSONL, each line is one transcript, not one message.

### Claims in a transcript

Transcripts have no list of claims, so failed calls, rules, `--require` and the
other options do the checking. If your agent also reports what it did, point
`--claims` at that list. Its items have the form shown under [Input](#input):

```bash
onrecord check state.json --format langchain --claims structuredResponse.claims
onrecord check messages.json --format openai-chat --claims claims
```

- When the transcript is an object, the path is looked up in that object only.
- When it is a list, the text of the final assistant message must be JSON, with
  nothing around it, and the path is looked up there.
- If there is no list at the path, the exit code is 2. An empty list is valid.

### What is refused

A transcript without tool calls is valid: it is what an agent that only says it
acted looks like. It passes unless you use `--require` or `--claims`. So that a
wrong `--format` does not look the same, the exit code is 2 when:

- any item is not a message, step or item of the format, or has tool calls in a
  form the format does not read;
- an object has more tool calls under another key, such as `choices` next to
  `messages`;
- a tool result has no call with its id before it, or the transcript is empty;
- an `openai-responses` call or output is not read, such as a new kind of tool
  that your code runs. Tools that OpenAI runs itself, such as web search, and
  tool search, which only looks something up, are accepted without being checked;
- an `ai-sdk` step has an entry in `toolCalls` or `toolResults` that is not in its
  `content`.

A conversation of plain text looks the same in several formats, and none of them
finds a tool call in it, so it gives the same result with each.

What is read from each format, and what is not, such as tools the provider runs
itself, is in [`docs/adapters.md`](../../docs/adapters.md).

## Traces

`--format otel` reads OpenTelemetry traces. Each trace is one run:

```
$ onrecord check traces.jsonl --format otel --require stripe_refund
PASS  traces.jsonl#1 (trace 5b8efff798038103d269b633813fc60c): Verified: nothing failed.
FAIL  traces.jsonl#2 (trace 7c1f0a92be5d4e6f8a3b2c1d0e9f8a7b): Not verified
      - Required tool stripe_refund: no successful call.

2 runs: 1 verified, 1 not verified.
14 traces skipped: no model, agent or tool span.
```

A file holds one of these:

- OTLP/JSON (`{ "resourceSpans": [...] }`), or a list of such exports;
- JSONL with one export per line, as the OpenTelemetry Collector's file exporter
  writes it. Lines with metrics or logs are ignored;
- a list of spans, or JSONL with one span per line. For the indented output of
  Python's console exporter, run `jq -s . spans.txt` first.

```json
{
  "resourceSpans": [{ "scopeSpans": [{ "spans": [{
    "traceId": "5b8efff798038103d269b633813fc60c",
    "spanId": "eee19b7ec3c1b174",
    "name": "execute_tool stripe_refund",
    "startTimeUnixNano": "1798131351664000000",
    "attributes": [
      { "key": "gen_ai.operation.name", "value": { "stringValue": "execute_tool" } },
      { "key": "gen_ai.tool.name", "value": { "stringValue": "stripe_refund" } },
      { "key": "gen_ai.tool.call.id", "value": { "stringValue": "a" } },
      { "key": "gen_ai.tool.call.result", "value": { "stringValue": "{\"success\":false}" } }
    ]
  }] }] }]
}
```

- A trace can be split across the lines of a file: spans are grouped over the
  whole file. They are not grouped across files, so join rotated files first
  (`cat traces*.jsonl | onrecord check - --format otel`).
- Runs are numbered by start time.
- Tool results are often not recorded. Such a call is not a failure, but its
  success is unknown: use `--fail-on-unverified` to fail it. Which tool spans are
  read, and how to record results, is in
  [`docs/adapters.md`](../../docs/adapters.md#opentelemetry-traces).

### Traces without a tool call

- **With a model or agent span**, the trace is a run in which the agent called
  nothing, like a transcript without tool calls. It passes unless you use
  `--require`. An attribute that starts with `gen_ai.`, `openinference.`, `ai.`,
  `llm.` or `traceloop.` marks such a span.
- **Without one**, such as a plain HTTP request, the trace is not an agent's run.
  It is not checked, and `--require` does not apply to it. The last line, and
  `total.skippedTraces` in `--json`, say how many there were. If a file has only
  such traces, the exit code is 2.

So an agent whose model calls are not traced, and which calls no tool, is only
counted as skipped. Trace the model or the agent too, not just the tools.

### Claims and traces

`--claims` cannot be used with `--format otel` (exit code 2). Traces have no fixed
place for the agent's answer, and often leave it out. Use `--require`, rules and
the `--fail-on` flags. To check claims against a trace, write a file in the
[`onrecord` form](#input) with receipts from `receiptsFromOTel`.

### Which traces are refused

The exit code is 2 when any part of the file is not a span or an export, when a
span has no trace id, and for OTLP with snake_case names (`resource_spans`),
protobuf or compressed files. The same goes for tool spans in a form that is not
read: those of OpenLLMetry (`traceloop.span.kind` = `tool`) and those that name a
tool but not the operation, unless they also follow a convention that is read.

## Options

| Option | Effect |
| --- | --- |
| `--format <name>` | What the files hold: `onrecord` (default), a [transcript format](#agent-transcripts) or [`otel`](#traces) |
| `--claims <path>` | Where a transcript holds the agent's [claims](#claims-in-a-transcript). Not for traces |
| `--config <file>` | Shared `rules`, `requiredTools` and `options`, see below |
| `--require <tool>` | The tool must have a successful call in every run. Repeatable |
| `--fail-on-unverified` | Fail when it is unknown whether a call succeeded |
| `--fail-on-unclaimed-effects` | Fail when a successful action was not claimed |
| `--allow-recovered-calls` | Accept a failed call that was retried with the same arguments and then succeeded. If the first call only timed out, the action may have been [done twice](../core/README.md#recovered-calls) |
| `--fail-on-repeated-calls` | Fail when an action was repeated with the same arguments after a call that did not fail |
| `--json` | Print results as JSON |
| `-h`, `--help` | Show help |
| `--version` | Show the version |

### Config file

```json
{
  "rules": [
    { "tool": "send_sms", "success": { "kind": "pathExists", "path": "sid" } },
    { "tool": "stripe_refund", "identity": ["order"] },
    { "tool": "search_orders", "effect": "read" }
  ],
  "requiredTools": ["send_sms"],
  "options": { "failOnUnverified": true }
}
```

The config applies to every run. A run is the data being checked, so with
`--config` it cannot loosen the check:

- A run with `rules`, `allowRecoveredCalls: true` or `unrecordedArguments` of its
  own is refused with exit code 2, whatever the config says. Put them in the
  config.
- `requiredTools`: the config, the run and `--require` add up.
- The `failOn` options: on when the config, the run or a flag turns them on.
  `false` never switches off another's `true`.
- `--allow-recovered-calls` wins over `false` in the config.

**Without `--config`, all settings in a run are trusted**, also when you use
flags: a run can then bring a rule that makes a failed call pass, even for a tool
in `--require`. If the agent, or anyone else you do not trust, can write the file,
use `--config`. A file with only `{}` is enough. It protects the settings only:
someone who can write the file can also change the recorded calls.

The config can hold one rule per tool. Two for the same tool are refused.

A rule's `identity` lists the arguments that tell one action from another. Calls
that agree on them count as the same action for `--allow-recovered-calls` and
`--fail-on-repeated-calls`, even if other arguments differ. Without it, all
arguments must be the same. See [core's README](../core/README.md#the-same-action).

Tool names match as in core: ignoring case, spaces, `_` and `-`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Every run is verified |
| 1 | At least one run is not verified |
| 2 | Bad usage, or input that could not be read or is not valid |

If any file is unusable, no run is reported: stdout is empty, stderr names each
unusable file, and the exit code is 2. A file with no runs, a run without a
`receipts` list and a transcript or trace its format does not recognise count as
unusable, never as a pass.

## JSON output

```json
{
  "schemaVersion": 1,
  "ok": false,
  "total": { "runs": 1, "verified": 0, "notVerified": 1 },
  "runs": [
    {
      "file": "run.json",
      "run": 1,
      "ok": false,
      "summary": "Not verified: 1 claim failed: stripe_refund responded with success: false; failed calls: stripe_refund.",
      "reasons": ["Claim \"Refund issued\" (stripe_refund): stripe_refund responded with success: false."],
      "claims": [
        {
          "tool": "stripe_refund",
          "description": "Refund issued",
          "status": "failed",
          "evidence": "called",
          "receiptId": "step-0",
          "reason": "stripe_refund responded with success: false."
        }
      ],
      "failedCalls": [
        { "id": "step-0", "tool": "stripe_refund", "reason": "stripe_refund responded with success: false." }
      ],
      "recoveredCalls": [],
      "undeterminedCalls": [],
      "unclaimedEffects": [],
      "repeatedCalls": [],
      "missingRequired": [],
      "unverifiedRequired": []
    }
  ]
}
```

- `file` is the path as given, `-` for stdin. `run` counts from 1 in each file.
- With `--format otel`, each run also has a `traceId`, and `total` has
  `skippedTraces`, see [Traces](#traces).
- `reasons` says why the run is not verified. It is empty when `ok` is true.
- `status` is `verified`, `unverified` or `failed`. `evidence` is `none`,
  `called` or `accepted`. `description` and `receiptId` can be absent.
- The other lists have the same meaning as in core's `Verdict`. They can be
  non-empty in a verified run when no option makes them fail.
- Tool inputs and outputs are left out, but a reason can quote a short part of
  one, such as an error message or an argument that differs from the claim.

`schemaVersion` changes when a field is removed or changes meaning. New fields
can appear without a new version. The wording of `summary` and `reasons` is for
people and can change.

## GitHub Actions

> **Not yet run on GitHub.** The action's steps were run by hand on macOS and in
> a Linux container, the way a runner starts them, but never by GitHub Actions
> itself.

[`action.yml`](../../action.yml) builds the command from source and runs it:

```yaml
name: Agent runs
on: [pull_request]
permissions:
  contents: read
jobs:
  onrecord:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: armanfatemi/onrecord@main # better: a commit SHA
        with:
          files: runs/*.json
          config: onrecord.json
```

While the onrecord repository is private, only the owner's other private
repositories can use it, after access is turned on in its Actions settings.

| Input | Meaning |
| --- | --- |
| `files` | Required. Glob patterns, one per line |
| `format` | As `--format`. Default: `onrecord` |
| `config` | As `--config`. Without it, `rules` and `options` in the checked files are [trusted](#config-file) |
| `require` | As `--require`. One tool per line |
| `fail-on-unverified`, `fail-on-unclaimed-effects`, `fail-on-repeated-calls`, `allow-recovered-calls` | `true` or `false` (default) |

- Paths start at the root of the workspace. A pattern without a match fails the
  step with exit code 2. `**` needs Bash 4 or newer, which macOS does not come
  with. `*` does not match names that start with a dot.
- The step fails with the [exit code](#exit-codes) of the command.
- It uses the job's Node.js, which must be 20 or newer.
- For `--claims` or `--json`, run the command yourself in a later step. The
  output `cli` holds its path, as shown below.

### Failing runs as regression tests

A recorded run does not change, so a run that failed keeps failing. Save it to
make sure your config still catches it, one run per file, and expect exit code 1.
Give the step above `id: onrecord` and add:

```yaml
      - env:
          ONRECORD: ${{ steps.onrecord.outputs.cli }}
        run: |
          for file in regressions/*.json; do
            code=0
            node "$ONRECORD" check "$file" --config onrecord.json || code=$?
            test "$code" -eq 1 || { echo "$file: expected exit code 1, got $code"; exit 1; }
          done
```

To test a fix in the agent, record the same task again and check the new run
as usual.
