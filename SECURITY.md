# Security

Please report a vulnerability privately, not in a public issue:
[report it through GitHub](https://github.com/armanfatemi/onrecord/security/advisories/new)
(**Security** tab > **Report a vulnerability**).

Say what an attacker can do, how to reproduce it, and which version or commit you
used. Use made-up data, not real customer data or keys.

Fixes go into the latest version only.

## What counts

- Input (claims, tool output, transcripts, traces, probe answers) that makes
  onrecord run code, hang, crash, or reach files or the network.
- Tool output or a transcript that hides a failed or missing call, so that a run
  is verified against the documented rules.

Not vulnerabilities: the limits each README lists, such as trusting a tool that
wrongly says it succeeded. A wrong verdict without a way to abuse it is an
ordinary [issue](https://github.com/armanfatemi/onrecord/issues/new/choose).

Verdicts can quote short parts of a tool's input or output. Treat them, and any
transcript you check, with the same care as the data in them.
