# Fixtures

- `n8n-<version>/`: output items of the AI Agent node, captured unmodified from
  real executions of the workflows in `examples/` by `integration/run.mjs
  --save-fixtures`. n8n, the AI Agent node (version 3.1) and the tools were
  real; the chat model was the scripted stand-in `integration/mock-model.mjs`.
- `synthetic/`: hand-written input for `@claimcheck/core`, one file per case in
  section 7 of the brief.
