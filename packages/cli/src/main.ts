import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { formats, isFormatName } from './formats.js';
import { readConfig, readRuns } from './input.js';
import { applySettings } from './merge.js';
import { allVerified, checkRun, toJson, toText } from './report.js';
import { clean } from './text.js';
import { InputError, isPath, isToolName, type Settings } from './validate.js';

const HELP = `Usage: onrecord check <file...> [options]

Checks recorded AI agent runs: did the actions the agent claims happen?
Each file is one run, a JSON array of runs, or JSONL. Use - for stdin.
With --format otel, each trace in a file is one run.
A transcript or trace has no claims of its own: use --require, --config or,
for a transcript, --claims.

Options:
  --format <name>               what the files hold (default: onrecord). Agent transcripts:
                                openai-chat, openai-responses, anthropic, ai-sdk, langchain.
                                OpenTelemetry traces as OTLP/JSON: otel
  --claims <path>               where a transcript holds the agent's claims, e.g. result.claims:
                                in the transcript object, or for a plain list of messages in
                                the JSON of the final assistant message
  --config <file>               shared rules, requiredTools and options (JSON). A run that brings
                                settings that could loosen it is refused; without a config, a
                                run's own settings are trusted
  --require <tool>              tool that must have a successful call; repeatable
  --fail-on-unverified          fail when a call's success is unknown
  --fail-on-unclaimed-effects   fail when a successful action was not claimed
  --allow-recovered-calls       accept a failed call that was retried with the same arguments
                                and then succeeded
  --fail-on-repeated-calls      fail when an action was repeated with the same arguments
  --json                        print results as JSON
  -h, --help                    show this help
  --version                     show the version

Exit codes: 0 all runs verified, 1 at least one run not verified,
2 bad usage, or input that could not be read or is not valid.
`;

const PASSED = 0;
const NOT_VERIFIED = 1;
const UNUSABLE = 2;

const usage = (message: string): InputError => new InputError(`${message} (see onrecord --help)`);

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        format: { type: 'string', multiple: true, default: [] },
        claims: { type: 'string', multiple: true, default: [] },
        config: { type: 'string', multiple: true, default: [] },
        require: { type: 'string', multiple: true, default: [] },
        'fail-on-unverified': { type: 'boolean', default: false },
        'fail-on-unclaimed-effects': { type: 'boolean', default: false },
        'allow-recovered-calls': { type: 'boolean', default: false },
        'fail-on-repeated-calls': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error));
  }
}

function version(): string {
  const file = new URL('../package.json', import.meta.url);
  return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version;
}

async function main(args: string[]): Promise<number> {
  const { values, positionals } = parse(args);
  if (values.help) {
    process.stdout.write(HELP);
    return PASSED;
  }
  if (values.version) {
    process.stdout.write(`${version()}\n`);
    return PASSED;
  }

  const [command, ...files] = positionals;
  if (command === undefined) throw usage('no command given');
  if (command !== 'check') throw usage(`unknown command "${command}"`);
  if (files.length === 0) throw usage('no files given');
  if (files.filter((file) => file === '-').length > 1) throw usage('"-" can be given once');
  for (const name of ['config', 'format', 'claims'] as const) {
    if (values[name].length > 1) throw usage(`--${name} can be given once`);
  }
  const [formatName = 'onrecord'] = values.format;
  if (!isFormatName(formatName)) throw usage(`unknown format "${formatName}" (known: ${Object.keys(formats).join(', ')})`);
  const [claimsPath] = values.claims;
  if (claimsPath !== undefined && formatName === 'onrecord') throw usage('--claims needs a transcript --format');
  if (claimsPath !== undefined && formatName === 'otel') {
    throw usage('--claims cannot be used with --format otel: a trace has no fixed place for them');
  }
  if (claimsPath !== undefined && !isPath(claimsPath)) throw usage('--claims needs a path');
  if (!values.require.every(isToolName)) throw usage('--require needs a tool name');

  const flags: Settings = {
    requiredTools: values.require,
    options: {
      failOnUnverified: values['fail-on-unverified'],
      failOnUnclaimedEffects: values['fail-on-unclaimed-effects'],
      failOnRepeatedCalls: values['fail-on-repeated-calls'],
      // Left out when not given, so that it does not replace the config's value.
      ...(values['allow-recovered-calls'] ? { allowRecoveredCalls: true } : {}),
    },
  };
  const [configFile] = values.config;
  const shared = applySettings(configFile === undefined ? {} : await readConfig(configFile), flags);

  // Read everything first, so all unusable files are named and none is skipped.
  const read = await Promise.allSettled(files.map((file) => readRuns(file, formats[formatName], configFile !== undefined, claimsPath)));
  const errors = read.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
  if (errors.length > 0) {
    errors.forEach(printError);
    return UNUSABLE;
  }
  const recorded = read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  const skipped = recorded.flatMap(({ skippedTraces }) => skippedTraces ?? []);
  const skippedTraces = skipped.length === 0 ? undefined : skipped.reduce((sum, n) => sum + n, 0);

  const reports = recorded.flatMap(({ runs }) => runs.map(({ input, ...run }) => checkRun(run, applySettings(input, shared))));
  process.stdout.write(values.json ? toJson(reports, skippedTraces) : toText(reports, skippedTraces));
  return allVerified(reports) ? PASSED : NOT_VERIFIED;
}

function printError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`onrecord: ${error instanceof InputError ? '' : 'unexpected error: '}${clean(message)}\n`);
}

// A reader that stops early, such as `head`, does not change the result.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') return;
  printError(error);
  process.exitCode = UNUSABLE;
});

// Set exitCode instead of calling exit(), which could cut off piped output.
// Unexpected errors are exit 2 as well: Node's default of 1 means "not verified".
process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
  printError(error);
  return UNUSABLE;
});
