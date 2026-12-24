import type { Receipt } from '../types.js';
import { errorText, flatten, isObject, objects, parseArguments, record } from './shared.js';

/** Receipts from Chat Completions messages: assistant `tool_calls` and `role: "tool"` results. */
export function receiptsFromOpenAIChat(messages: readonly unknown[]): Receipt[] {
  return record(messages, (message, recorder) => {
    if (message['role'] === 'tool') {
      recorder.result({ id: message['tool_call_id'], output: flatten(message['content']) });
    } else if (message['role'] === 'assistant') {
      for (const call of objects(message['tool_calls'])) {
        const { id, function: fn, custom } = call;
        if (isObject(custom)) {
          // The input of a custom tool is free text, not JSON.
          recorder.call({ id, tool: custom['name'], input: custom['input'] });
        } else if (isObject(fn)) {
          recorder.call({ id, tool: fn['name'], input: parseArguments(fn['arguments']) });
        } else if (id !== undefined) {
          recorder.call({ id, tool: undefined });
        }
      }
    }
  });
}

/** A result that is still being written, or was cut off, says nothing about success. */
const isPartial = (status: unknown): boolean => status === 'in_progress' || status === 'incomplete' || status === 'calling';

/**
 * Receipts from Responses API items: `function_call` and `function_call_output`,
 * the same pair for custom tools, and `mcp_call`, which holds its own result.
 */
export function receiptsFromOpenAIResponses(items: readonly unknown[]): Receipt[] {
  return record(items, (item, recorder) => {
    const { type, id, call_id, name, status, output } = item;
    switch (type) {
      case 'function_call':
        recorder.call({ id: call_id, tool: name, input: parseArguments(item['arguments']) });
        break;
      case 'custom_tool_call':
        recorder.call({ id: call_id, tool: name, input: item['input'] });
        break;
      case 'function_call_output':
      case 'custom_tool_call_output':
        if (!isPartial(status)) recorder.result({ id: call_id, tool: name, output: flatten(output) });
        break;
      case 'mcp_call': {
        recorder.call({ id, tool: name, input: parseArguments(item['arguments']) });
        const { error } = item;
        const failed = status === 'failed' || (error !== undefined && error !== null);
        if (failed) {
          const detail = isObject(error) && 'content' in error ? flatten(error['content']) : error;
          recorder.result({ id, tool: name, output: flatten(output ?? undefined), error: errorText(detail) });
        } else if (!isPartial(status)) {
          recorder.result({ id, tool: name, output: flatten(output ?? undefined) });
        }
        break;
      }
    }
  });
}
