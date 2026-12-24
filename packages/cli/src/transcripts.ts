import { getPath, type Receipt } from '@onrecord/core';
import {
  receiptsFromAISDK,
  receiptsFromAnthropic,
  receiptsFromLangChain,
  receiptsFromOpenAIChat,
  receiptsFromOpenAIResponses,
} from '@onrecord/core/adapters';
import type { Format } from './formats.js';
import { isObject, parseJson, records, type Fields } from './json.js';
import { InputError } from './validate.js';

/**
 * Core's adapters skip what they do not know, so the wrong format gives no
 * receipts, just like an agent that called nothing. A provider here says which
 * items its adapter reads in full; any other item makes the file unusable.
 */
type Provider = {
  receipts: (items: unknown[]) => Receipt[];
  /** Keys that hold the items in an object. The first group with a list is used, joined in order. */
  keys: string[][];
  /** Why the adapter would not read this item in full, or undefined when it would. */
  problem: (item: Fields) => string | undefined;
  /** Whether the item holds the result of a tool call. */
  hasResult: (item: Fields) => boolean;
  /** The content of an assistant message, undefined for other items. */
  answer: (item: Fields) => unknown;
};

const objects = (v: unknown): Fields[] => (Array.isArray(v) ? v.filter(isObject) : []);
const isEmpty = (v: unknown): boolean => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
const isContent = (v: unknown): boolean => typeof v === 'string' || Array.isArray(v);
const hasPart = (content: unknown, types: string[]): boolean =>
  objects(content).some((part) => types.includes(part['type'] as string));

/** Message fields and content parts that hold tool calls or results in some format. */
const CALL_FIELDS = ['tool_calls', 'function_call', 'toolCalls', 'toolInvocations', 'parts'];
const ANTHROPIC_PARTS = ['tool_use', 'tool_result', 'mcp_tool_use', 'mcp_tool_result'];
const AI_SDK_PARTS = ['tool-call', 'tool-result', 'tool-error'];
const CALL_PARTS = [...ANTHROPIC_PARTS, ...AI_SDK_PARTS, 'tool_call', 'function_call', 'function_call_output'];

/** Tool data that this format does not read. `reads` names the fields and parts it does. */
function unread(message: Fields, reads: string[] = []): string | undefined {
  const field = CALL_FIELDS.find((key) => !reads.includes(key) && !isEmpty(message[key]));
  if (field !== undefined) return `"${field}" is not read here`;
  const part = CALL_PARTS.find((type) => !reads.includes(type) && hasPart(message['content'], [type]));
  return part === undefined ? undefined : `a "${part}" part is not read here`;
}

function badCalls(calls: unknown, isCall: (call: Fields) => boolean): string | undefined {
  if (isEmpty(calls)) return undefined;
  const ok = Array.isArray(calls) && calls.every((call) => isObject(call) && isCall(call));
  return ok ? undefined : 'its "tool_calls" have another shape';
}

const isNamed = (v: unknown): boolean => isObject(v) && typeof v['name'] === 'string';

const badRole = (role: unknown): string =>
  typeof role === 'string' ? `role "${role}" is not known` : 'it has no "role"';

const NO_CONTENT = 'it has no readable "content"';

/** Loggers often drop `content: null` next to tool calls. */
const hasBody = (message: Fields): boolean =>
  isContent(message['content']) ||
  (isEmpty(message['content']) && ['tool_calls', 'refusal', 'audio'].some((key) => !isEmpty(message[key])));

const chat: Provider = {
  receipts: receiptsFromOpenAIChat,
  keys: [['messages']],
  problem(item) {
    const { role } = item;
    if (!['system', 'developer', 'user', 'assistant', 'tool'].includes(role as string)) return badRole(role);
    return (
      unread(item, role === 'assistant' ? ['tool_calls'] : []) ??
      badCalls(item['tool_calls'], (call) => isNamed(call['function']) || isNamed(call['custom'])) ??
      (hasBody(item) || (role === 'assistant' && item['content'] === null) ? undefined : NO_CONTENT)
    );
  },
  hasResult: (item) => item['role'] === 'tool',
  answer: (item) => (item['role'] === 'assistant' ? (item['content'] ?? '') : undefined),
};

/**
 * Items besides messages. An `item_reference` is not here: it stands for an
 * item, perhaps a call, that the file does not hold.
 */
const isResponsesItem = (type: string): boolean =>
  (type !== 'tool_call' && /^[a-z_]+_call(_output)?$/.test(type)) ||
  /^(reasoning|reasoning_deadline|current_time_reminder|compaction|compaction_trigger|configuration_update)$/.test(type) ||
  /^(program|program_output|tool_search_output|additional_tools|mcp_list_tools|mcp_approval_(request|response))$/.test(type);

const responses: Provider = {
  receipts: receiptsFromOpenAIResponses,
  keys: [['input', 'output']],
  problem(item) {
    const { type, role } = item;
    if (type !== undefined && type !== 'message') {
      return typeof type === 'string' && isResponsesItem(type) ? undefined : `type ${JSON.stringify(type)} is not known`;
    }
    if (!['system', 'developer', 'user', 'assistant'].includes(role as string)) return badRole(role);
    return unread(item) ?? (isContent(item['content']) ? undefined : NO_CONTENT);
  },
  hasResult: ({ type }) => type === 'function_call_output' || type === 'custom_tool_call_output',
  answer: (item) => (item['role'] === 'assistant' ? item['content'] : undefined),
};

const claude: Provider = {
  receipts: receiptsFromAnthropic,
  keys: [['messages']],
  problem(item) {
    const { role } = item;
    if (!['system', 'user', 'assistant'].includes(role as string)) return badRole(role);
    const reads = role === 'assistant' ? ['tool_use', 'mcp_tool_use', 'mcp_tool_result'] : ['tool_result'];
    return unread(item, reads) ?? (isContent(item['content']) ? undefined : NO_CONTENT);
  },
  hasResult: (item) => hasPart(item['content'], ['tool_result', 'mcp_tool_result']),
  answer: (item) => (item['role'] === 'assistant' ? item['content'] : undefined),
};

const vercel: Provider = {
  receipts: receiptsFromAISDK,
  keys: [['steps'], ['messages', 'responseMessages']],
  problem(item) {
    const { role, content } = item;
    const isStep = role === undefined && item['type'] === undefined;
    if (!isStep && !['system', 'user', 'assistant', 'tool'].includes(role as string)) return badRole(role);
    // A step can repeat its calls in `toolCalls`; they are in `content` too.
    const reads = role === 'system' || role === 'user' ? [] : isStep ? [...AI_SDK_PARTS, 'toolCalls'] : AI_SDK_PARTS;
    const problem = unread(item, reads);
    if (problem !== undefined) return problem;
    if (isStep || role === 'tool' ? !Array.isArray(content) : !isContent(content)) return NO_CONTENT;
    // Before version 5 the data was in `args` and `result`, and would be lost.
    const old = objects(content).some(
      (part) =>
        (part['type'] === 'tool-call' && 'args' in part && !('input' in part)) ||
        (part['type'] === 'tool-result' && 'result' in part && !('output' in part)),
    );
    return old ? 'its tool parts are from AI SDK 4 or older' : undefined;
  },
  hasResult: (item) => hasPart(item['content'], ['tool-result', 'tool-error']),
  answer: (item) => (item['role'] === undefined || item['role'] === 'assistant' ? item['content'] : undefined),
};

/** The kind and fields of a message, for each way LangChain writes one. The same as in core's adapter. */
function open(message: Fields): { kind: string; fields: Fields } {
  const { type, lc, id, kwargs, data, role } = message;
  const [kind, fields] =
    lc === 1 && isObject(kwargs)
      ? [Array.isArray(id) ? (id.at(-1) as unknown) : undefined, kwargs]
      : isObject(data)
        ? [type, data]
        : [type ?? role, message];
  return { kind: typeof kind === 'string' ? kind : '', fields };
}

const isAI = (kind: string): boolean => ['ai', 'assistant', 'AIMessage', 'AIMessageChunk'].includes(kind);
const isTool = (kind: string): boolean => ['tool', 'ToolMessage', 'ToolMessageChunk'].includes(kind);
const isOther = (kind: string): boolean =>
  /^(human|user|system|developer|chat|generic|remove|(Human|System|Chat|Remove)Message(Chunk)?)$/.test(kind);

const lang: Provider = {
  receipts: receiptsFromLangChain,
  keys: [['messages']],
  problem(item) {
    const { kind, fields } = open(item);
    if (!isAI(kind) && !isTool(kind) && !isOther(kind)) {
      return kind === '' ? 'it has no message type' : `message type "${kind}" is not known`;
    }
    const { tool_calls: calls, invalid_tool_calls: invalid, additional_kwargs: extra } = fields;
    const hasCalls = isAI(kind) && !(isEmpty(calls) && isEmpty(invalid));
    // The provider's own form of a call can stand next to `tool_calls`, but not replace it.
    const reads = hasCalls ? ['tool_calls', ...CALL_PARTS] : isTool(kind) ? ['tool_result'] : [];
    return (
      unread(fields, reads) ??
      (!hasCalls && isObject(extra) ? unread(extra) : undefined) ??
      badCalls(calls, (call) => typeof call['name'] === 'string') ??
      (hasBody(fields) || hasCalls || kind.toLowerCase().startsWith('remove') ? undefined : NO_CONTENT)
    );
  },
  hasResult: (item) => isTool(open(item).kind),
  answer(item) {
    const { kind, fields } = open(item);
    return isAI(kind) ? (fields['content'] ?? '') : undefined;
  },
};

/** Whether there is a tool call or result of any format anywhere in a value. */
function holdsCalls(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsCalls);
  if (!isObject(value)) return false;
  return (
    [...CALL_PARTS, 'custom_tool_call', 'custom_tool_call_output', 'mcp_call'].includes(value['type'] as string) ||
    ['tool_calls', 'function_call', 'toolCalls', 'toolInvocations', 'tool_call_id'].some((key) => !isEmpty(value[key])) ||
    Object.values(value).some(holdsCalls)
  );
}

/** The items an object holds, or undefined when it is not a transcript. */
function itemsIn(run: Fields, { keys }: Provider): unknown[] | undefined {
  // Some Responses items have an `output` list of their own.
  if ('call_id' in run) return undefined;
  const group = keys.find((names) => names.some((key) => Array.isArray(run[key])));
  if (group === undefined) return undefined;
  // For example the `choices` of a response saved next to the request's `messages`.
  const missed = Object.keys(run).find((key) => !group.includes(key) && holdsCalls(run[key]));
  if (missed !== undefined) throw new InputError(`"${missed}" holds tool calls that would not be read (see --format)`);
  return group.flatMap((key) => {
    const value = run[key];
    if (Array.isArray(value)) return value as unknown[];
    // The input of a Responses request can be plain text.
    if (value === undefined || (key === 'input' && typeof value === 'string')) return [];
    throw new InputError(`"${key}" must be a list`);
  });
}

/** The claims list at a path in the transcript object, or in the JSON of the final answer. */
function claimsAt(path: string, run: unknown, items: Fields[], { answer }: Provider): unknown[] {
  let source = run;
  let where = 'the transcript object';
  if (Array.isArray(run)) {
    where = 'the final assistant message';
    const content = items.map(answer).filter((c) => c !== undefined).at(-1);
    const texts = Array.isArray(content)
      ? content.map((part: unknown) =>
          isObject(part) && ['text', 'output_text'].includes(part['type'] as string) ? part['text'] : part,
        )
      : [content];
    try {
      source = parseJson(texts.filter((text) => typeof text === 'string').join(''));
    } catch {
      throw new InputError(`--claims ${path}: ${where} is not JSON`);
    }
  }
  const claims = getPath(source, path);
  if (!Array.isArray(claims)) throw new InputError(`--claims ${path}: no list there in ${where}`);
  return claims;
}

function transcript(name: string, provider: Provider): Format {
  const isTranscript = (v: unknown): boolean =>
    Array.isArray(v) || (isObject(v) && provider.keys.flat().some((key) => Array.isArray(v[key])) && !('call_id' in v));
  const hint = `(is this ${name}? see --format)`;

  return {
    // An array is one transcript, unless something in it is a transcript itself.
    split: (text) => ({ runs: records(text, (list) => (list.length === 0 || list.some(isTranscript) ? list : [list])) }),

    read(run, claimsPath) {
      const items = isObject(run) ? itemsIn(run, provider) : run;
      if (!Array.isArray(items)) {
        const single = isObject(run) && provider.problem(run) === undefined;
        const keys = provider.keys.flat().map((key) => `"${key}"`).join(' or ');
        throw new InputError(
          single ? 'a single message, not a whole transcript' : `no list of messages, and no ${keys} list ${hint}`,
        );
      }
      if (items.length === 0) throw new InputError('the transcript is empty');
      const known = items.map((item: unknown, i) => {
        const problem = isObject(item) ? provider.problem(item) : 'it is not an object';
        if (problem !== undefined) throw new InputError(`item ${i + 1} is not readable as ${name}: ${problem} ${hint}`);
        return item as Fields;
      });
      const receipts = provider.receipts(known);
      if (receipts.length === 0 && known.some(provider.hasResult)) {
        throw new InputError('tool results without any tool call: the file must hold the whole run');
      }
      return { claims: claimsPath === undefined ? [] : claimsAt(claimsPath, run, known, provider), receipts };
    },
  };
}

export const openaiChat = transcript('openai-chat', chat);
export const openaiResponses = transcript('openai-responses', responses);
export const anthropic = transcript('anthropic', claude);
export const aiSdk = transcript('ai-sdk', vercel);
export const langchain = transcript('langchain', lang);
