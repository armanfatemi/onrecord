# onrecord

Checks an AI agent's claims against the record of its tool calls.

- [`packages/n8n-node`](packages/n8n-node/README.md): **Verify Agent**, an n8n
  community node placed after an AI Agent node. Start here if you use n8n.
- [`packages/core`](packages/core): `@onrecord/core`, the library the node is
  built on. Claims, receipts and rules in; a verdict out. No network, no LLM, no
  n8n dependency, no runtime dependencies.
- [`packages/cli`](packages/cli/README.md): `onrecord check`, which checks
  recorded runs and saved agent transcripts from the command line or in CI.
- [`examples/`](examples): importable n8n workflows.
- [`fixtures/`](fixtures): agent outputs captured from n8n, and hand-written cases.
- [`docs/assumptions.md`](docs/assumptions.md): what was checked about n8n, and how.
- [`docs/adapters.md`](docs/adapters.md): get receipts from OpenAI, Anthropic, Vercel
  AI SDK and LangChain messages, or OpenTelemetry traces, in one call.
- [`docs/confirm.md`](docs/confirm.md): read results back with your own probes, to
  catch a tool that says it succeeded but did nothing.
- [`docs/testing.md`](docs/testing.md): what was run, and the results.

## Core in ten lines

```ts
import { verify, summarize } from '@onrecord/core';

const verdict = verify({
  claims: [{ tool: 'stripe_refund', description: 'Refund issued' }],
  receipts: [{ id: 'step-0', tool: 'stripe_refund', output: { success: false, error: 'invalid_currency' } }],
  requiredTools: ['stripe_refund'],
});

verdict.ok;            // false
verdict.claims[0];     // { status: 'failed', evidence: 'called', reason: 'stripe_refund responded with success: false.', ... }
summarize(verdict);    // one line for logs
```

## Development

```bash
npm install --ignore-scripts   # skips a slow native build that is not needed here
npm run check                  # build, then typecheck, lint and tests in parallel
```

Running the examples in a real n8n is described in `docs/testing.md`.
