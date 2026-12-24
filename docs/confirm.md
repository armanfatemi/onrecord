# Confirming that an action took effect

`verify` trusts the tool's own answer. A tool that says `success: true` and did
nothing passes. `confirm` closes that gap: it runs a function of yours, a probe,
that reads the result back from the system the tool was meant to change.

`@onrecord/core` still makes no network calls. Only your probe does.

```ts
import { confirm } from '@onrecord/core';

const verdict = await confirm(
  { claims, receipts, requiredTools: ['stripe_refund'], options: { failOnUnverified: true } },
  { stripe_refund: refundExists },
);
```

The first argument is the same as for `verify`, and so is the verdict.

## What a probe answers

A probe gets the receipt and an `AbortSignal`, and returns `{ result, reason? }`.

| `result` | Meaning | Claim | Call counts as |
| --- | --- | --- | --- |
| `confirmed` | The effect is there, as the call asked | `verified`, evidence `confirmed` | successful, even if the tool's answer was unclear |
| `absent` | Looked, and it is not there or differs | `failed` | failed, even if the tool said success |
| `unknown` | Pending, or could not tell | `unverified` | undetermined, even if the tool said success |

A probe that throws, times out or returns anything else counts as `unknown`.

**An `unknown` does not fail the verdict by default**, as with `verify`. Set
`failOnUnverified: true` if a pending or unreadable result must stop the run.

## Example: a Stripe refund

The tool is called with `amount` and `customer`, and answers with the refund's
`id`. The probe reads that refund and compares amount, customer and status.

```ts
import { parseOutput, type Probe } from '@onrecord/core';

const refundExists: Probe = async (receipt, signal) => {
  const asked = parseOutput(receipt.input) as { amount?: number; customer?: string } | undefined;
  const answer = parseOutput(receipt.output) as { id?: string } | undefined;
  if (!asked?.amount || !asked.customer || !answer?.id) {
    return { result: 'unknown', reason: 'the call does not show which refund to look for' };
  }

  const response = await fetch(
    `https://api.stripe.com/v1/refunds/${encodeURIComponent(answer.id)}?expand[]=charge`,
    { headers: { Authorization: `Bearer ${process.env.STRIPE_READ_KEY}` }, signal },
  );
  if (response.status === 404) return { result: 'absent', reason: `Stripe has no refund ${answer.id}` };
  if (!response.ok) return { result: 'unknown', reason: `Stripe answered ${response.status}` };

  const refund = (await response.json()) as {
    amount: number;
    status: string;
    charge: { customer: string | null } | null;
  };
  if (refund.amount !== asked.amount) {
    return { result: 'absent', reason: `the refund is for ${refund.amount}, not ${asked.amount}` };
  }
  if (refund.charge?.customer !== asked.customer) {
    return { result: 'absent', reason: 'the refund belongs to another customer' };
  }
  if (refund.status === 'succeeded') return { result: 'confirmed', reason: `refund ${answer.id} succeeded` };
  if (refund.status === 'failed' || refund.status === 'canceled') {
    return { result: 'absent', reason: `the refund is ${refund.status}` };
  }
  return { result: 'unknown', reason: `the refund is ${refund.status}` }; // pending, requires_action
};
```

- **Use read-only credentials.** Give the probe its own restricted key with read
  access only (`charge_read` covers refunds and the expanded charge), not the key
  the agent's tool uses. A probe must never change anything.
- **Pending is not done.** Return `unknown` for a refund that is `pending` or
  `requires_action`, not `confirmed`. A bank can also return a refund after it
  succeeded, so `confirmed` describes the moment of the check.
- **Mind eventual consistency.** Some systems show a new record only after a
  delay. If yours does, retry inside the probe within its timeout, or return
  `unknown` when a record is missing. Return `absent` only when a missing record
  means it does not exist.
- **Check that you look in the right place.** A key for another account or for
  test mode also gives a 404.
- **Compare with the call, not only the id.** An id that exists says nothing
  about the amount or the customer.
- **Keep secrets out of errors.** A reason, or the message of an error the probe
  throws, ends up in the verdict, cut to 200 characters.

## Which calls are probed

- Calls that succeeded or are undetermined, claimed or not, each at most once.
  Failed calls are not probed.
- Probes are keyed by tool name. Names match as elsewhere: case, spaces, `_` and
  `-` are ignored.
- A tool without a probe is judged as in `verify`. Its claims have evidence
  `accepted`, so check for `confirmed` if you need to know that a probe ran.

Claims are matched to calls after the probes have answered. If one of two calls
is absent and the other confirmed, a single claim gets the confirmed one. The
absent call is still listed in `failedCalls` and fails the verdict, unless a rule
marks the tool as `read`. `allowRecoveredCalls` does not change that: `absent` can
also mean that the effect differs, and a retry does not undo that.

A probe checks the call, not the claim. If the claim names arguments that differ
from the call's, it still fails. If they cannot be compared, it stays unverified.

## Options

The third argument:

- `timeoutMs`: time for each probe, 10000 by default. After it the signal is
  aborted; pass the signal to `fetch` so the request stops too.
- `concurrency`: how many probes run at once, 5 by default.

`confirm` rejects with a `RangeError` if one of these is invalid. A failing probe
never makes it reject.

## What was checked

Checked 2026-12-24. The example's statuses, fields and key permission come from
Stripe's documentation. Its code runs in the tests against scripted responses,
not against Stripe.
