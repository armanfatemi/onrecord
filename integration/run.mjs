// Runs every example workflow in a real n8n and checks which output of
// Verify Agent each one reaches, and why. The chat model is scripted
// (mock-model.mjs); the AI Agent node, the tools and Verify Agent are the real
// thing. integration/workflows/ holds checks that are not useful as examples.
//
// n8n starts slowly, so the workflows run a few at a time. The slow setup is
// done once in a "prepared" n8n user folder, and each run gets its own copy.
//
// Needs `n8n` on PATH (and the Node.js version it requires). Usage:
//   npm run build && node integration/run.mjs [--save-fixtures]
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

/** For each workflow: the output it must reach, and text its summary must contain. */
const EXPECTED = {
	'ghost-sms-required-tool.json': ['Not verified', 'no successful call to required send_sms'],
	'repeated-sms.json': ['Not verified', 'repeated calls: send_sms'],
	'sms-verified.json': ['Verified', 'nothing failed'],
	'strict-structured-claims.json': ['Not verified', 'No call to send_sms was made'],
	'stripe-false-success.json': ['Not verified', 'failed calls: stripe_refund'],
	'wrong-refund-amount.json': ['Not verified', 'called with amount: 50, but the claim says amount: 20'],
	'argument-names.json': ['Verified', '1 claim verified'],
	'corrected-refund.json': ['Verified', 'failed calls: stripe_refund (a retry succeeded)'],
	'retried-sms.json': ['Verified', 'failed calls: send_sms (a retry succeeded)'],
};
const MAX_PARALLEL = 4;
const COMMAND_TIMEOUT_MS = 180_000;

const root = resolve(import.meta.dirname, '..');
const work = mkdtempSync(join(tmpdir(), 'onrecord-n8n-'));
const prepared = join(work, 'prepared');

// Every child leads its own process group, so killing the group also stops
// anything it started, such as n8n's task runner.
const children = new Set();
const killGroup = (child) => {
	try {
		process.kill(-child.pid, 'SIGKILL');
	} catch {
		// The group is already gone.
	}
};
const cleanUp = () => {
	for (const child of children) killGroup(child);
	rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
};
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
	process.on(signal, () => {
		cleanUp();
		process.exit(code);
	});
}

function start(cmd, args, options = {}) {
	const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, ...options });
	children.add(child);
	child.on('exit', () => {
		killGroup(child);
		children.delete(child);
	});
	return child;
}

/** Runs a command to its end and returns its stdout. */
const run = (cmd, args, { cwd = work, userFolder = prepared, env = {} } = {}) =>
	new Promise((done, fail) => {
		const child = start(cmd, args, {
			cwd,
			env: {
				...process.env,
				N8N_USER_FOLDER: userFolder,
				N8N_ENCRYPTION_KEY: 'integration-test',
				N8N_DIAGNOSTICS_ENABLED: 'false',
				N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
				...env,
			},
		});
		let stdout = '';
		let stderr = '';
		child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
		child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			killGroup(child);
		}, COMMAND_TIMEOUT_MS);
		const failed = (reason) => fail(Object.assign(new Error(`${cmd} ${args[0]} ${reason}\n${stderr.trim()}`.trim()), { stdout }));
		child.on('error', (error) => {
			clearTimeout(timer);
			children.delete(child);
			failed(error.message);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			if (timedOut) failed(`took longer than ${COMMAND_TIMEOUT_MS / 1000}s`);
			else if (code !== 0) failed(`exited with code ${code}`);
			else done(stdout);
		});
	});

/** Starts the scripted model and resolves with its port once it accepts requests. */
const startMock = () =>
	new Promise((done, fail) => {
		const child = start(process.execPath, [join(root, 'integration/mock-model.mjs'), '0']);
		let output = '';
		const read = (chunk) => {
			output += chunk;
			const port = /listening on (\d+)/.exec(output)?.[1];
			if (port) done(port);
		};
		child.stdout.on('data', read);
		child.stderr.on('data', read);
		child.on('error', fail);
		child.on('close', () => fail(new Error(`the scripted model stopped\n${output}`)));
	});

/** Finds free ports. All are held open until the last is found, so they differ. */
async function freePorts(count) {
	const servers = await Promise.all(
		Array.from({ length: count }, () =>
			new Promise((done, fail) => {
				const server = createServer().on('error', fail);
				server.listen(0, '127.0.0.1', () => done(server));
			}),
		),
	);
	const ports = servers.map((server) => server.address().port);
	await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
	return ports;
}

/** Installs the packed node the way n8n installs community packages: into <user folder>/.n8n/nodes. */
async function installNode() {
	const packed = await run('npm', ['pack', '--pack-destination', work], { cwd: join(root, 'packages/n8n-node') });
	const nodesDir = join(prepared, '.n8n', 'nodes');
	mkdirSync(nodesDir, { recursive: true });
	writeFileSync(join(nodesDir, 'package.json'), '{"name":"installed-nodes","private":true}');
	const tarball = join(work, packed.trim().split('\n').pop());
	// n8n drops peer dependencies too: it provides n8n-workflow itself.
	await run('npm', ['install', '--omit=peer', '--ignore-scripts', '--no-audit', '--no-fund', tarball], { cwd: nodesDir });
}

/** Imports the credential and all workflows, each apart from its id and credential id unchanged. */
async function importAll(workflows, mockPort) {
	const credential = join(work, 'credential.json');
	const data = { apiKey: 'not-a-real-key', url: `http://127.0.0.1:${mockPort}/v1` };
	writeFileSync(credential, JSON.stringify([{ id: 'mockModel0000001', name: 'Mock model', type: 'openAiApi', data }]));
	await run('n8n', ['import:credentials', `--input=${credential}`]);

	const dir = join(work, 'workflows');
	mkdirSync(dir);
	for (const { path, file, id } of workflows) {
		const text = readFileSync(path, 'utf8').replaceAll('REPLACE_WITH_YOUR_CREDENTIAL', 'mockModel0000001');
		writeFileSync(join(dir, file), JSON.stringify({ ...JSON.parse(text), id, active: false }));
	}
	await run('n8n', ['import:workflow', '--separate', `--input=${dir}`]);
}

/** Runs one workflow in its own copy of the prepared folder. */
async function execute({ file, id }, brokerPort) {
	const userFolder = join(work, 'runs', basename(file, '.json'));
	cpSync(prepared, userFolder, { recursive: true, verbatimSymlinks: true });
	const out = await run('n8n', ['execute', `--id=${id}`, '--rawOutput'], {
		userFolder,
		// n8n listens here for its task runner, also under `execute`.
		env: { N8N_RUNNERS_BROKER_PORT: String(brokerPort) },
	});
	return JSON.parse(out.slice(out.indexOf('\n{\n') + 1)).data.resultData;
}

function check(file, result) {
	const [output, reason] = EXPECTED[file] ?? ['(nothing: add it to EXPECTED)', ''];
	const ran = (name) => (result.runData[name]?.[0]?.data?.main?.[0]?.length ?? 0) > 0;
	const reached = ['Verified', 'Not verified'].filter(ran).join(' + ') || 'neither output';
	const verifyRun = result.runData['Verify Agent']?.[0]?.data?.main ?? [];
	const summary = verifyRun.flat()[0]?.json?.onrecord?.summary ?? result.error?.message ?? '(no summary)';
	const pass = reached === output && summary.includes(reason);
	const missing = summary.includes(reason) ? '' : `\n      the summary should contain: ${reason}`;
	return { pass, text: `expected: ${output}   reached: ${reached}\n      ${summary}${missing}` };
}

/** Saves the AI Agent node's output. A file that differs only in call ids is left alone. */
function saveFixture(file, result, n8nVersion) {
	const dir = join(root, 'fixtures', `n8n-${n8nVersion}`);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, file.replace('.json', '.agent-output.json'));
	const items = (result.runData['AI Agent']?.at(-1)?.data?.main?.[0] ?? []).map((item) => item.json);
	const text = JSON.stringify(items, null, 2) + '\n';
	const withoutIds = (json) => {
		const ids = [];
		return json.replace(/"call_\d+"/g, (id) => `"call ${ids.includes(id) ? ids.indexOf(id) : ids.push(id) - 1}"`);
	};
	if (existsSync(path) && withoutIds(readFileSync(path, 'utf8')) === withoutIds(text)) return;
	writeFileSync(path, text);
}

/** Like Promise.all over `task(item)`, with at most `limit` running. Returns one promise per item. */
function runLimited(items, limit, task) {
	let running = 0;
	const waiting = [];
	return items.map(async (item, index) => {
		if (running >= limit) await new Promise((go) => waiting.push(go));
		else running++;
		try {
			return await task(item, index);
		} finally {
			// Hand the slot to the next in line, or free it.
			if (waiting.length > 0) waiting.shift()();
			else running--;
		}
	});
}

async function main() {
	const started = Date.now();
	const seconds = (since) => ((Date.now() - since) / 1000).toFixed(1);
	const workflows = ['examples', 'integration/workflows']
		.flatMap((dir) =>
			readdirSync(join(root, dir))
				.filter((f) => f.endsWith('.json'))
				.sort()
				.map((file) => ({ file, path: join(root, dir, file) })),
		)
		.map((workflow, index) => ({ ...workflow, id: `example${String(index).padStart(9, '0')}` }));
	const absent = Object.keys(EXPECTED).filter((file) => !workflows.some((w) => w.file === file));
	if (absent.length > 0) throw new Error(`no workflow file for: ${absent.join(', ')}`);

	mkdirSync(prepared);
	const [mockPort, ports, version] = await Promise.all([
		startMock(),
		freePorts(workflows.length),
		run('n8n', ['--version'], { userFolder: join(work, 'version') }),
		installNode(),
	]);
	const n8nVersion = version.trim().split('\n').pop();
	await importAll(workflows, mockPort);
	process.stdout.write(`Setup took ${seconds(started)}s. Running ${workflows.length} workflows, ${MAX_PARALLEL} at a time.\n\n`);

	const results = runLimited(workflows, MAX_PARALLEL, async (workflow, index) => {
		const runStarted = Date.now();
		try {
			const result = await execute(workflow, ports[index]);
			if (process.argv.includes('--save-fixtures')) saveFixture(workflow.file, result, n8nVersion);
			return { ...check(workflow.file, result), took: seconds(runStarted) };
		} catch (error) {
			const detail = /"message": "([^"]+)"/.exec(String(error.stdout))?.[1] ?? error.message;
			return { pass: false, text: `the workflow did not finish: ${detail}`, took: seconds(runStarted) };
		}
	});
	// Printed in file order, each as soon as it and all before it are done.
	let failures = 0;
	for (const [index, { file }] of workflows.entries()) {
		const { pass, text, took } = await results[index];
		if (!pass) failures++;
		process.stdout.write(`${pass ? 'PASS' : 'FAIL'}  ${file} (${took}s)\n      ${text}\n`);
	}
	const verdict = failures === 0 ? 'all workflows routed as expected' : `${failures} workflow(s) failed`;
	process.stdout.write(`\nn8n ${n8nVersion}, Node.js ${process.version}: ${verdict} (${seconds(started)}s)\n`);
	return failures === 0 ? 0 : 1;
}

let exitCode = 1;
try {
	exitCode = await main();
} catch (error) {
	process.stderr.write(`FAIL  ${error.message}\n`);
} finally {
	cleanUp();
}
process.exit(exitCode);
