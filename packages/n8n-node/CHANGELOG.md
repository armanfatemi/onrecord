# Changelog

## 0.1.0

First release on npm. Compared with earlier builds from source:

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
- A Tool Rule with a Success Check but no Field is now an error. It was ignored.
- Two Tool Rules for the same tool are combined. The last one replaced the others.
- **Field Is Absent** no longer counts a call as successful when the result is a list
  and the Field has no index, or when it is an MCP result, whose answer is text.
- An MCP result with `isError: true` is a failed call.
- The text of an MCP tool's result is now at `content[0].text` for Tool Rules, however
  many parts it has. A single part was at `text`.
- Whole numbers too large to be exact no longer count as equal arguments.
- Runs with thousands of claims are checked much faster.
