// Packs every package the way npm would publish it and checks the result: the
// right files are in it, and core and cli work when installed together in an
// empty folder. Publishes nothing. Usage:
//   npm run build && node scripts/pack.mjs [output folder]
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Files each package cannot do without, next to package.json, README.md and LICENSE. */
const NEEDED = {
	'packages/core': ['dist/index.js', 'dist/index.d.ts', 'dist/adapters/index.js', 'dist/adapters/index.d.ts'],
	'packages/cli': ['bin/onrecord.js', 'dist/main.js'],
	'packages/n8n-node': [
		'dist/nodes/VerifyAgent/VerifyAgent.node.js',
		'dist/nodes/VerifyAgent/VerifyAgent.node.json',
		'dist/nodes/VerifyAgent/verifyAgent.svg',
		'dist/nodes/VerifyAgent/verifyAgent.dark.svg',
	],
};
const UNWANTED = /(^|\/)(test|fixtures|node_modules)\/|\.tsbuildinfo$|\.env|\.npmrc$/;

const root = resolve(import.meta.dirname, '..');
const out = resolve(process.argv[2] ?? join(root, 'dist'));
mkdirSync(out, { recursive: true });

const shell = process.platform === 'win32';
const run = (cmd, args, cwd) =>
	execFileSync(cmd, args, { cwd, shell, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const tarballs = Object.entries(NEEDED).map(([dir, needed]) => {
	// npm only packs a licence that lies in the package's own folder.
	copyFileSync(join(root, 'LICENSE'), join(root, dir, 'LICENSE'));
	const [packed] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', out], join(root, dir)));
	const files = packed.files.map((file) => file.path);
	const missing = ['package.json', 'README.md', 'LICENSE', ...needed].filter((file) => !files.includes(file));
	const unwanted = files.filter((file) => UNWANTED.test(file));
	if (missing.length > 0) throw new Error(`${packed.name} lacks ${missing.join(', ')}`);
	if (unwanted.length > 0) throw new Error(`${packed.name} should not ship ${unwanted.join(', ')}`);
	console.log(`packed  ${packed.filename} (${files.length} files)`);
	return join(out, packed.filename);
});

const project = mkdtempSync(join(tmpdir(), 'onrecord-pack-'));
try {
	writeFileSync(join(project, 'package.json'), '{ "private": true, "type": "module" }');
	writeFileSync(
		join(project, 'index.ts'),
		`import { verify, type Receipt, type Verdict } from '@onrecord/core';
import { receiptsFromOpenAIChat } from '@onrecord/core/adapters';

const receipts: Receipt[] = receiptsFromOpenAIChat([
  { role: 'assistant', tool_calls: [{ id: 'a', type: 'function', function: { name: 'send_sms', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'a', content: '{"success":true}' },
]);
const verdict: Verdict = verify({ claims: [{ tool: 'send_sms' }], receipts });
if (!verdict.ok || verdict.claims[0]?.status !== 'verified') throw new Error(JSON.stringify(verdict));
// @ts-expect-error Never called. This line fails to compile if the types are "any".
export const wrong = () => verify({ claims: 1, receipts });
`,
	);
	writeFileSync(join(project, 'run.json'), '{ "claims": [], "receipts": [{ "id": "a", "tool": "send_sms", "output": { "ok": true } }] }');

	run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...tarballs.slice(0, 2)], project);
	const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
	run('node', [tsc, '--strict', '--module', 'nodenext', '--target', 'es2022', 'index.ts'], project);
	run('node', ['index.js'], project);
	const output = run('npx', ['--no-install', 'onrecord', 'check', 'run.json', '--require', 'send_sms'], project);
	if (!output.includes('1 run: 1 verified')) throw new Error(`Unexpected output of the packed cli:\n${output}`);
	console.log('works   core, its /adapters entry and types, and cli, installed together in an empty folder');
} finally {
	rmSync(project, { recursive: true, force: true });
}
