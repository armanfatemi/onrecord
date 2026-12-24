// Everything CI checks. Builds first, because packages read each other's built
// types, then runs typecheck, lint and each package's tests at the same time.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

const npm = (args) =>
	new Promise((done) => {
		const started = Date.now();
		const child = spawn('npm', args, { cwd: root, shell: process.platform === 'win32' });
		let output = '';
		child.stdout.on('data', (chunk) => (output += chunk));
		child.stderr.on('data', (chunk) => (output += chunk));
		const finish = (ok) => {
			const seconds = ((Date.now() - started) / 1000).toFixed(1);
			process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  npm ${args.join(' ')} (${seconds}s)\n${ok ? '' : `${output}\n`}`);
			done(ok);
		};
		child.on('error', (error) => {
			output += error.message;
			finish(false);
		});
		child.on('close', (code) => finish(code === 0));
	});

if (!(await npm(['run', 'build']))) process.exit(1);

const tested = readdirSync(join(root, 'packages'))
	.map((dir) => join(root, 'packages', dir, 'package.json'))
	.filter((file) => existsSync(file))
	.map((file) => JSON.parse(readFileSync(file, 'utf8')))
	.filter((pkg) => pkg.scripts?.test)
	.map((pkg) => ['test', '-w', pkg.name]);

const results = await Promise.all([['run', 'typecheck'], ['run', 'lint'], ...tested].map(npm));
process.exit(results.every(Boolean) ? 0 : 1);
