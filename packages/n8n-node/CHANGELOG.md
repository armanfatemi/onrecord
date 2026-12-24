# Changelog

## Unreleased

- Claims can carry `input`, the arguments the agent says it used. A claim whose
  arguments differ from the call is `failed`.
- New output field `repeatedCalls` and option **Fail on Repeated Calls**, for a
  tool called twice with the same arguments.
- New output field `recoveredCalls` and option **Allow Recovered Calls**, for a
  failed call that was repeated with the same arguments and then succeeded. The
  summary marks such calls with "a retry succeeded".
- Tool Rules have a new field **Identifying Arguments**: the arguments that tell one
  action from another. Recovered and repeated calls then compare only those, so a
  retry with a corrected argument can be recovered.
- Arguments named `id`, `log` and `type`, which n8n removes from `toolInput`,
  are read from `messageLog`. Claims that name them can now be verified or
  failed, and calls that differ only in them are no longer listed as repeated.
