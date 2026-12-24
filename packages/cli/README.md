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
`-` for stdin. A run is the input of core's `verify()`:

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
  used; they are compared with the call's `input`. `rules`, `requiredTools` and `options` are optional.
- Unknown keys in a run, rule or option are errors, so a misspelt check is not
  skipped silently. Extra keys inside a claim or receipt are ignored.
- A run with empty `claims` and `receipts` is verified, because nothing failed.
  Use `--require` to fail an agent that did nothing.

## Options

| Option | Effect |
| --- | --- |
| `--config <file>` | Shared `rules`, `requiredTools` and `options`, see below |
| `--require <tool>` | The tool must have a successful call in every run. Repeatable |
| `--fail-on-unverified` | Fail when it is unknown whether a call succeeded |
| `--fail-on-unclaimed-effects` | Fail when a successful action was not claimed |
| `--fail-on-repeated-calls` | Fail when an action was repeated with the same arguments after a call that did not fail |
| `--json` | Print results as JSON |
| `-h`, `--help` | Show help |
| `--version` | Show the version |

### Config file

```json
{
  "rules": [
    { "tool": "send_sms", "success": { "kind": "pathExists", "path": "sid" } },
    { "tool": "search_orders", "effect": "read" }
  ],
  "requiredTools": ["send_sms"],
  "options": { "failOnUnverified": true }
}
```

The config applies to every run. A run is the data being checked, so it cannot
loosen the config:

- `rules`: both apply. For the same tool, the config's rule replaces the run's.
- `requiredTools`: the config, the run and `--require` add up.
- `options`: on when the config, the run or a flag turns it on. `false` never
  switches off another's `true`. `unrecordedArguments` in the config replaces
  the run's.

Tool names match as in core: ignoring case, spaces, `_` and `-`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Every run is verified |
| 1 | At least one run is not verified |
| 2 | Bad usage, or input that could not be read or is not valid |

If any file is unusable, no run is reported: stdout is empty, stderr names each
unusable file, and the exit code is 2. A file with no runs and a run without a
`receipts` list count as unusable, never as a pass.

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

Until the package is on npm, the workflow builds it from source:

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
      - uses: actions/checkout@v4
        with:
          repository: armanfatemi/onrecord
          ref: main # better: a commit SHA
          path: .onrecord
          # While that repository is private, also set `token` to one that can read it.
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci --ignore-scripts && npm run build -w @onrecord/core -w @onrecord/cli
        working-directory: .onrecord
      - run: node .onrecord/packages/cli/bin/onrecord.js check runs/*.json --config onrecord.json
```

### Failing runs as regression tests

A recorded run does not change, so a run that failed keeps failing. Save it to
make sure your config still catches it, one run per file, and expect exit code 1:

```bash
for file in regressions/*.json; do
  code=0
  node .onrecord/packages/cli/bin/onrecord.js check "$file" --config onrecord.json || code=$?
  test "$code" -eq 1 || { echo "$file: expected exit code 1, got $code"; exit 1; }
done
```

To test a fix in the agent, record the same task again and check the new run
as usual.
