import { readFile } from 'node:fs/promises';
import type { VerifyInput } from '@onrecord/core';
import type { Format } from './formats.js';
import { parseJson } from './json.js';
import { InputError, toRun, toSettings, type Settings } from './validate.js';

/** `file` is the path as given, or "-" for stdin. `run` counts from 1 within the file. */
export type RecordedRun = { file: string; run: number; input: VerifyInput };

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

/** All runs in a file. No runs at all is an error, whatever the format. */
export const readRuns = (file: string, format: Format, claimsPath?: string): Promise<RecordedRun[]> =>
  labelled(displayName(file), async () => {
    const items = format.split(await readText(file));
    if (items.length === 0) throw new InputError('no runs found');
    return Promise.all(
      items.map(async (item, i) => ({
        file,
        run: i + 1,
        input: await labelled(`run ${i + 1}`, () => toRun(format.read(item, claimsPath))),
      })),
    );
  });

export const readConfig = (file: string): Promise<Settings> =>
  labelled(`config ${file}`, async () => toSettings(parseJson((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))));
