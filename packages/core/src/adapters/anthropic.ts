import type { Receipt } from '../types.js';
import { errorText, flatten, objects, parseArguments, record } from './shared.js';

/**
 * Receipts from Messages API messages: `tool_use` blocks from the assistant and
 * `tool_result` blocks from the user. MCP connector blocks are read too; both
 * of those are in the assistant message.
 */
export function receiptsFromAnthropic(messages: readonly unknown[]): Receipt[] {
  return record(messages, (message, recorder) => {
    const fromAssistant = message['role'] === 'assistant';
    const resultType = fromAssistant ? 'mcp_tool_result' : 'tool_result';
    for (const block of objects(message['content'])) {
      const { type, status } = block;
      if (fromAssistant && (type === 'tool_use' || type === 'mcp_tool_use')) {
        recorder.call({ id: block['id'], tool: block['name'], input: parseArguments(block['input']) });
      } else if (type === resultType && status !== 'running') {
        // `running` keeps the call open; its final result comes in a later message.
        const output = flatten(block['content']);
        const failed = block['is_error'] === true || status === 'failed';
        recorder.result({ id: block['tool_use_id'], output, error: failed ? errorText(output) : undefined });
      }
    }
  });
}
