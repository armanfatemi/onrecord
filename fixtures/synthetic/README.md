# Synthetic fixtures

Hand-written cases for section 7 of the brief, expressed as `@claimcheck/core`
input (`claims`, `receipts`, `rules`, `requiredTools`, `options`) plus the
expected parts of the verdict. They are **not** captured from n8n. Captured
executions belong in `fixtures/` next to this folder, unmodified.

`expect` is matched as a subset of the verdict; receipts are listed by id.
`alsoExpect` re-runs the same input with different options.
