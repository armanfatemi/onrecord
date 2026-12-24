import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect } from 'vitest';

// These tests run the built binary, so build first: `npm run build` at the root.
const bin = fileURLToPath(new URL('../bin/onrecord.js', import.meta.url));

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'onrecord-cli-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

export type Result = { code: number | null; out: string; err: string };

export const run = (args: string[], stdin = ''): Promise<Result> =>
  new Promise((done, fail) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd: dir });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', fail);
    child.on('close', (code) => done({ code, out, err }));
    child.stdin.on('error', () => {}); // The binary may exit without reading stdin.
    child.stdin.end(stdin);
  });

let count = 0;
/** Writes a file and returns its name, relative to the folder the binary runs in. */
export const file = (content: unknown): string => {
  const name = `f${++count}.json`;
  writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  return name;
};

/** Exit 2, nothing on stdout, and a message that says what is wrong. */
export const expectRejected = (result: Result, message: string | RegExp) => {
  expect(result.err).toMatch(message);
  expect(result.err).toMatch(/^onrecord: /);
  expect(result.err).not.toMatch(/\n\s+at /);
  expect(result.out).toBe('');
  expect(result.code).toBe(2);
};
