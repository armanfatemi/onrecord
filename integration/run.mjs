// Runs every example workflow in a real n8n and checks which output of
// Verify Agent each one reaches. The chat model is scripted (mock-model.mjs);
// the AI Agent node, the tools and Verify Agent are the real thing.
//
// Needs `n8n` on PATH (and the Node.js version it requires). Usage:
//   npm run build && node integration/run.mjs [--save-fixtures]
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const EXPECTED = {
	'stripe-false-success.json': 'Not verified',
	'ghost-sms-required-tool.json': 'Not verified',
	'strict-structured-claims.json': 'Not verified',
	'sms-verified.json': 'Verified',
};

const root = resolve(import.meta.dirname, '..');
const work = mkdtempSync(join(tmpdir(), 'claimcheck-n8n-'));
const env = {
	...process.env,
	N8N_USER_FOLDER: work,
	N8N_ENCRYPTION_KEY: 'integration-test',
	N8N_DIAGNOSTICS_ENABLED: 'false',
	N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
};
const run = (cmd, args, cwd = work) =>
	execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64e6 });

const n8nVersion = run('n8n', ['--version']).trim().split('\n').pop();

// Install the packed node the way n8n installs community packages: into <user folder>/.n8n/nodes.
const tarball = run('npm', ['pack', '--pack-destination', work], join(root, 'packages/n8n-node')).trim().split('\n').pop();
const nodesDir = join(work, '.n8n', 'nodes');
mkdirSync(nodesDir, { recursive: true });
writeFileSync(join(nodesDir, 'package.json'), '{"name":"installed-nodes","private":true}');
run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', join(work, tarball)], nodesDir);

const port = 4010 + Math.floor(Math.random() * 500);
const mock = spawn(process.execPath, [join(root, 'integration/mock-model.mjs'), String(port)], { stdio: 'ignore' });
await new Promise((done) => setTimeout(done, 500));

let failures = 0;
try {
	writeFileSync(
		join(work, 'credential.json'),
		JSON.stringify([
			{ id: 'mockModel0000001', name: 'Mock model', type: 'openAiApi', data: { apiKey: 'not-a-real-key', url: `http://127.0.0.1:${port}/v1` } },
		]),
	);
	run('n8n', ['import:credentials', `--input=${join(work, 'credential.json')}`]);

	const files = readdirSync(join(root, 'examples')).filter((f) => f.endsWith('.json')).sort();
	for (const [index, file] of files.entries()) {
		const id = `example${String(index).padStart(9, '0')}`;
		const text = readFileSync(join(root, 'examples', file), 'utf8').replaceAll('REPLACE_WITH_YOUR_CREDENTIAL', 'mockModel0000001');
		writeFileSync(join(work, file), JSON.stringify({ ...JSON.parse(text), id, active: false }));
		run('n8n', ['import:workflow', `--input=${join(work, file)}`]);

		let result;
		try {
			const out = run('n8n', ['execute', `--id=${id}`, '--rawOutput']);
			result = JSON.parse(out.slice(out.indexOf('\n{\n') + 1)).data.resultData;
		} catch (error) {
			failures++;
			const detail = /"message": "([^"]+)"/.exec(String(error.stdout ?? error.message))?.[1] ?? 'see n8n output';
			process.stdout.write(`FAIL  ${file}\n      the workflow did not finish: ${detail}\n`);
			continue;
		}
		const ran = (name) => (result.runData[name]?.[0]?.data?.main?.[0]?.length ?? 0) > 0;
		const reached = ['Verified', 'Not verified'].filter(ran).join(' + ') || 'neither output';
		const verifyRun = result.runData['Verify Agent']?.[0]?.data?.main ?? [];
		const summary = verifyRun.flat()[0]?.json?.claimcheck?.summary ?? result.error?.message ?? '(no summary)';
		const pass = reached === EXPECTED[file];
		if (!pass) failures++;
		process.stdout.write(`${pass ? 'PASS' : 'FAIL'}  ${file}\n      expected: ${EXPECTED[file]}   reached: ${reached}\n      ${summary}\n`);

		if (process.argv.includes('--save-fixtures')) {
			const dir = join(root, 'fixtures', `n8n-${n8nVersion}`);
			mkdirSync(dir, { recursive: true });
			const agentItems = (result.runData['AI Agent']?.at(-1)?.data?.main?.[0] ?? []).map((item) => item.json);
			writeFileSync(join(dir, file.replace('.json', '.agent-output.json')), JSON.stringify(agentItems, null, 2) + '\n');
		}
	}
} finally {
	mock.kill();
}
process.stdout.write(`\nn8n ${n8nVersion}, Node.js ${process.version}: ${failures === 0 ? 'all examples routed as expected' : `${failures} example(s) routed wrongly`}\n`);
process.exit(failures === 0 ? 0 : 1);
