# Assumptions check (brief, section 9)

Checked 2026-12-10. **Method and limits:** `docs.n8n.io` and the GitHub API were
not reachable from the build environment. Docs were read from a clone of
`n8n-io/n8n-docs` (commit `1646ebd`), the starter from `n8n-io/n8n-nodes-starter`
(commit `2bb8d4c`), and n8n behaviour from the compiled `dist/` of npm tarballs
(`n8n@2.50.9`, `@n8n/n8n-nodes-langchain@2.50.9` and `3.5.6`,
`n8n-workflow@2.50.8`, `@n8n/node-cli@1.5.5`, `@n8n/scan-community-package@1.6.1`).
**Nothing was executed.** Every shape below comes from reading source, not from a
real Agent run. Item 2 stays open until a real execution is captured.

## 1. Scaffold, build, naming — confirmed, with gaps

- Scaffold: `npm create @n8n/node@latest` (spawns `n8n-node new`). CLI is
  `@n8n/node-cli` with `new`, `dev`, `build`, `lint`, `release`.
- `build` is `tsc` plus copying icons. It does **not** bundle.
- `lint` is ESLint 9 flat config from `@n8n/node-cli/eslint`; Prettier is shipped.
- **No test runner is shipped.** We add Vitest ourselves.
- `new` always creates `./<name>` with its own `git init`; there is no workspace
  flag. `build`/`lint` only need the cwd to be the package root.
- `dev` needs Docker or Podman, or an external n8n started with
  `N8N_DEV_RELOAD=true`.
- Name must be `n8n-nodes-<x>` **or** `@scope/n8n-nodes-<x>`. Keywords must
  include `n8n-community-node-package`. `package.json` needs an `n8n` block
  (`n8nNodesApiVersion`, `nodes: ["dist/..."]`), `peerDependencies`
  `n8n-workflow: "*"`, and no `dependencies`.
- Not confirmed: whether `n8n-node dev` resolves hoisted workspace dependencies.

## 2. Shape of `intermediateSteps` — read from source, NOT yet captured

Option: `options.returnIntermediateSteps` on the AI Agent node.

Agent typeVersion 3 and 3.1 (default since n8n 1.117.0; 3.1 since 2.1.0):

```
{ output, intermediateSteps: [ {
    action: { tool, toolInput, log, messageLog, toolCallId, type,
              errored?: true, hitlDenied?: true },
    observation: string
} ] }
```

- `observation` is **always a string**: on success a JSON-stringified **array**
  of the tool node's output item JSONs (`'[{"success":false}]'`), on a thrown
  error `'{"error":...,"errorType":...}'` with `action.errored: true`, and
  `'""'` when there is no data.
- `toolInput` is not a faithful copy: argument keys `id`, `log`, `type` are
  stripped, and MCP calls gain a `tool` key.
- `action.tool` is the name the model called: the node name with runs of
  characters outside `[a-zA-Z0-9_-]` replaced by `_`.

Agent typeVersion 2.x differs: LangChain steps without `type`/`errored`;
`observation` is the tool's raw return and can be missing in streaming mode.
Version 1 is removed in n8n 3.0.

**Effect on design:** none on core. The adapter must unwrap the array (core's
heuristics look at objects), map `errored` to `Receipt.error`, and treat `'""'`
as undetermined.

## 3. Two named outputs — confirmed

`outputs: [NodeConnectionTypes.Main, NodeConnectionTypes.Main]`,
`outputNames: [...]`, and `execute()` returns one item array per output
(If node V2 in `n8n-nodes-base@2.50.9`). Lint requires the enum, not string
literals, and `pairedItem` on output items.

## 4. n8n Cloud — WRONG in a way that affects the plan

- Cloud only allows **verified** community nodes. In n8n 3.0 unverified
  packages are also off by default on self-hosted
  (`N8N_UNVERIFIED_PACKAGES_ENABLED`).
- Verification guidelines include: "n8n isn't accepting Logic or Flow control
  nodes at the moment", "Each package should integrate one third-party
  service", MIT licence, no runtime dependencies, no env/filesystem access,
  published from GitHub Actions with provenance, passes
  `@n8n/scan-community-package`.
- Verify Agent is a routing node for no third-party service, so as the
  guidelines read it is unlikely to be verifiable. Not confirmed with n8n.
- Bundling `core` into the node is allowed by the automated rules as far as
  they can be read (needs our own bundling step; bundled output must not use
  `process`, `globalThis`, timers, or non-allowlisted imports). Human-review
  acceptance not confirmed.

## 5. Sub-workflow and MCP tools — same shape on Agent v3 (from source)

- Call n8n Workflow Tool: `action.tool` is the sanitized node name on tool
  version 2.2, the user-entered name on ≤ 2.1. `observation` is a JSON array
  string of the sub-workflow's last-node items.
- MCP Client Tool: `action.tool` is `<sanitized node name>_<mcp tool name>`
  (max 64 chars, prefix truncated). `observation` is
  `'[{"response": <content array>, "structuredContent"?: ...}]'`; MCP errors
  throw on tool version ≥ 1.3.
- **Effect on design:** MCP results carry no `success`/`ok` at the top level, so
  they will evaluate as undetermined unless the user adds a success rule.
  Required-tool names for MCP need the prefixed form; document it.

## 6. (M3) Chat Model input on a community node — possible, verification unknown

`getInputConnectionData(NodeConnectionTypes.AiLanguageModel, 0)` is public API
and used by a published community node. Whether a verified node may do this is
not stated anywhere found.

## Versions

- `n8n` on npm: latest 2.50.9, requires Node.js >= 24. The 3.x line is not
  published as a runnable npm package (container image only).
