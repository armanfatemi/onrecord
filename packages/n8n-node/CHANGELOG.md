# Changelog

## Unreleased

- Claims can carry `input`, the arguments the agent says it used. A claim whose
  arguments differ from the call is `failed`.
- New output field `repeatedCalls` and option **Fail on Repeated Calls**, for a
  tool called twice with the same arguments.
