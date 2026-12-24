# @onrecord/core

Checks an AI agent's claimed actions against the record of its tool calls.
Claims, receipts and rules go in; a verdict comes out. Deterministic, no LLM, no
network calls, no runtime dependencies.

- A **claim** is an action the agent says it took, tied to a tool name.
- A **receipt** is the record of one tool call: its input, and its output or error.

You supply both. This library does not find claims in prose.

## Install

The package is **not on npm yet**. Build and pack it from source, with Node.js 20
or newer:

```bash
git clone https://github.com/armanfatemi/onrecord.git && cd onrecord
npm install --ignore-scripts
npm run build -w @onrecord/core
npm pack -w @onrecord/core
```

Then, in your project:

```bash
npm install /path/to/onrecord/onrecord-core-0.1.0.tgz
```

The package is ES modules only and includes its types.

## Verify

```ts
import { summarize, verify } from '@onrecord/core';

const verdict = verify({
  claims: [{ tool: 'stripe_refund', description: 'Refund issued' }],
  receipts: [{ id: 'call-1', tool: 'stripe_refund', output: { success: false, error: 'invalid_currency' } }],
  requiredTools: ['send_sms'],
});

console.log(verdict.ok);
console.log(verdict.claims[0]?.status, verdict.claims[0]?.evidence);
console.log(verdict.missingRequired);
console.log(summarize(verdict));
```

```text
false
failed called
[ 'send_sms' ]
Not verified: 1 claim failed: stripe_refund responded with success: false; no successful call to required send_sms; failed calls: stripe_refund.
```

`requiredTools` must each have a successful call, whether claimed or not. It
catches an agent that skipped the tool, even when you have no claims.

## Rules

Without a rule, a call succeeds or fails only on a few common fields (see
[below](#how-a-verdict-is-decided)). Many services use none of them. A rule says
what success looks like for one tool:

```ts
import { verify } from '@onrecord/core';

const input = {
  claims: [{ tool: 'send_sms' }],
  receipts: [
    { id: 'call-1', tool: 'find_customer', output: { error: 'not found' } },
    { id: 'call-2', tool: 'send_sms', output: { sid: 'SM1' } },
  ],
};
const before = verify(input);
const after = verify({
  ...input,
  rules: [
    { tool: 'find_customer', effect: 'read' },
    { tool: 'send_sms', success: { kind: 'pathExists', path: 'sid' } },
  ],
});

console.log(before.ok, before.claims[0]?.status);
console.log(after.ok, after.claims[0]?.status);
```

```text
false unverified
true verified
```

| `success` | The call succeeded when |
| --- | --- |
| `{ kind: 'pathExists', path }` | the output has a value there other than `null` |
| `{ kind: 'pathEquals', path, value }` | the value there is exactly `value` |
| `{ kind: 'pathAbsent', path }` | there is no value there, or `null` |

Paths look like `data.status` or `items[0].id`. If the rule is not met, the call
failed. In these cases the outcome is unknown instead:

- The path names no field, like `.` or an empty text.
- A `pathAbsent` path does not fit the output, so a missing value shows nothing:
  a list without an index in the path (use `[0].error_code`), or a field of a text.
- A `pathAbsent` rule meets an MCP result, `{ content: [...] }`, whose answer is
  mostly text inside `content`. Only `isError`, and paths into a
  `structuredContent` it has, can be checked.
- The value for `pathEquals` is a [very large number](#very-large-numbers).

Rules for the same tool are merged field by field. If two set the same field, the
later one wins.

`effect: 'read'` marks a tool that changes nothing. Its calls are left out of
`failedCalls`, `recoveredCalls`, `undeterminedCalls`, `unclaimedEffects` and
`repeatedCalls`. Any other tool is treated as one that changes something.

`identity` lists the arguments that tell one action from another, for
[repeated and recovered calls](#the-same-action).

## Claimed arguments

A claim can carry `input`, the arguments the agent says it used. The call must
contain all of them:

```ts
import { verify } from '@onrecord/core';

const { claims } = verify({
  claims: [{ tool: 'stripe_refund', input: { amount: 20 } }],
  receipts: [{ id: 'call-1', tool: 'stripe_refund', input: { amount: 50, order: 7 }, output: { success: true } }],
});

console.log(claims[0]?.status);
console.log(claims[0]?.reason);
```

```text
failed
stripe_refund was called with amount: 50, but the claim says amount: 20.
```

- Arguments the claim leaves out are not checked.
- `20` and `"20"` are equal. Other text must match exactly, and lists in full.
- If the call's arguments were not recorded, the claim is `unverified`. Name
  arguments that your record is known to drop in `options.unrecordedArguments`.

### Very large numbers

Whole numbers above `Number.MAX_SAFE_INTEGER` (9007199254740991) are rounded when
JSON is read, so `1234567890123456789` and `1234567890123456788` look equal. Two such
numbers are never taken as shown to be the same, and each check picks the careful
side:

- a claim that names one is `unverified`, or `failed` if a difference still shows;
- a failed call is not recovered if one is among the arguments compared;
- a possible repeat is listed in `repeatedCalls`.

Send such ids as text to have them compared exactly.

## Repeated calls

`repeatedCalls` lists calls with the same tool and input as an earlier call that
did not fail ([which arguments count](#the-same-action) is up to you). A repeat after a failure is a retry and is not listed. This does
not fail the verdict unless you ask for it:

```ts
import { verify } from '@onrecord/core';

const sms = { tool: 'send_sms', input: { to: '+15550100', text: 'Refunded' }, output: { success: true } };
const { ok, repeatedCalls } = verify({
  claims: [],
  receipts: [{ id: 'call-1', ...sms }, { id: 'call-2', ...sms }],
  options: { failOnRepeatedCalls: true },
});

console.log(ok, repeatedCalls.map((call) => call.id));
```

```text
false [ 'call-2' ]
```

## Recovered calls

A failed call is **recovered** when a later call to the same tool with the same
recorded input succeeded. `recoveredCalls` lists these calls. They stay in
`failedCalls` and fail the verdict, unless you allow them:

```ts
import { summarize, verify } from '@onrecord/core';

const refund = (id: string, order: string, success: boolean) => ({
  id,
  tool: 'stripe_refund',
  input: { order, amount: 20 },
  output: { success },
});
const options = { allowRecoveredCalls: true };

const retried = [refund('call-1', 'A', false), refund('call-2', 'A', true)];
console.log(summarize(verify({ claims: [], receipts: retried })));
console.log(summarize(verify({ claims: [], receipts: retried, options })));

const otherOrder = [refund('call-1', 'A', false), refund('call-2', 'B', true)];
console.log(summarize(verify({ claims: [], receipts: otherOrder, options })));
```

```text
Not verified: failed calls: stripe_refund (a retry succeeded).
Verified: failed calls: stripe_refund (a retry succeeded).
Not verified: failed calls: stripe_refund.
```

**A retry can do the action twice.** A call that failed with a timeout may still
have had its effect. The option covers every tool in the run, so turn it on only
if a second call does no harm, for example because the tools use an idempotency
key, or check the result yourself.

- A retry with corrected arguments, `"20 usdd"` and then `"20 usd"`, is not
  recovered. The record cannot tell it from a different action, such as a refund
  for another order, unless you say [what identifies one](#the-same-action).
- Receipts must be in the order the calls were made.
- A call whose input was not recorded, or may lack one of the
  `unrecordedArguments`, is never recovered and recovers nothing.
- One success recovers every earlier failure of the same action. It still
  supports only one claim: a second claim gets the failed call, and fails.
- With `confirm`, the retry must be confirmed if its tool has a probe. A call
  whose own probe answered `absent` is never recovered, because its effect may be
  there but differ from what was asked.

## The same action

By default, two calls are the same action when their complete inputs are the
same. If only some arguments identify an action, list them as `identity` in the
tool's rule. `repeatedCalls` and `recoveredCalls` then compare only those:

```ts
import { verify } from '@onrecord/core';

const refund = (id: string, amount: string, note: string, success: boolean) => ({
  id,
  tool: 'stripe_refund',
  input: { order: 'A', amount, note },
  output: { success },
});
const { recoveredCalls, repeatedCalls } = verify({
  claims: [],
  receipts: [
    refund('call-1', '20 usdd', 'damaged', false),
    refund('call-2', '20 usd', 'damaged', true),
    refund('call-3', '20 usd', 'arrived broken', true),
  ],
  rules: [{ tool: 'stripe_refund', identity: ['order'] }],
});

console.log(recoveredCalls.map((call) => call.id));
console.log(repeatedCalls.map((call) => call.id));
```

```text
[ 'call-1' ]
[ 'call-3' ]
```

- **List every argument that makes it another action.** With `['order']`, a
  failed refund of 50 is recovered by a refund of 5 for the same order.
- Entries are paths, like `order.id`. Two calls must agree on all of them.
- If either call lacks a listed argument, has `null` there, or did not record it,
  the failed call is not recovered. For repeated calls, the complete inputs are
  then compared, as without `identity`.
- Other arguments may differ or be unrecorded, even those in
  `unrecordedArguments`.
- A list that is empty or has an empty path is ignored.
- Claims are matched to calls as before.

## Adapters

`@onrecord/core/adapters` turns saved messages into receipts:

```ts
import { summarize, verify } from '@onrecord/core';
import { receiptsFromOpenAIChat } from '@onrecord/core/adapters';

const receipts = receiptsFromOpenAIChat([
  { role: 'user', content: 'Refund order 7' },
  {
    role: 'assistant',
    tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'stripe_refund', arguments: '{"order":7}' } }],
  },
  { role: 'tool', tool_call_id: 'call-1', content: '{"success":false,"error":"invalid_currency"}' },
  { role: 'assistant', content: 'Your refund has been issued.' },
]);

console.log(summarize(verify({ claims: [], receipts })));
```

```text
Not verified: failed calls: stripe_refund.
```

| Source | Function |
| --- | --- |
| OpenAI Chat Completions | `receiptsFromOpenAIChat` |
| OpenAI Responses | `receiptsFromOpenAIResponses` |
| Anthropic Messages | `receiptsFromAnthropic` |
| Vercel AI SDK | `receiptsFromAISDK` |
| LangChain, LangGraph | `receiptsFromLangChain` |
| OpenTelemetry traces | `receiptsFromOTel`, `receiptsByTraceFromOTel` |

An adapter returns an empty list for input it does not recognise, so set
`requiredTools` if a run without calls should fail. What each one reads, and what
it was checked against, is in
[docs/adapters.md](https://github.com/armanfatemi/onrecord/blob/main/docs/adapters.md).

## Confirm

`verify` trusts the tool's own answer. `confirm` takes the same input plus your
own functions, one per tool, that look the effect up where it should have
happened:

```ts
import { confirm, type Probe } from '@onrecord/core';

const refundsAtTheBank = new Set(['re_1']); // Stands in for a read-only API call.

const refundExists: Probe = async (receipt) => {
  const { id } = receipt.output as { id: string };
  return refundsAtTheBank.has(id) ? { result: 'confirmed' } : { result: 'absent', reason: `no refund ${id}` };
};

const { claims } = await confirm(
  {
    claims: [{ tool: 'stripe_refund' }],
    receipts: [{ id: 'call-1', tool: 'stripe_refund', output: { success: true, id: 're_2' } }],
  },
  { stripe_refund: refundExists },
);

console.log(claims[0]?.status);
console.log(claims[0]?.reason);
```

```text
failed
stripe_refund was called, but its effect was not found: no refund re_2.
```

A probe that throws or takes too long counts as unknown, not as failed. Read
[docs/confirm.md](https://github.com/armanfatemi/onrecord/blob/main/docs/confirm.md)
before writing one: it covers pending results, delays and credentials.

## How a verdict is decided

**1. Each call gets an outcome.** The first line that applies decides:

| The call | Outcome |
| --- | --- |
| has an `error` | failure |
| has a success rule | what the rule says; unknown if the output is not an object or list, or [the rule cannot be checked](#rules) |
| has `success: false`, `ok: false`, a non-empty `error` or `errors`, or `status` `error`, `failed` or `failure` in its output | failure |
| is an MCP result (its `content` is a list) with `isError: true` | failure |
| has `success: true` or `ok: true` in its output | success |
| anything else, including no output | unknown |

Output that is a JSON string is parsed first.

**2. Each claim is matched to a call** of the same tool. Names match regardless of
case, spaces, `_` and `-`. One call supports one claim, so two claimed refunds
need two calls. A claim with a `receiptId` is checked against that call only.

| Claim `status` | Meaning |
| --- | --- |
| `verified` | a matching call succeeded |
| `unverified` | a matching call was made, but its success or its arguments are unknown |
| `failed` | no call was left for it, or the call failed or had other arguments |

`evidence` says how far the proof goes: `none`, `called`, `accepted` (the tool
said it succeeded) or `confirmed` (a probe found the effect).

**3. `ok` is false** when any of these is true:

- a claim is `failed`;
- `missingRequired` is not empty: a required tool was never called, or only failed;
- `failedCalls` is not empty: a call that is not marked `read` failed, claimed or
  not. With `allowRecoveredCalls`, those also in `recoveredCalls` do not count;
- an option is on and what it looks for is there:

| Option | Looks for |
| --- | --- |
| `failOnUnverified` | `unverified` claims, `undeterminedCalls`, `unverifiedRequired` |
| `failOnUnclaimedEffects` | `unclaimedEffects`: successful actions that no claim mentions |
| `failOnRepeatedCalls` | `repeatedCalls` |

All of these lists are in the verdict whether the option is on or not.

**Do not retry an action because its result is unknown.** It may have happened.

## Limits

- `verify` believes a tool that says it succeeded. Only `confirm` looks further,
  and only as far as your probe does.
- By default, unknown results do not fail the verdict.
- An input with no claims, no required tools and no failed calls is `ok`: there
  was nothing to check.
- It compares claims with calls, not with what the user wanted.
- It can only see recorded calls. A call missing from the receipts looks the same
  as one never made.
- Reasons are written for people and their wording can change. They can quote
  short parts of a tool's input or output.
