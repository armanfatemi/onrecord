import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Every ```ts block in these files is a complete program, and the ```text block
// after it is exactly what the program prints. Samples import @onrecord/core by
// name, so they use the built package, as a reader would: build first.
const core = resolve(import.meta.dirname, '..');
const files = { 'README.md': '../../README.md', 'packages/core/README.md': 'README.md' };

const samples = Object.entries(files).flatMap(([name, path]) => {
  const text = readFileSync(resolve(core, path), 'utf8');
  const blocks = [...text.matchAll(/^```(.*)\n([\s\S]*?)^```$/gm)].map((match) => ({
    language: match[1] ?? '',
    code: match[2] ?? '',
    line: text.slice(0, match.index).split('\n').length,
  }));
  return blocks.map((block, i) => ({ ...block, name: `${name}:${block.line}`, next: blocks[i + 1] }));
});
const programs = samples.filter((sample) => sample.language === 'ts');

describe('README samples', () => {
  it('are all programs with their output, or shell commands', () => {
    for (const { name, language, next } of samples) {
      expect(['ts', 'text', 'bash'], name).toContain(language);
      if (language === 'ts') expect(next?.language, `block after ${name}`).toBe('text');
    }
    for (const path of Object.keys(files)) expect(programs.some(({ name }) => name.startsWith(`${path}:`)), path).toBe(true);
  });

  it('typecheck', () => {
    const { options } = ts.parseJsonConfigFileContent(
      ts.readConfigFile(resolve(core, 'tsconfig.json'), ts.sys.readFile).config,
      ts.sys,
      core,
    );
    options.noEmit = true;
    const sources = new Map(programs.map(({ code }, i) => [resolve(core, `test/sample-${i}.ts`), code]));
    const host = ts.createCompilerHost(options);
    const { fileExists, readFile, getSourceFile } = host;
    host.fileExists = (file) => sources.has(file) || fileExists(file);
    host.readFile = (file) => sources.get(file) ?? readFile(file);
    host.getSourceFile = (file, target, ...rest) => {
      const code = sources.get(file);
      return code === undefined ? getSourceFile(file, target, ...rest) : ts.createSourceFile(file, code, target);
    };
    const errors = ts.getPreEmitDiagnostics(ts.createProgram([...sources.keys()], options, host)).map((error) => {
      const sample = programs[[...sources.keys()].indexOf(error.file?.fileName ?? '')];
      return `${sample?.name ?? error.file?.fileName}: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`;
    });
    expect(errors).toEqual([]);
  }, 30_000);

  it.concurrent.each(programs)('$name prints what it says', async ({ code, next }) => {
    const { outputText } = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', outputText], { cwd: core });
    expect(stdout).toBe(next?.code);
  }, 30_000);
});
