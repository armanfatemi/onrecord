import { records } from './json.js';
import { aiSdk, anthropic, langchain, openaiChat, openaiResponses } from './transcripts.js';

export type Format = {
  /** The runs in the text of one file, not yet read. */
  split: (text: string) => unknown[];
  /**
   * One run in core's `VerifyInput` form. The caller validates it. Throws an
   * InputError for anything it does not recognise, because a run read as "no
   * tool calls" can pass. `claimsPath` is `--claims`.
   */
  read: (run: unknown, claimsPath?: string) => unknown;
};

const onrecord: Format = { split: (text) => records(text, (list) => list), read: (run) => run };

/** Add an input format here, and to the help text and the README. */
export const formats = {
  onrecord,
  'openai-chat': openaiChat,
  'openai-responses': openaiResponses,
  anthropic,
  'ai-sdk': aiSdk,
  langchain,
} satisfies Record<string, Format>;

export const isFormatName = (name: string): name is keyof typeof formats => Object.hasOwn(formats, name);
