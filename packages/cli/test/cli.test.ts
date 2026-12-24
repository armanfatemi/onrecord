import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expectRejected, file, run } from './helpers.js';

const fixtures = fileURLToPath(new URL('../../../fixtures/synthetic/', import.meta.url));

const receipt = (tool: string, output: unknown, id = 'step-0') => ({ id, tool, output });
const good = { claims: [{ tool: 'send_sms' }], receipts: [receipt('send_sms', { success: true })] };
const bad = {
  claims: [{ tool: 'stripe_refund', description: 'Refund issued' }],
  receipts: [receipt('stripe_refund', { success: false, error: 'invalid_currency' })],
};
const vague = { claims: [{ tool: 'send_sms' }], receipts: [receipt('send_sms', 'done')] };
const unclaimed = { claims: [], receipts: [receipt('send_sms', { success: true })] };

describe('results and exit codes', () => {
  it('exits 0 when every run is verified', async () => {
    const name = file(good);
    expect(await run(['check', name])).toEqual({
      code: 0,
      out: `PASS  ${name}: Verified: 1 claim verified.\n\n1 run: 1 verified, 0 not verified.\n`,
      err: '',
    });
  });

  it('exits 1 and gives each reason once when a run is not verified', async () => {
    const name = file(bad);
    expect(await run(['check', name])).toEqual({
      code: 1,
      out:
        `FAIL  ${name}: Not verified\n` +
        '      - Claim "Refund issued" (stripe_refund): stripe_refund responded with success: false.\n' +
        '\n1 run: 0 verified, 1 not verified.\n',
      err: '',
    });
  });

  it('checks several files, and one failure is enough for exit 1', async () => {
    const [a, b] = [file(bad), file(good)];
    const { code, out } = await run(['check', a, b]);
    expect(code).toBe(1);
    expect(out).toContain(`FAIL  ${a}`);
    expect(out).toContain(`PASS  ${b}`);
    expect(out).toContain('2 runs: 1 verified, 1 not verified.');
  });

  it.each([
    ['a JSON array', JSON.stringify([good, bad])],
    ['JSONL', `${JSON.stringify(good)}\n\n${JSON.stringify(bad)}\r\n`],
    ['a byte order mark', `\uFEFF${JSON.stringify([good, bad], null, 2)}`],
  ])('reads %s', async (_, text) => {
    const name = file(text);
    const { code, out } = await run(['check', name]);
    expect(code).toBe(1);
    expect(out).toContain(`PASS  ${name}#1`);
    expect(out).toContain(`FAIL  ${name}#2`);
  });

  it('reads stdin for "-"', async () => {
    expect((await run(['check', '-'], JSON.stringify(good))).out).toContain('PASS  stdin: ');
    expect((await run(['check', '-'], JSON.stringify(bad))).code).toBe(1);
  });

  it('agrees with every synthetic fixture', async () => {
    const cases = readdirSync(fixtures)
      .filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(readFileSync(join(fixtures, name), 'utf8')));
    expect(cases.length).toBeGreaterThan(0);
    const { out } = await run(['check', '--json', '-'], JSON.stringify(cases.map((c) => c.input)));
    expect(JSON.parse(out).runs.map((r: { ok: boolean }) => r.ok)).toEqual(cases.map((c) => c.expect.ok));
  });

  it('writes all output to a slow pipe before exiting', async () => {
    const { code, out } = await run(['check', '-'], JSON.stringify(new Array(5000).fill(bad)));
    expect(code).toBe(1);
    expect(out).toMatch(/5000 runs: 0 verified, 5000 not verified\.\n$/);
  });
});

describe('reasons', () => {
  it('lists failed calls that no claim covers', async () => {
    const { out } = await run(['check', file({ ...bad, claims: [] })]);
    expect(out).toContain('- Call step-0: stripe_refund responded with success: false.');
  });

  it('lists every failure when calls share an id', async () => {
    const sms = (success: boolean, to: string) => ({ ...receipt('send_sms', { success }, 'same'), input: { to } });
    // The first failure was made good, the second was not.
    const mixed = file({ claims: [], receipts: [sms(false, 'a'), sms(true, 'a'), sms(false, 'b')] });
    const recovered = await run(['check', mixed, '--allow-recovered-calls']);
    expect(recovered.code).toBe(1);
    expect(recovered.out).toContain('- Call same: send_sms responded with success: false.\n');
    const all = await run(['check', mixed]);
    expect(all.out.match(/- Call same: send_sms responded with success: false\./g)).toHaveLength(2);
    expect(all.out.match(/A later retry succeeded/g)).toHaveLength(1);

    // One claim explains one call.
    const twice = file({ claims: [{ tool: 'send_sms' }], receipts: [sms(false, 'a'), sms(false, 'b')] });
    const { out } = await run(['check', twice]);
    expect(out.match(/- Claim /g)).toHaveLength(1);
    expect(out.match(/- Call same/g)).toHaveLength(1);

    // The claim is about the call that was made good, so the other one is still named.
    const claims = [{ tool: 'send_sms', receiptId: 'same' }];
    for (const receipts of [[sms(false, 'a'), sms(true, 'a'), sms(false, 'b')], [sms(false, 'b'), sms(false, 'a'), sms(true, 'a')]]) {
      const result = await run(['check', file({ claims, receipts }), '--allow-recovered-calls']);
      expect(result.out.match(/- Claim /g)).toHaveLength(1);
      expect(result.out.match(/- Call same/g)).toHaveLength(1);
    }
  });

  it('uses success rules when explaining a failed call', async () => {
    const rules = [{ tool: 'Send SMS', success: { kind: 'pathExists', path: 'sid' } }];
    const { code, out } = await run(['check', file({ ...unclaimed, rules })]);
    expect(code).toBe(1);
    expect(out).toContain('- Call step-0: send_sms did not return sid.');
  });
});

describe('flags', () => {
  it('--require fails a run without a successful call, and repeats', async () => {
    const name = file(good);
    expect((await run(['check', name, '--require', 'Send SMS'])).code).toBe(0);
    const { code, out } = await run(['check', name, '--require', 'a_tool', '--require', 'b_tool']);
    expect(code).toBe(1);
    expect(out).toContain('- Required tool a_tool: no successful call.');
    expect(out).toContain('- Required tool b_tool: no successful call.');
  });

  it('--fail-on-unverified', async () => {
    const name = file(vague);
    expect((await run(['check', name])).code).toBe(0);
    const { code, out } = await run(['check', name, '--fail-on-unverified', '--require', 'send_sms']);
    expect(code).toBe(1);
    expect(out).toContain('- Claim (send_sms): send_sms was called, but its response does not show');
    expect(out).toContain('- Required tool send_sms: called, but success is unknown.');
    expect(out).not.toContain('- Call step-0');
  });

  it('--fail-on-unclaimed-effects', async () => {
    const name = file(unclaimed);
    expect((await run(['check', name])).code).toBe(0);
    const { code, out } = await run(['check', name, '--fail-on-unclaimed-effects']);
    expect(code).toBe(1);
    expect(out).toContain('- Call step-0: send_sms succeeded, but no claim mentions it.');
  });

  it('compares claimed arguments with the recorded call', async () => {
    const call = { ...receipt('refund', { success: true }), input: { amount: 50 } };
    const { code, out } = await run(['check', file({ claims: [{ tool: 'refund', input: { amount: 20 } }], receipts: [call] })]);
    expect(code).toBe(1);
    expect(out).toContain('refund was called with amount: 50, but the claim says amount: 20.');
    expect((await run(['check', file({ claims: [{ tool: 'refund', input: { amount: 50 } }], receipts: [call] })])).code).toBe(0);
    expectRejected(await run(['check', file({ claims: [{ tool: 'refund', input: 20 }], receipts: [call] })]), 'claims[0].input');
  });

  it('treats null in the optional fields of a claim as absent', async () => {
    const claims = [{ tool: 'send_sms', description: null, input: null, receiptId: null, arguments: null }];
    const { code, out, err } = await run(['check', '--json', file({ ...good, claims })]);
    expect(err).toBe('');
    expect(code).toBe(0);
    expect(JSON.parse(out).runs[0].claims[0]).toEqual({
      tool: 'send_sms',
      status: 'verified',
      evidence: 'accepted',
      receiptId: 'step-0',
      reason: 'send_sms responded with success: true.',
    });
  });

  it.each(['arguments', 'args', 'parameters'])('refuses a claim with "%s" and no input', async (key) => {
    const receipts = [{ ...receipt('refund', { success: true }), input: { amount: 50 } }];
    const claim = { tool: 'refund', [key]: { amount: 20 } };
    const message = `claims[0] has "${key}", which is not checked: put the claimed arguments in "input"`;
    expectRejected(await run(['check', file({ claims: [claim], receipts })]), message);
    expectRejected(await run(['check', file({ claims: [{ ...claim, input: null }], receipts })]), message);
    expect((await run(['check', file({ claims: [{ ...claim, input: { amount: 50 } }], receipts })])).code).toBe(0);
  });

  it('--allow-recovered-calls accepts a retry that succeeded, and nothing else', async () => {
    const failed = { ...receipt('send_sms', { success: false }), input: { to: 'a' } };
    const retry = { ...receipt('send_sms', { success: true }, 'step-1'), input: { to: 'a' } };
    const name = file({ claims: [], receipts: [failed, retry] });
    const off = await run(['check', name]);
    expect(off.code).toBe(1);
    expect(off.out).toContain('Call step-0: send_sms responded with success: false. A later retry succeeded.');
    expect((await run(['check', name, '--allow-recovered-calls'])).code).toBe(0);

    const other = { ...receipt('refund', { success: false }, 'step-2'), input: { order: 1 } };
    const mixed = await run(['check', file({ claims: [], receipts: [failed, retry, other] }), '--allow-recovered-calls']);
    expect(mixed.code).toBe(1);
    expect(mixed.out).toContain('Call step-2');
    expect(mixed.out).not.toContain('Call step-0');
  });

  it('allowRecoveredCalls works in a run without a config and in a config, and the flag wins', async () => {
    const failed = { ...receipt('send_sms', { success: false }), input: { to: 'a' } };
    const retry = { ...receipt('send_sms', { success: true }, 'step-1'), input: { to: 'a' } };
    const name = file({ claims: [], receipts: [failed, retry], options: { allowRecoveredCalls: true } });
    const off = file({ options: { allowRecoveredCalls: false } });
    const on = file({ options: { allowRecoveredCalls: true } });
    const plain = file({ claims: [], receipts: [failed, retry] });
    expect((await run(['check', name])).code).toBe(0);
    expect((await run(['check', plain, '--config', on])).code).toBe(0);
    expect((await run(['check', plain, '--config', off, '--allow-recovered-calls'])).code).toBe(0);
  });

  it('--fail-on-repeated-calls', async () => {
    const call = { ...receipt('send_sms', { success: true }), input: { to: 'a' } };
    const name = file({ claims: [], receipts: [call, { ...call, id: 'step-1' }] });
    expect((await run(['check', name])).code).toBe(0);
    const { code, out } = await run(['check', name, '--fail-on-repeated-calls']);
    expect(code).toBe(1);
    expect(out).toContain('Call step-1: send_sms was called again for the same action.');
  });

  it('compares only the arguments in a rule\'s identity', async () => {
    const call = (step: number, success: boolean, note: string) => ({
      ...receipt('refund', { success }, `step-${step}`),
      input: { order: 7, note },
    });
    const name = file({ claims: [], receipts: [call(0, false, 'a'), call(1, true, 'b'), call(2, true, 'c')] });
    const config = file({ rules: [{ tool: 'refund', identity: ['order'] }] });
    expect((await run(['check', name, '--allow-recovered-calls'])).code).toBe(1);
    expect((await run(['check', name, '--allow-recovered-calls', '--config', config])).code).toBe(0);
    const { code, out } = await run(['check', name, '--allow-recovered-calls', '--fail-on-repeated-calls', '--config', config]);
    expect(code).toBe(1);
    expect(out).toContain('Call step-2: refund was called again for the same action.');
  });

  it('takes unrecordedArguments from the config, or from the run when there is no config', async () => {
    const lost = {
      claims: [{ tool: 'get', input: { id: 'x' } }],
      receipts: [{ ...receipt('get', { success: true }), input: { a: 1 } }],
    };
    const options = { unrecordedArguments: ['id'] };
    expect((await run(['check', file(lost)])).code).toBe(1);
    expect((await run(['check', file({ ...lost, options })])).code).toBe(0);
    expect((await run(['check', file(lost), '--config', file({ options })])).code).toBe(0);
    expectRejected(await run(['check', file(good), '--config', file({ options: { unrecordedArguments: 'id' } })]), 'must be a list');
  });

  it('--help and --version exit 0', async () => {
    for (const args of [['--help'], ['check', '--help'], ['-h']]) {
      const { code, out } = await run(args);
      expect(code).toBe(0);
      expect(out).toContain('Usage: onrecord check');
    }
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(await run(['--version'])).toEqual({ code: 0, out: `${version}\n`, err: '' });
  });
});

describe('--config', () => {
  it('applies rules, required tools and options to every run', async () => {
    const config = file({
      rules: [{ tool: 'send_sms', success: { kind: 'pathExists', path: 'sid' } }],
      requiredTools: ['log_ticket'],
      options: { failOnUnclaimedEffects: true },
    });
    const { code, out } = await run(['check', file([good, unclaimed]), '--config', config]);
    expect(code).toBe(1);
    expect(out.match(/did not return sid/g)).toHaveLength(2);
    expect(out.match(/Required tool log_ticket/g)).toHaveLength(2);
  });

  it('adds to required tools in the run, naming each tool once', async () => {
    const config = file({ requiredTools: ['A Tool', 'b_tool'] });
    const { out } = await run(['check', file({ ...good, requiredTools: ['a_tool', 'c_tool'] }), '--config', config]);
    expect(out.match(/Required tool/g)).toHaveLength(3);
  });

  const failed = { claims: [], receipts: [receipt('refund', { success: false })] };
  it.each([
    ['a success rule', { rules: [{ tool: 'refund', success: { kind: 'pathAbsent', path: 'zzz' } }] }, /run 1: "rules" /],
    ['a read rule', { rules: [{ tool: 'refund', effect: 'read' }] }, /run 1: "rules" /],
    ['allowRecoveredCalls', { options: { allowRecoveredCalls: true } }, /run 1: "options\.allowRecoveredCalls" /],
    ['unrecordedArguments', { options: { unrecordedArguments: ['id'] } }, /run 1: "options\.unrecordedArguments" /],
  ])('refuses a run that brings %s of its own', async (_, settings, message) => {
    const name = file({ ...failed, ...settings });
    // Even when the config does not mention it.
    for (const config of [{}, { requiredTools: ['refund'] }, settings]) {
      const result = await run(['check', name, '--config', file(config)]);
      expectRejected(result, message);
      expect(result.err).toContain('belongs in the --config file');
    }
    // Without a config the run's settings are trusted, also next to flags.
    expect((await run(['check', name, '--fail-on-unverified'])).code).not.toBe(2);
  });

  it('accepts settings in a run that cannot loosen the config', async () => {
    const settings = { rules: [], options: { allowRecoveredCalls: false, unrecordedArguments: [], failOnUnverified: true } };
    const config = file({});
    expect((await run(['check', file({ ...good, ...settings }), '--config', config])).code).toBe(0);
    expect((await run(['check', file({ ...vague, ...settings }), '--config', config])).code).toBe(1);
    expect((await run(['check', file({ ...good, requiredTools: ['a_tool'] }), '--config', config])).code).toBe(1);
  });

  it('refuses two rules for one tool, in a config and in a run', async () => {
    const rules = [
      { tool: 'send_sms', success: { kind: 'pathExists', path: 'sid' } },
      { tool: 'Send SMS', effect: 'read' },
    ];
    const message = /rules\[1\] is a second rule for "Send SMS"/;
    expectRejected(await run(['check', file(good), '--config', file({ rules })]), message);
    expectRejected(await run(['check', file({ ...good, rules })]), message);
  });

  it('a run cannot switch off a strict option, nor the config one set by a flag or run', async () => {
    const off = { options: { failOnUnverified: false } };
    const on = { options: { failOnUnverified: true } };
    expect((await run(['check', file({ ...vague, ...off }), '--config', file(on)])).code).toBe(1);
    expect((await run(['check', file({ ...vague, ...on }), '--config', file(off)])).code).toBe(1);
    expect((await run(['check', file(vague), '--config', file(off), '--fail-on-unverified'])).code).toBe(1);
  });

  it.each([
    ['a missing file', () => 'nope.json', /nope\.json: .*no such file/i],
    ['broken JSON', () => file('{'), /not valid JSON/],
    ['a list', () => file([]), /must be a JSON object/],
    ['an unknown key', () => file({ requiredTool: ['x'] }), /unknown key "requiredTool"/],
    ['an unknown option', () => file({ options: { failOnUnverifed: true } }), /unknown key "failOnUnverifed"/],
    ['a non-boolean option', () => file({ options: { failOnUnverified: 'true' } }), /must be true or false/],
    ['an unknown rule kind', () => file({ rules: [{ tool: 'a', success: { kind: 'x', path: 'a' } }] }), /success\.kind/],
    ['an empty rule path', () => file({ rules: [{ tool: 'a', success: { kind: 'pathExists', path: '.' } }] }), /success\.path/],
    ['an identity that is not a list', () => file({ rules: [{ tool: 'a', identity: 'order' }] }), /rules\[0\]\.identity must be a list/],
    ['an empty identity', () => file({ rules: [{ tool: 'a', identity: [] }] }), /rules\[0\]\.identity must name/],
    ['an empty path in an identity', () => file({ rules: [{ tool: 'a', identity: ['order', '.'] }] }), /rules\[0\]\.identity must name/],
    ['pathEquals without a value', () => file({ rules: [{ tool: 'a', success: { kind: 'pathEquals', path: 'a' } }] }), /success\.value/],
  ])('rejects %s', async (_, config, message) => {
    expectRejected(await run(['check', file(good), '--config', config()]), message);
  });
});

describe('bad usage', () => {
  it.each([
    ['no command', [], /no command/],
    ['an unknown command', ['verify'], /unknown command "verify"/],
    ['no files', ['check'], /no files/],
    ['an unknown flag', ['check', 'a.json', '--strict'], /--strict/],
    ['a flag without its value', ['check', 'a.json', '--require'], /--require/],
    ['an empty required tool', ['check', 'a.json', '--require', ''], /--require/],
    ['two configs', ['check', 'a.json', '--config', 'a', '--config', 'b'], /--config can be given once/],
    ['an unknown format', ['check', 'a.json', '--format', 'toString'], /unknown format "toString" \(known: onrecord, openai-chat, /],
    ['two formats', ['check', 'a.json', '--format', 'ai-sdk', '--format', 'langchain'], /--format can be given once/],
    ['--claims for our own format', ['check', 'a.json', '--claims', 'claims'], /--claims needs a transcript --format/],
    ['a claims path without a key', ['check', 'a.json', '--format', 'ai-sdk', '--claims', '.'], /--claims needs a path/],
    ['stdin twice', ['check', '-', '-'], /"-" can be given once/],
  ])('rejects %s', async (_, args, message) => {
    expectRejected(await run(args), message);
  });
});

describe('bad input fails closed', () => {
  it.each([
    ['an empty file', '', /no runs/],
    ['an empty list', '[]', /no runs/],
    ['broken JSON', '{\n  "claims": [\n', /not valid JSON/],
    ['a broken JSONL line', `${JSON.stringify(good)}\n{"claims":`, /line 2: not valid JSON/],
    ['a run that is not an object', '[1]', /run 1: must be a JSON object/],
    ['a run without receipts', { claims: [] }, /run 1: no "receipts" list/],
    ['receipts that are not a list', { claims: [], receipts: {} }, /run 1: no "receipts" list/],
    ['a run without claims', { receipts: [] }, /run 1: no "claims" list/],
    ['an unknown key', { ...good, requiredTool: ['x'] }, /unknown key "requiredTool"/],
    ['completeReceipts', { ...good, options: { completeReceipts: ['step-0'] } }, /unknown key "completeReceipts"/],
    ['a claim without a tool', { ...good, claims: [{}] }, /claims\[0\]\.tool/],
    ['a claim with a numeric receiptId', { ...good, claims: [{ tool: 'a', receiptId: 1 }] }, /claims\[0\]\.receiptId/],
    ['a receipt without an id', { ...good, receipts: [{ tool: 'a' }] }, /receipts\[0\]\.id/],
    ['a blank tool name', { ...good, receipts: [{ id: 'a', tool: ' ' }] }, /receipts\[0\]\.tool/],
    ['an error core would ignore', { ...good, receipts: [{ id: 'a', tool: 'a', error: { code: 1 } }] }, /receipts\[0\]\.error/],
    ['one bad run among good ones', [good, { claims: [] }], /run 2: no "receipts" list/],
  ])('rejects %s', async (_, content, message) => {
    expectRejected(await run(['check', file(content)]), message);
  });

  it('names every unusable file, and prints no results for the others', async () => {
    const empty = file([]);
    const result = await run(['check', file(good), 'missing.json', empty, '.', '--json']);
    expectRejected(result, 'missing.json: ');
    expect(result.err).toContain(`onrecord: ${empty}: `);
    expect(result.err).toContain('onrecord: .: ');
  });

  it('rejects empty stdin', async () => {
    expectRejected(await run(['check', '-']), /stdin: no runs/);
  });
});

describe('--json', () => {
  it('has the documented shape and leaves out tool inputs and outputs', async () => {
    const name = file([
      {
        claims: [...bad.claims, { tool: 'log_ticket' }],
        receipts: [
          { ...bad.receipts[0], input: { card: 'secret-card' } },
          receipt('send_sms', { success: true }, 'step-1'),
          receipt('send_mail', 'secret-text', 'step-2'),
        ],
        requiredTools: ['log_ticket', 'send_mail'],
      },
    ]);
    const { code, out, err } = await run(['check', name, '--json']);
    expect(code).toBe(1);
    expect(err).toBe('');
    expect(out).not.toContain('secret');
    const failed = 'stripe_refund responded with success: false.';
    const missing = 'No call to log_ticket was made in this run.';
    const unknown = 'send_mail was called, but its response does not show whether it succeeded.';
    expect(JSON.parse(out)).toEqual({
      schemaVersion: 1,
      ok: false,
      total: { runs: 1, verified: 0, notVerified: 1 },
      runs: [
        {
          file: name,
          run: 1,
          ok: false,
          summary: expect.stringMatching(/^Not verified: 2 claims failed/),
          reasons: [
            `Claim "Refund issued" (stripe_refund): ${failed}`,
            `Claim (log_ticket): ${missing}`,
            'Required tool log_ticket: no successful call.',
          ],
          claims: [
            {
              tool: 'stripe_refund',
              description: 'Refund issued',
              status: 'failed',
              evidence: 'called',
              receiptId: 'step-0',
              reason: failed,
            },
            { tool: 'log_ticket', status: 'failed', evidence: 'none', reason: missing },
          ],
          failedCalls: [{ id: 'step-0', tool: 'stripe_refund', reason: failed }],
          undeterminedCalls: [{ id: 'step-2', tool: 'send_mail', reason: unknown }],
          unclaimedEffects: [{ id: 'step-1', tool: 'send_sms', reason: 'send_sms responded with success: true.' }],
          repeatedCalls: [],
          recoveredCalls: [],
          missingRequired: ['log_ticket'],
          unverifiedRequired: ['send_mail'],
        },
      ],
    });
  });

  it('exits 0 with ok: true when all runs are verified', async () => {
    const { code, out } = await run(['check', '--json', '-'], JSON.stringify(good));
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ ok: true, runs: [{ file: '-', run: 1, ok: true, reasons: [] }] });
  });
});

describe('untrusted text', () => {
  const evil = 'a\u001b[2Jb\u009b31mc\nPASS  fake\r\u0007\u202e';
  const control = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/;
  const text = { claims: [{ tool: evil, description: evil }], receipts: [] };

  it('is printed on one line without control characters', async () => {
    const { code, out } = await run(['check', file(text)]);
    expect(code).toBe(1);
    expect(out).not.toMatch(control);
    expect(out).not.toMatch(/^PASS/m);
  });

  it('is cleaned in error messages too', async () => {
    const { code, err } = await run(['check', file({ ...good, [evil]: 1 }), `no${evil}`]);
    expect(code).toBe(2);
    expect(err).not.toMatch(control);
    expect(err).not.toMatch(/^PASS/m);
  });

  it('is escaped, not lost, in --json', async () => {
    const { out } = await run(['check', file(text), '--json']);
    expect(out).not.toMatch(control);
    expect(JSON.parse(out).runs[0].claims[0].tool).toBe(evil);
  });
});
