# Contributing

Bug reports with a small example are as useful as code. For a larger change, open
an issue first.

## Setup

Node.js 22 or newer.

```bash
npm install --ignore-scripts   # skips a slow native build that is not needed here
npm run check                  # build, then typecheck, lint and tests in parallel
```

`npm run check` is what CI runs, and it must pass. Packages read each other's
built files, so run `npm run build` before you test a single package with
`npm test -w @onrecord/core`.

If `npm install` changes `package-lock.json` although you changed no dependency,
restore it: `git checkout package-lock.json`.

| Folder | Holds |
| --- | --- |
| `packages/core` | the library: `verify`, `confirm`, adapters. No runtime dependencies |
| `packages/cli` | `onrecord check` |
| `packages/n8n-node` | the Verify Agent node. Bundles core |
| `fixtures/` | agent outputs captured from n8n, and hand-written cases |
| `integration/` | runs the workflows in `examples/` in a real n8n |

## Rules for a change

- **Never report success without evidence.** When the record does not show whether
  a call succeeded, the outcome is unknown, not success and not failure.
- Input is whatever a tool or model produced. Do not throw on it.
- Core makes no network calls and has no runtime dependencies.
- Add a test that fails without your change.
- In the root and core READMEs, every `ts` block is a complete program followed by
  a `text` block with its exact output. `packages/core/test/readme.test.ts` runs
  them.
- In docs, say what you checked and how. Say it too when you did not.

## The n8n integration run

Not part of `npm run check`. Run it when you change the node or how core decides.
It needs `n8n` on your `PATH` and the Node.js version n8n asks for:

```bash
npm run build && node integration/run.mjs
```

It installs the packed node in a temporary n8n folder and runs every example with
a scripted model, so it needs no API key. Details and the last results are in
[`docs/testing.md`](docs/testing.md).

## Adding an adapter

1. Find the format's definition: the package's types or source, or a
   specification. Note the exact version.
2. Add `packages/core/src/adapters/<name>.ts` and export it from `index.ts` there.
   Use the helpers in `shared.ts`; they join calls with results and handle missing
   and repeated ids.
3. Return one receipt per call, in call order. A call without a result has neither
   `output` nor `error`. Set `error` only when the provider reports a failure.
   Ignore what you do not recognise.
4. Add tests to `packages/core/test/adapters.test.ts`: success, reported failure,
   missing result, parallel calls, malformed input.
5. Describe it in [`docs/adapters.md`](docs/adapters.md), including the version you
   checked and whether you ran it.

## Adding a fixture

**No real customer data**, in fixtures, tests, issues or pull requests. That covers
names, phone numbers, email addresses, order and account ids, and keys. Make values
up, using `+1555010…` numbers and `example.com`. Do not take a real run and mask it:
something is easily missed, and git keeps it. Record a new run with made-up data.

- `fixtures/synthetic/`: hand-written cases. A new file there is picked up by the
  tests; its `expect` is matched as a part of the verdict.
- `fixtures/n8n-<version>/`: written by `node integration/run.mjs --save-fixtures`.
  Do not edit them by hand.

## Releasing

For the owner. Nothing has been released yet, and the workflow has never been run.

Check the packages without publishing anything:

```bash
npm run build && node scripts/pack.mjs
```

This packs all three into `dist/`, checks their files, and tries core and cli
together in an empty folder. It also copies `LICENSE` into each package, which a
plain `npm pack` does not do.

`.github/workflows/release.yml` is started by hand from the Actions tab, on `main`
only. It runs `npm run check` and the script above, then sends each version that is
not on npm yet to npm's [staging area](https://docs.npmjs.com/staged-publishing)
with [provenance](https://docs.npmjs.com/generating-provenance-statements).
**Nobody can install a staged version until you approve it** on npm with your second
factor.

### Set up once

As npm's documentation described it on 2026-12-24:

1. **Make this repository public.** npm does not support provenance from a private
   one, so the release would fail.
2. On npm, turn on two-factor authentication and create the free organisation
   `onrecord`, which owns the `@onrecord` scope. Check that the names are still free.
3. On GitHub, create an environment named `npm` (Settings > Environments). Allow
   only the `main` branch, and add yourself as a required reviewer.
4. For the first version only: create a granular npm access token with **Read and
   write (stage only)** for packages and scopes, and a short expiry. Save it as the
   secret `NPM_TOKEN` in that environment, not in the repository. The packages do
   not exist yet, so for `n8n-nodes-onrecord` the token probably needs access to all
   packages.
5. Run the workflow and approve the staged packages, `@onrecord/core` first, because
   the cli needs it. Staging a new name makes npm publish a public, empty
   `0.0.0-stage` version of it at once.
6. In each package's npm settings, add a trusted publisher: GitHub Actions, this
   repository, workflow `release.yml`, environment `npm`, staging only. Then delete
   the token and the secret. npm drops a trusted publisher that has not published
   within 2 days, so do this shortly before the next release.

Also turn on **private vulnerability reporting** (Settings > Advanced Security).
[SECURITY.md](SECURITY.md) and the issue page link to it.

### Each release

1. Set the new `version` in the package.json files that changed. If core gets a new
   minor version while below 1.0, update the cli's dependency on it too: `^0.1.0`
   does not include 0.2.0. Rebuild the node as well, since it bundles core.
2. Update `packages/n8n-node/CHANGELOG.md`, run `npm install --ignore-scripts` so the
   lock file has the new versions, and merge to `main`.
3. Run the integration run, then the workflow, and approve on npm.

After the first release, replace the "not on npm yet" notes in the READMEs.
