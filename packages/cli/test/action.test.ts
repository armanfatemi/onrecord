import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Runs the script of the GitHub Action's check step with the variables action.yml sets.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const action = readFileSync(join(root, 'action.yml'), 'utf8');
const script = join(root, 'scripts/action-check.sh');

const run = (success: boolean) => ({ claims: [], receipts: [{ id: 'a', tool: 'refund', output: { success } }] });
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'onrecord-action-'));
  mkdirSync(join(dir, 'runs/deep'), { recursive: true });
  const write = (name: string, content: unknown) => writeFileSync(join(dir, name), JSON.stringify(content));
  write('runs/good.json', run(true));
  write('runs/good two.json', run(true));
  write('runs/bad.txt', run(false));
  write('runs/deep/bad.json', run(false));
  write('--json', run(true));
  write('config.json', { requiredTools: ['send_sms'] });
  write('evil.json', { claims: [{ tool: 'a', description: '##[error]x' }], receipts: [] });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const defaults = {
  ONRECORD_FILES: 'runs/*.json',
  ONRECORD_FORMAT: 'onrecord',
  ONRECORD_CONFIG: '',
  ONRECORD_REQUIRE: '',
  ONRECORD_FAIL_ON_UNVERIFIED: 'false',
  ONRECORD_FAIL_ON_UNCLAIMED_EFFECTS: 'false',
  ONRECORD_FAIL_ON_REPEATED_CALLS: 'false',
  ONRECORD_ALLOW_RECOVERED_CALLS: 'false',
};
const check = (env: Partial<typeof defaults> = {}) =>
  new Promise<{ code: number | null; out: string }>((done, fail) => {
    const child = spawn('bash', [script], { cwd: dir, env: { PATH: process.env['PATH'], ...defaults, ...env } });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    child.on('error', fail);
    child.on('close', (code) => done({ code, out }));
  });

describe('the check step of the GitHub Action', () => {
  it('checks the files that match, also with spaces in their names', async () => {
    const { code, out } = await check();
    expect(out).toContain('PASS  runs/good two.json: ');
    expect(out).toContain('2 runs: 2 verified');
    expect(code).toBe(0);
  });

  it('fails with the exit code of the command', async () => {
    const { code, out } = await check({ ONRECORD_FILES: 'runs/*.json\n\n  runs/bad.txt \r\n' });
    expect(out).toContain('3 runs: 2 verified, 1 not verified.');
    expect(out).toContain('::error title=onrecord::');
    expect(code).toBe(1);
    expect((await check({ ONRECORD_FORMAT: 'otel' })).code).toBe(2);
  });

  it('passes config, required tools and each flag on', async () => {
    expect((await check({ ONRECORD_CONFIG: 'config.json' })).out).toContain('Required tool send_sms');
    const { out } = await check({ ONRECORD_REQUIRE: 'Send Mail\n log ticket \n' });
    expect(out).toContain('Required tool Send Mail:');
    expect(out).toContain('Required tool log ticket:');
    expect((await check({ ONRECORD_FAIL_ON_UNCLAIMED_EFFECTS: 'true' })).out).toContain('no claim mentions it');
    for (const flag of ['ONRECORD_FAIL_ON_UNVERIFIED', 'ONRECORD_FAIL_ON_REPEATED_CALLS']) {
      expect((await check({ [flag]: 'true' })).code).toBe(0);
    }
  });

  it('accepts a successful retry only with allow-recovered-calls', async () => {
    const call = { tool: 'send_sms', input: { to: 'a' } };
    const receipts = [
      { id: 'a', ...call, output: { success: false } },
      { id: 'b', ...call, output: { success: true } },
    ];
    writeFileSync(join(dir, 'retried.json'), JSON.stringify({ claims: [], receipts }));
    expect((await check({ ONRECORD_FILES: 'retried.json' })).code).toBe(1);
    expect((await check({ ONRECORD_FILES: 'retried.json', ONRECORD_ALLOW_RECOVERED_CALLS: 'true' })).code).toBe(0);
  });

  it('trusts the rules in a run only without a config', async () => {
    const rules = [{ tool: 'refund', effect: 'read' }];
    writeFileSync(join(dir, 'loose.json'), JSON.stringify({ ...run(false), rules }));
    expect((await check({ ONRECORD_FILES: 'loose.json' })).code).toBe(0);
    expect((await check({ ONRECORD_FILES: 'loose.json', ONRECORD_FAIL_ON_UNVERIFIED: 'true' })).code).toBe(0);
    const { code, out } = await check({ ONRECORD_FILES: 'loose.json', ONRECORD_CONFIG: 'config.json' });
    expect(out).toContain('"rules" in a run could loosen the config');
    expect(code).toBe(2);
  });

  it.each([
    ['a pattern without a match', { ONRECORD_FILES: 'runs/*.json\nnone/*.json' }, 'no file matches none/*.json'],
    ['no pattern', { ONRECORD_FILES: ' \n' }, 'files is empty'],
    ['a missing file', { ONRECORD_FILES: 'none.json' }, 'none.json: '],
    ['a flag that is not true or false', { ONRECORD_FAIL_ON_UNVERIFIED: 'yes' }, 'fail-on-unverified must be true or false'],
  ])('exits 2 for %s', async (_, env, message) => {
    const { code, out } = await check(env);
    expect(out).toContain(message);
    expect(out).not.toContain('PASS');
    expect(code).toBe(2);
  });

  it('does not run input as shell code or read it as an option', async () => {
    for (const value of ['$(touch pwned)', '`touch pwned`', '; touch pwned', '" touch pwned "', '--json']) {
      const result = await check({ ONRECORD_REQUIRE: value });
      expect(result.out).toContain('Required tool');
      expect((await check({ ONRECORD_FILES: `${value}*.nope` })).code).toBe(2);
      expect((await check({ ONRECORD_CONFIG: value === '--json' ? '--help' : value })).code).toBe(2);
      expect((await check({ ONRECORD_FORMAT: value })).code).toBe(2);
    }
    expect((await check({ ONRECORD_FILES: 'pwned*' })).out).toContain('no file matches');
    expect((await check({ ONRECORD_FILES: '--js*' })).out).toContain('PASS  --json: ');
  });

  it('keeps the runner from reading commands in the output', async () => {
    const { out } = await check({ ONRECORD_FILES: 'evil.json' });
    const [, token] = /^::stop-commands::([\w-]{30,})$/m.exec(out) ?? [];
    expect(out.indexOf('::stop-commands::')).toBeLessThan(out.indexOf('##[error]x'));
    expect(out.indexOf('##[error]x')).toBeLessThan(out.indexOf(`\n::${token}::\n`));
  });
});

describe('action.yml', () => {
  it('sets the variables the script reads', () => {
    const set = [...action.matchAll(/^ +(ONRECORD_\w+): \$\{\{ inputs\.([\w-]+) \}\}$/gm)];
    expect(set.map(([, name]) => name).sort()).toEqual(Object.keys(defaults).sort());
    for (const [, name, input] of set) {
      expect(name).toBe(`ONRECORD_${(input as string).toUpperCase().replaceAll('-', '_')}`);
      expect(action).toContain(`\n  ${input}:\n`);
    }
  });

  it('has no expression in shell code', () => {
    const lines = action.split('\n').filter((line) => /^\s*(- )?run:/.test(line));
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatch(/run: bash "\$GITHUB_ACTION_PATH\/scripts\/action-\w+\.sh"$/);
  });
});
