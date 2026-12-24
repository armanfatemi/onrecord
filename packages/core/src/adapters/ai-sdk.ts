import type { Receipt } from '../types.js';
import { errorText, flatten, isObject, record, type Dict, type ResultInfo } from './shared.js';

/**
 * What `receiptsFromAISDK` accepts: a `generateText` result, one step, or a
 * list of steps, model messages or content parts. A `streamText` result holds
 * promises, so await its `steps` first.
 */
export type AISDKInput = readonly unknown[] | { readonly steps: readonly unknown[] } | { readonly content: readonly unknown[] };

const denied = (reason: unknown): string =>
  typeof reason === 'string' && reason.trim() !== '' ? `the call was denied: ${reason}` : 'the call was denied';

/** Messages wrap a tool's output as `{ type, value }`. */
function unwrapMessageOutput(output: unknown): Pick<ResultInfo, 'output' | 'error'> {
  if (!isObject(output)) return { output };
  const { type, value } = output;
  switch (type) {
    case 'text':
    case 'json':
    case 'content':
      return { output: flatten(value) };
    case 'error-text':
    case 'error-json':
      return { output: value, error: errorText(value) };
    case 'execution-denied':
      return { error: denied(output['reason']) };
    default:
      return { output };
  }
}

/** Receipts from Vercel AI SDK results, steps, model messages or content parts. */
export function receiptsFromAISDK(input: AISDKInput): Receipt[] {
  const source: unknown = input;
  const list = isObject(source) ? (Array.isArray(source['steps']) ? source['steps'] : [source]) : source;
  /** Approval id to call id. In messages the answer to an approval names only the approval. */
  const approvals = new Map<unknown, unknown>();

  return record(list, (item, recorder) => {
    const { role, content } = item;
    if (role === 'user' || role === 'system') return;
    // An assistant message or a step. A list of parts does not show where a step ends.
    if (role === 'assistant' || (role === undefined && Array.isArray(content))) recorder.endTurn();
    const parts = Array.isArray(content) ? content.filter(isObject) : [item];

    for (const part of parts) {
      const { type, toolCallId: id, toolName: tool } = part;
      switch (type) {
        case 'tool-call':
          recorder.call({ id, tool, input: part['input'] });
          // The SDK found no such tool, or its input did not fit, and did not run it.
          if (part['invalid'] === true) recorder.result({ id, tool, error: errorText(part['error']) });
          break;
        case 'tool-result':
          if (part['preliminary'] === true) break;
          recorder.result({ id, tool, ...(role === undefined ? { output: part['output'] } : unwrapMessageOutput(part['output'])) });
          break;
        case 'tool-error':
          recorder.result({ id, tool, error: errorText(part['error']) });
          break;
        case 'tool-approval-request':
          approvals.set(part['approvalId'], id ?? toolCallOf(part)['toolCallId']);
          break;
        case 'tool-approval-response':
          if (part['approved'] === false) {
            const callId = toolCallOf(part)['toolCallId'] ?? approvals.get(part['approvalId']);
            recorder.result({ id: callId, error: denied(part['reason']) });
          }
          break;
      }
    }
  });
}

const toolCallOf = (part: Dict): Dict => (isObject(part['toolCall']) ? part['toolCall'] : {});
