import { readFile } from 'node:fs/promises';
import type { VerifyInput } from '@onrecord/core';
import type { Format } from './formats.js';
import { parseJson } from './json.js';
import { InputError, refuseLoosening, toRun, toSettings, type Settings } from './validate.js';

/** `file` is the path as given, or "-" for stdin. `run` counts from 1 within the file. */
export type RecordedRun = { file: string; run: number; traceId?: string; input: VerifyInput };

export type RecordedFile = { runs: RecordedRun[]; skippedTraces: number | undefined };

export const displayName = (file: string): string => (file === '-' ? 'stdin' : file);

async function readText(file: string): Promise<string> {
  let text: string;
  if (file === '-') {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    text = Buffer.concat(chunks).toString('utf8');
  } else {
    text = await readFile(file, 'utf8');
  }
  return text.replace(/^\uFEFF/, '');
}

/** Runs `read` and puts `label` in front of the message of any input or file error. */
async function labelled<T>(label: string, read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const known = error instanceof InputError || (error instanceof Error && 'syscall' in error);
    throw known ? new InputError(`${label}: ${error.message}`) : error;
  }
}

/**
 * All runs in a file. No runs at all is an error, whatever the format. With a
 * config, so is a run with settings that could loosen it.
 */
export const readRuns = (file: string, format: Format, hasConfig: boolean, claimsPath?: string): Promise<RecordedFile> =>
  labelled(displayName(file), async () => {
    const { runs: items, skippedTraces } = format.split(await readText(file));
    if (items.length === 0) throw new InputError('no runs found');
    const runs = await Promise.all(
      items.map(async (item, i) => {
        const traceId = format.traceId?.(item);
        return {
          file,
          run: i + 1,
          ...(traceId === undefined ? {} : { traceId }),
          input: await labelled(`run ${i + 1}`, () => {
            const input = toRun(format.read(item, claimsPath));
            if (hasConfig) refuseLoosening(input);
            return input;
          }),
        };
      }),
    );
    return { runs, skippedTraces };
  });

export const readConfig = (file: string): Promise<Settings> =>
  labelled(`config ${file}`, async () => toSettings(parseJson((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))));
