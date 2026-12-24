import { normalizeToolName, type ToolRule, type VerifyInput, type VerifyOptions } from '@onrecord/core';

/** Bad usage or bad input: reported without a stack trace, exit code 2. */
export class InputError extends Error {}

/** Settings that a run and a config file can both hold. */
export type Settings = Pick<VerifyInput, 'rules' | 'requiredTools' | 'options'>;

// Unknown keys are errors, so a misspelt check is never skipped silently.
// A setting added to core must be added here too.
const SETTINGS = ['rules', 'requiredTools', 'options'];
/** The options that make the check stricter when they are on. */
export const SWITCHES = ['failOnUnverified', 'failOnUnclaimedEffects', 'failOnRepeatedCalls'] as const;
const OPTIONS: Array<keyof VerifyOptions> = [...SWITCHES, 'allowRecoveredCalls', 'unrecordedArguments'];
const EFFECTS = ['read', 'write', 'unknown'];
const RULE_KINDS = ['pathEquals', 'pathExists', 'pathAbsent'];

type Fields = Record<string, unknown>;

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new InputError(message);
}

const at = (where: string): string => (where === '' ? '' : `${where} `);

function object(value: unknown, where: string): asserts value is Fields {
  check(typeof value === 'object' && value !== null && !Array.isArray(value), `${at(where)}must be a JSON object`);
}

function knownKeys(value: Fields, allowed: string[], where: string): void {
  for (const key of Object.keys(value)) {
    check(allowed.includes(key), `${at(where)}has an unknown key "${key}" (known: ${allowed.join(', ')})`);
  }
}

function list(value: unknown, where: string): asserts value is unknown[] {
  check(Array.isArray(value), `${where} must be a list`);
}

export const isToolName = (value: unknown): value is string =>
  typeof value === 'string' && normalizeToolName(value) !== '';

/** Core reads a path without any key as "the whole value", which always exists. */
export const isPath = (value: unknown): value is string => typeof value === 'string' && /[^.\s]/.test(value);

const toolName = (value: unknown, where: string): void => check(isToolName(value), `${where} must be a tool name`);

const optionalText = (value: unknown, where: string): void =>
  check(value === undefined || typeof value === 'string', `${where} must be text`);

function checkRule(rule: unknown, where: string): asserts rule is ToolRule {
  object(rule, where);
  knownKeys(rule, ['tool', 'effect', 'success', 'identity'], where);
  toolName(rule['tool'], `${where}.tool`);
  const { effect, success, identity } = rule;
  check(effect === undefined || EFFECTS.includes(effect as string), `${where}.effect must be one of ${EFFECTS.join(', ')}`);
  if (identity !== undefined) {
    list(identity, `${where}.identity`);
    check(identity.length > 0 && identity.every(isPath), `${where}.identity must name at least one argument, and no empty ones`);
  }
  if (success === undefined) return;
  object(success, `${where}.success`);
  knownKeys(success, ['kind', 'path', 'value'], `${where}.success`);
  const { kind, path } = success;
  check(RULE_KINDS.includes(kind as string), `${where}.success.kind must be one of ${RULE_KINDS.join(', ')}`);
  check(isPath(path), `${where}.success.path must name a field`);
  check(kind !== 'pathEquals' || 'value' in success, `${where}.success.value is missing`);
}

function checkSettings(value: Fields): asserts value is Settings {
  const { rules, requiredTools, options } = value;
  if (rules !== undefined) {
    list(rules, 'rules');
    rules.forEach((rule, i) => checkRule(rule, `rules[${i}]`));
  }
  if (requiredTools !== undefined) {
    list(requiredTools, 'requiredTools');
    requiredTools.forEach((tool, i) => toolName(tool, `requiredTools[${i}]`));
  }
  if (options !== undefined) {
    object(options, 'options');
    knownKeys(options, OPTIONS, 'options');
    const { unrecordedArguments, ...switches } = options;
    for (const [key, option] of Object.entries(switches)) {
      check(typeof option === 'boolean', `options.${key} must be true or false`);
    }
    if (unrecordedArguments !== undefined) {
      list(unrecordedArguments, 'options.unrecordedArguments');
      check(unrecordedArguments.every((name) => typeof name === 'string'), 'options.unrecordedArguments must hold names');
    }
  }
}

export function toSettings(value: unknown): Settings {
  object(value, '');
  knownKeys(value, SETTINGS, '');
  checkSettings(value);
  return value;
}

export function toRun(value: unknown): VerifyInput {
  object(value, '');
  const { claims, receipts } = value;
  check(Array.isArray(receipts), 'no "receipts" list, so there is nothing to check the claims against (an agent transcript needs --format)');
  check(Array.isArray(claims), 'no "claims" list (use [] when the agent claimed nothing)');
  knownKeys(value, ['claims', 'receipts', ...SETTINGS], '');
  // Other keys inside claims and receipts are allowed: records often carry extra data.
  claims.forEach((claim: unknown, i) => {
    const where = `claims[${i}]`;
    object(claim, where);
    toolName(claim['tool'], `${where}.tool`);
    optionalText(claim['description'], `${where}.description`);
    optionalText(claim['receiptId'], `${where}.receiptId`);
    if (claim['input'] !== undefined) object(claim['input'], `${where}.input`);
  });
  receipts.forEach((receipt: unknown, i) => {
    const where = `receipts[${i}]`;
    object(receipt, where);
    check(typeof receipt['id'] === 'string', `${where}.id must be text`);
    toolName(receipt['tool'], `${where}.tool`);
    // Core only looks at text errors, so any other kind would be missed. null means no error.
    if (receipt['error'] !== null) optionalText(receipt['error'], `${where}.error`);
  });
  checkSettings(value);
  return value as unknown as VerifyInput;
}
