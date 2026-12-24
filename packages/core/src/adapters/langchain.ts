import type { Receipt } from '../types.js';
import { errorText, flatten, isObject, objects, parseArguments, record, type Dict } from './shared.js';

const AI = new Set<unknown>(['ai', 'assistant', 'AIMessage', 'AIMessageChunk']);
const TOOL = new Set<unknown>(['tool', 'ToolMessage', 'ToolMessageChunk']);

/** The kind of a message and the object holding its fields, for each way LangChain writes one. */
function open(message: Dict): { kind: unknown; fields: Dict } {
  const { type, lc, id, kwargs, data, role } = message;
  // JSON.stringify(message)
  if (lc === 1 && isObject(kwargs)) return { kind: Array.isArray(id) ? id.at(-1) : undefined, fields: kwargs };
  // message.toDict(), and message_to_dict in Python
  if (isObject(data)) return { kind: type, fields: data };
  // Class instances. Before 1.0 they have a method in place of `type`.
  const getType = message['_getType'];
  if (type === undefined && typeof getType === 'function') return { kind: getType.call(message) as unknown, fields: message };
  // Class instances, model_dump() in Python, and role-style dicts
  return { kind: type ?? role, fields: message };
}

/** Receipts from LangChain messages: `AIMessage.tool_calls` and `ToolMessage`, as classes or plain dicts. */
export function receiptsFromLangChain(messages: readonly unknown[]): Receipt[] {
  return record(messages, (message, recorder) => {
    const { kind, fields } = open(message);
    if (AI.has(kind)) {
      recorder.endTurn();
      for (const call of [...objects(fields['tool_calls']), ...objects(fields['invalid_tool_calls'])]) {
        recorder.call({ id: call['id'], tool: call['name'], input: parseArguments(call['args']) });
      }
    } else if (TOOL.has(kind)) {
      const output = flatten(fields['content']);
      const error = fields['status'] === 'error' ? errorText(output) : undefined;
      recorder.result({ id: fields['tool_call_id'], tool: fields['name'], output, error });
    }
  });
}
