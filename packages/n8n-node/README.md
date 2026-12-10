# n8n-nodes-claimcheck

**Verify Agent**: an n8n node that checks what an AI Agent actually did.

AI agents report actions as done when they are not. Two cases cause most of the
trouble:

- **Ghost action.** The agent says "I sent the SMS" but never called the tool.
- **False success.** The tool was called and the workflow is green, but the
  service refused. The tool returned `{ "success": false }` and the agent
  replied "Issued a $20 refund".

Verify Agent sits directly after an AI Agent node, reads the record of its tool
calls, and routes each item to **Verified** or **Not verified**. It makes no
network calls and uses no LLM. It does not judge whether the action was the
right one, only whether it happened and whether the tool reported success.

> The name `claimcheck` is a working name and may change before release.

## Install

Self-hosted n8n only. The package is **not on npm yet** and is not a verified
community node, so it cannot be installed on n8n Cloud.

Until it is published, install from source:

```bash
git clone <this repository> && cd claimcheck
npm install --ignore-scripts
npm run build
cd packages/n8n-node && npm pack
```

Then, in your n8n user folder (usually `~/.n8n`):

```bash
mkdir -p ~/.n8n/nodes && cd ~/.n8n/nodes
npm install --ignore-scripts /path/to/n8n-nodes-claimcheck-0.1.0.tgz
```

Restart n8n. Once the package is published, it installs from **Settings >
Community Nodes** by name instead. n8n's documentation says that from n8n 3.0
unverified community packages are off by default
(`N8N_UNVERIFIED_PACKAGES_ENABLED`); this has not been tried here.

Tested with n8n 2.50.9 and AI Agent node version 3.1. Older AI Agent versions
(2.x) write tool results differently and are handled on a best-effort basis.

## Five-minute setup

1. Open your **AI Agent** node. Under **Options**, add **Return Intermediate
   Steps** and turn it on.
2. Add **Verify Agent** directly after the AI Agent node.
3. Connect what should happen next to the **Verified** output, and your
   fallback (alert a person, apologise to the customer, log it) to
   **Not verified**.
4. Optional but recommended: under **Required Tools**, list the tools that must
   run for this workflow to have done its job, for example `send_sms`.

With no further settings this catches every tool call that failed or that
returned a refusal. With Required Tools it also catches an agent that skipped
the tool.

Every item gets a `claimcheck` field:

```json
{
  "ok": false,
  "summary": "Not verified: failed calls: stripe_refund.",
  "claims": [],
  "failedCalls": [{ "id": "step-0", "tool": "stripe_refund", "output": { "success": false, "error": "invalid_currency" } }],
  "undeterminedCalls": [],
  "unclaimedEffects": [],
  "missingRequired": [],
  "unverifiedRequired": []
}
```

`examples/` in the repository has importable workflows for a false success, a
ghost SMS, strict mode, and an honest run. Each needs an OpenAI credential
selected in its chat model node. The ghost examples use a system prompt that
tells the model to skip the tool, so the failure shows up on demand.

## Do not retry blindly

Loop back to the agent **only** when the verdict shows the action did not
happen: `missingRequired` is not empty, or a claim has `evidence: "none"`, or
the call is in `failedCalls`.

**Never auto-retry when the outcome is unknown** (`undeterminedCalls`,
`unverifiedRequired`, or a claim with status `unverified`). The SMS may have
gone out, the refund may have been issued. Retrying sends it twice. Route those
to a person.

## Parameters

| Parameter | Default | Purpose |
| --- | --- | --- |
| Required Tools | empty | Tools that must have a successful call. None found: Not verified. |
| Claims Field | empty | Where the item lists the actions the agent says it took (strict mode, below). |
| Tool Rules | empty | Per tool: its effect, and how to tell success. |
| Options > Fail on Unverified | off | Also send to Not verified when a tool was called but its result does not show success or failure. |
| Options > Fail on Unclaimed Effects | off | Also send to Not verified when a tool changed something the agent did not list. Needs Claims Field. |
| Options > Steps Field | `intermediateSteps` | Where the tool calls are read from. |
| Options > When Steps Are Missing | Route to Not Verified | Or throw an error. Applies when the field is absent, which usually means Return Intermediate Steps is off. An empty list is fine: the agent called no tools. |

Tool names match regardless of case, spaces, `_` and `-`: `Send SMS` matches
`send_sms`. The name to use is the tool node's name as the agent sees it. Tools
from an MCP Client Tool node are prefixed with that node's name, for example
`MCP_Client_send_sms`.

### How success is decided

A call **failed** if the tool threw an error, or if its result has
`success: false`, `ok: false`, a non-empty `error` or `errors`, or a `status`
of `error`, `failed` or `failure`. It **succeeded** if the result has
`success: true` or `ok: true`. Anything else is **unknown**, never failed.

Many services answer with neither. Add a **Tool Rule** for those:

| Success Check | Example | Meaning |
| --- | --- | --- |
| Field Exists | Field `sid` | Succeeded only if the result has a `sid`. |
| Field Equals Value | Field `status`, Value `succeeded` | Succeeded only on that exact value. Write `true`, `false` and numbers without quotes. |
| Field Is Absent | Field `error_code` | Succeeded only if that field is not there. |

Fields use dot notation (`data.status`, `items[0].id`). When a tool returns one
item, the rule sees that item directly. A tool that returns several items is
seen as a list, so use `[0].status`.

Set **Effect** to **Only Reads** for lookup tools, so a failed lookup alone
does not send the item to Not verified.

### Strict mode: check what the agent says it did

In strict mode the agent lists its actions and each one must be backed by a
tool call.

1. On the AI Agent node, turn on **Require Specific Output Format** and attach
   a **Structured Output Parser** with a schema like:

   ```json
   {
     "type": "object",
     "properties": {
       "reply": { "type": "string" },
       "actions": {
         "type": "array",
         "items": {
           "type": "object",
           "properties": {
             "tool": { "type": "string", "description": "Exact name of the tool" },
             "description": { "type": "string" }
           },
           "required": ["tool"]
         }
       }
     },
     "required": ["reply", "actions"]
   }
   ```

2. Tell the agent in its system message to list every tool it used under
   `actions`, with the exact tool names.
3. In Verify Agent, set **Claims Field** to `output.actions`.

Each claim becomes `verified` (a matching call that succeeded), `unverified`
(a matching call, result unknown) or `failed` (no matching call, or the call
failed). One tool call backs one claim: two claimed refunds need two refund
calls. If the claims cannot be read, the item goes to Not verified.

## Limits

- It trusts the tool's own answer. A tool that says `success: true` and did
  nothing is not caught.
- Without Required Tools or strict mode, an agent that calls no tool at all
  passes: there is nothing to check.
- Tool arguments are not compared with the claim. A refund of the wrong amount
  that succeeded counts as verified.

## Licence

MIT
