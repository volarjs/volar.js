import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import * as ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { type Diagnostic } from '../index';

vi.mock('typescript', async importOriginal => {
	const ts = await importOriginal<typeof import('typescript')>();
	return { ...ts, createSourceFile: vi.fn(ts.createSourceFile) };
});

it('reuses the parsed source file for all diagnostics in a document', async () => {
	const { createTypeScriptInferredChecker } = await vi.importActual<typeof import('../lib/createChecker')>(
		'../lib/createChecker.ts',
	);
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'volar-kit-'));
	try {
		const fileName = path.join(directory, 'example.ts');
		fs.writeFileSync(fileName, 'const first = 1;\nconst second = 2;\n');
		const checker = createTypeScriptInferredChecker([], [], () => [fileName]);
		const diagnostics: Diagnostic[] = [
			{
				range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
				severity: 1,
				code: 1001,
				source: 'example',
				message: 'First diagnostic',
			},
			{
				range: { start: { line: 1, character: 6 }, end: { line: 1, character: 12 } },
				severity: 2,
				code: 1002,
				source: 'example',
				message: 'Second diagnostic',
			},
		];
		vi.mocked(ts.createSourceFile).mockClear();

		const output = stripVTControlCharacters(checker.printErrors(fileName, diagnostics, directory));
		expect(output).toContain('example.ts:1:7 - error example(1001): First diagnostic');
		expect(output).toContain('example.ts:2:7 - warning example(1002): Second diagnostic');
		expect(output).toContain('const first = 1;');
		expect(output).toContain('const second = 2;');
		expect(ts.createSourceFile).toHaveBeenCalledTimes(1);

		expect(checker.printErrors(fileName, [], directory)).toBe('');
		expect(ts.createSourceFile).toHaveBeenCalledTimes(1);
	}
	finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

it('gives the service plugins the language of each file that it checks', async () => {
	const { createTypeScriptInferredChecker } = await vi.importActual<typeof import('../lib/createChecker')>(
		'../lib/createChecker.ts',
	);
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'volar-kit-'));
	try {
		const fileNames = ['a.ts', 'a.mts', 'a.css', 'a.page.ts', 'a.unknown'].map(name => path.join(directory, name));
		fileNames.forEach(fileName => fs.writeFileSync(fileName, ''));
		const languageIds: string[] = [];
		const checker = createTypeScriptInferredChecker(
			[{ languages: { typescript: ['.ts'], css: ['.css'] } }, { languages: { page: ['.page.ts'] } }],
			[{
				capabilities: { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } },
				create: () => ({
					provideDiagnostics(document) {
						languageIds.push(document.languageId);
						return [];
					},
				}),
			}],
			() => fileNames,
		);
		for (const fileName of fileNames) {
			await checker.check(fileName);
		}
		expect(languageIds).toEqual(['typescript', 'typescript', 'css', 'page', 'plaintext']);
	}
	finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

// Nobody can cancel the check of a file: a pause for that, as a language server makes it, only adds up over the files.
it('checks a file without waiting for a timer', async () => {
	const { createTypeScriptInferredChecker } = await vi.importActual<typeof import('../lib/createChecker')>(
		'../lib/createChecker.ts',
	);
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'volar-kit-'));
	vi.useFakeTimers();
	try {
		const fileName = path.join(directory, 'example.ts');
		fs.writeFileSync(fileName, '');
		const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
		const checker = createTypeScriptInferredChecker([], [{
			capabilities: { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } },
			create: () => ({ provideDiagnostics: () => [{ message: 'error', range }] }),
		}], () => [fileName]);
		expect((await checker.check(fileName)).map(({ message }) => message)).toEqual(['error']);
	}
	finally {
		vi.useRealTimers();
		fs.rmSync(directory, { recursive: true, force: true });
	}
});
