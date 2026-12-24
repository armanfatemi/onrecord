# onrecord

AI agents say "refund issued" when the refund failed, or when they never called
the tool. onrecord compares what an agent claims with the record of its tool
calls, and says which claims hold. It is for people who let agents take real
actions: send messages, move money, change records.

```ts
import { verify } from '@onrecord/core';

const verdict = verify({
  // What the agent says it did
  claims: [
    { tool: 'stripe_refund', description: 'Refund issued' },
    { tool: 'send_sms', description: 'Customer told by SMS' },
  ],
  // What its tool calls returned
  receipts: [{ id: 'call-1', tool: 'stripe_refund', output: { success: false, error: 'invalid_currency' } }],
});

console.log(verdict.ok);
for (const claim of verdict.claims) console.log(`${claim.status}: ${claim.reason}`);
```

```text
false
failed: stripe_refund responded with success: false.
failed: No call to send_sms was made in this run.
```

The check is a plain comparison: no LLM and no network calls.

## Where to start

Nothing here is on npm yet. Each package README says how to install from source.

| You | Go to |
| --- | --- |
| use n8n | [Verify Agent](packages/n8n-node/README.md), a node placed after an AI Agent node, and the workflows in [`examples/`](examples) |
| write TypeScript | [`@onrecord/core`](packages/core/README.md), the library, with [adapters](docs/adapters.md) for OpenAI, Anthropic, Vercel AI SDK and LangChain messages |
| want to check runs in CI | [`@onrecord/cli`](packages/cli/README.md), which checks recorded runs and saved transcripts and sets an exit code |
| have OpenTelemetry traces | [Reading traces](docs/adapters.md#opentelemetry-traces) with `@onrecord/core/adapters` |

## Limits

- **It trusts the tool's answer.** A tool that says `success: true` and did
  nothing passes, unless you [read the result back](docs/confirm.md) yourself.
- **It does not read prose.** Claims are a list you supply, for example from the
  agent's structured output. Without one it can still report failed calls and
  required tools that were never called.
- **It does not judge the action.** A refund of the wrong amount, reported
  truthfully, is a true claim.
- **Many tools answer without a clear success or failure.** Those calls are
  reported as unknown, which does not fail a run unless you ask for that. A rule
  per tool settles them.
- **It is young.** Version 0.1.0, API may change. [`docs/testing.md`](docs/testing.md)
  and [`docs/adapters.md`](docs/adapters.md#what-was-checked) say what was tried
  against real software and what was not.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems as described in
[SECURITY.md](SECURITY.md). Licence: [MIT](LICENSE).
