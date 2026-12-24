import type { Receipt } from '../types.js';
import { errorText, flatten, isObject, objects, parseArguments, record } from './shared.js';

/** Receipts from Chat Completions messages: assistant `tool_calls` and `role: "tool"` results. */
export function receiptsFromOpenAIChat(messages: readonly unknown[]): Receipt[] {
  return record(messages, (message, recorder) => {
    if (message['role'] === 'tool') {
      recorder.result({ id: message['tool_call_id'], output: flatten(message['content']) });
    } else if (message['role'] === 'assistant') {
      recorder.endTurn();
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

/** Fails for any exit code but 0. */
const exitError = (code: unknown, stderr?: unknown): string | undefined =>
  typeof code === 'number' && code !== 0
    ? `exit code ${code}${typeof stderr === 'string' && stderr.trim() !== '' ? `: ${stderr.trim()}` : ''}`
    : undefined;

/** The first failure in a shell output, which has one entry or more per call. */
function shellError(output: unknown): string | undefined {
  for (const { outcome, stderr } of objects(output)) {
    if (!isObject(outcome)) continue;
    const error = outcome['type'] === 'timeout' ? 'the command timed out' : exitError(outcome['exit_code'], stderr);
    if (error !== undefined) return error;
  }
  return undefined;
}

/**
 * Receipts from Responses API items: `function_call` and `function_call_output`,
 * the same pair for custom tools and for the built-in tools that the developer
 * runs (apply_patch, shell, local_shell, computer), and `mcp_call`, which holds
 * its own result. Other tools that the provider runs are not read.
 */
export function receiptsFromOpenAIResponses(items: readonly unknown[]): Receipt[] {
  return record(items, (item, recorder) => {
    const { type, id, call_id, name, status, output } = item;
    /** A failure counts even when the output was cut off. */
    const ran = (tool: string, result: unknown, error: string | undefined, callId = call_id): void => {
      if (error !== undefined || !isPartial(status)) recorder.result({ id: callId, tool, output: result, error });
    };
    // Items do not show where a response ends, but it cannot hold input messages.
    if (item['role'] !== undefined && item['role'] !== 'assistant') recorder.endTurn();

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
      case 'apply_patch_call':
        recorder.call({ id: call_id, tool: 'apply_patch', input: item['operation'] });
        break;
      case 'apply_patch_call_output': {
        // `completed` means that the patch was applied, so it is kept for a success rule.
        const result = { ...(status == null ? {} : { status }), ...(output == null ? {} : { output }) };
        ran('apply_patch', Object.keys(result).length > 0 ? result : undefined, status === 'failed' ? errorText(output) : undefined);
        break;
      }
      case 'shell_call': {
        const { environment } = item;
        // In a container the provider runs the commands.
        if (isObject(environment) && environment['type'] === 'container_reference') break;
        recorder.call({ id: call_id, tool: 'shell', input: item['action'] });
        break;
      }
      case 'shell_call_output':
        ran('shell', output, shellError(output));
        break;
      case 'local_shell_call':
        recorder.call({ id: call_id, tool: 'local_shell', input: item['action'] });
        break;
      case 'local_shell_call_output': {
        const result = flatten(output);
        // The types put the call id in `id`; OpenAI's Agents SDK writes `call_id`.
        ran('local_shell', result, isObject(result) ? exitError(result['exit_code'], result['stderr']) : undefined, call_id ?? id);
        break;
      }
      case 'computer_call': {
        const { action, actions = action === undefined ? undefined : [action] } = item;
        recorder.call({ id: call_id, tool: 'computer', input: actions === undefined ? undefined : { actions } });
        break;
      }
      case 'computer_call_output':
        ran('computer', output, status === 'failed' ? errorText(undefined) : undefined);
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
