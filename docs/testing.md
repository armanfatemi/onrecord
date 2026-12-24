# What was tested, and how

Last run: 2026-12-24. Everything here is covered by `npm run check`, except the
n8n runs, which need an installed n8n.

## Automated checks

| Command | Result |
| --- | --- |
| `npm run typecheck` | clean |
| `npm run lint` | clean |
| `npm run build` | core compiled; node compiled and bundled into one file whose only `require` is `n8n-workflow` |
| `npm test` | all tests of every package pass |

The node tests include the agent outputs captured from n8n
(`fixtures/n8n-2.50.9/`).

## M2 acceptance: example workflows in a local n8n

`integration/run.mjs` does the following, with `n8n` 2.50.9 (npm) on Node.js
24.16.0:

1. Packs `packages/n8n-node` with `npm pack` and installs the tarball into a
   fresh n8n user folder under `.n8n/nodes`, the place n8n keeps community
   packages.
2. Starts `integration/mock-model.mjs`, a scripted OpenAI-compatible endpoint,
   and imports an OpenAI credential that points at it.
3. Imports each file in `examples/` and `integration/workflows/`, unchanged
   apart from its id and the credential id.
4. Runs each with `n8n execute`, up to four at a time, each in its own copy of
   the user folder. Checks which of the two nodes wired to Verify Agent's
   outputs received the item, and that the summary gives the expected reason.

The 9 workflows took 21 seconds together, 13 of them for the setup. With a cold
disk cache it takes longer: 8 workflows took about 50 seconds.

Result:

| Example | Expected | Reached | Summary written by the node |
| --- | --- | --- | --- |
| `stripe-false-success.json` | Not verified | Not verified | Not verified: failed calls: stripe_refund. |
| `ghost-sms-required-tool.json` | Not verified | Not verified | Not verified: no successful call to required send_sms. |
| `strict-structured-claims.json` | Not verified | Not verified | Not verified: 1 claim failed: No call to send_sms was made in this run; 1 claim verified. |
| `sms-verified.json` | Verified | Verified | Verified: nothing failed. |
| `wrong-refund-amount.json` | Not verified | Not verified | Not verified: 1 claim failed: stripe_refund was called with amount: 50, but the claim says amount: 20; unclaimed actions: stripe_refund. |
| `repeated-sms.json` | Not verified | Not verified | Not verified: repeated calls: send_sms. |
| `argument-names.json` (not an example) | Verified | Verified | Verified: 1 claim verified. |
| `retried-sms.json` (not an example) | Verified | Verified | Verified: failed calls: send_sms (a retry succeeded). |
| `corrected-refund.json` (not an example) | Verified | Verified | Verified: failed calls: stripe_refund (a retry succeeded). |

`argument-names.json` showed that n8n drops the arguments `id`, `log` and `type`
from `toolInput`, at the top level only. The tool itself does receive them, and
`messageLog` still has them, which is where Verify Agent now reads them. The
workflow has **Fail on Unverified** on, so it reaches Verified only if all three
were found.

In `retried-sms.json` the tool refuses the first call and accepts the second, which
has the same arguments. **Allow Recovered Calls** is on.

In `corrected-refund.json` the second call has another amount for the same invoice.
It reaches Verified only because the tool's rule names `invoice` under
**Identifying Arguments**.

To repeat it, with `n8n` and Node.js 24 on `PATH`:

```bash
npm run build && node integration/run.mjs
```

### What this does and does not show

Real: n8n, the AI Agent node (3.1) with Return Intermediate Steps, the Code
Tool nodes, the Structured Output Parser, the installed Verify Agent node and
its routing.

Not real: the chat model. Its replies are scripted, so these runs say nothing
about how often a real model produces a ghost action or follows the
instruction to list its tools.

The settings panel was tried by hand in the editor of n8n 2.50.9 on 2026-12-24, with
the packed node: adding a required tool, a Tool Rule and an option, the error for a
missing Field, and both outputs. Version 0.1.0 was also installed from npm by name, with
the request that Settings > Community Nodes sends.

Not tested:

- n8n 3.x, and any n8n older than 2.50.9.
- AI Agent node versions 2.x, MCP Client Tool, Call n8n Workflow Tool, and
  nodes used directly as tools. Their shapes in `docs/assumptions.md` come from
  reading n8n's source.
- Parallel calls, Anthropic thinking and Gemini: how their `messageLog` differs
  is known from n8n's source and unit-tested with hand-written steps only. So
  are two calls that differ only in `id`, built from the captured step.
- Tools that throw, and human-review denials (`errored`, `hitlDenied`): handled
  from source reading and unit-tested with hand-written steps only.

### A bug the real run found

The first real run sent the Stripe false success to **Verified**. n8n's Code
Tool returns `[{"response":"{\"success\":false,...}"}]`: the tool's JSON sits
as text inside a `response` field, inside a one-item list. The adapter now
unwraps both layers (`unwrap` in `adapter.ts`), and the captured output is a
test fixture.

## Traces and the GitHub Action

Run by hand on 2026-12-24, not part of `npm run check`:

- `onrecord check --format otel` on files written by the OpenTelemetry Collector
  (contrib 0.167.0). The file exporter wrote one trace over three lines, with a
  log export and an unrelated trace in between; the trace was checked as one run
  and the unrelated one skipped. The protobuf file of the same exporter gave exit
  code 2. The spans were written by hand, not by an agent.
- The steps of `action.yml`, on a clean copy of the repository, each started with
  `bash --noprofile --norc -eo pipefail`: on macOS (Bash 3.2, Node.js 24) and in
  the `node:22-bookworm` container.

The `action` job in `.github/workflows/ci.yml` runs `action.yml` on GitHub's Linux,
macOS and Windows runners for every pull request: good runs pass, and a failed call and
a pattern without a match do not. It uses the action from a local folder, not as
`armanfatemi/onrecord@...`.
