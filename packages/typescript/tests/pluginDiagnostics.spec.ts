import type { LanguagePlugin } from '@volar/language-core';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSession } from './startSession';

// Each `!` in a file is an error of the plugin. The rest is checked by TypeScript.
const languagePlugin: LanguagePlugin = {
	languages: { vfile: ['.vfile'] },
	diagnosticSource: 'vfile-parser',
	createVirtualCode(_fileName, languageId, snapshot) {
		const text = snapshot.getText(0, snapshot.getLength());
		return {
			id: 'root',
			languageId,
			snapshot: {
				getText: (start, end) => text.replace(/!/g, ' ').slice(start, end),
				getLength: () => text.length,
				getChangeRange: () => undefined,
			},
			mappings: [{
				sourceOffsets: [0],
				generatedOffsets: [0],
				lengths: [text.length],
				data: { verification: true },
			}],
			diagnostics: [...text.matchAll(/!/g)].map(({ index }) => ({
				messageText: 'Unexpected !',
				start: index,
				length: 1,
				code: 123,
			})),
		};
	},
	typescript: {
		extraFileExtensions: ['.vfile'],
		getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
	},
};

let root: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-diagnostics-'))).replace(/\\/g, '/');
	fs.writeFileSync(`${root}/a.vfile`, `\n  !\nexport const a: string = 1;\n`);
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

it('reports the errors of a plugin as syntax errors in tsserver', () => {
	const { request, getErrors } = startSession(root, ['*'], () => ({ languagePlugins: [languagePlugin] }));
	const file = `${root}/a.vfile`;
	const getSyntaxErrors = () => {
		const errors = request<ts.server.protocol.Diagnostic[]>('syntacticDiagnosticsSync', { file });
		return errors.map(({ text, code, source, start, end }) => ({ text, code, source, start, end }));
	};
	request('open', { file });
	expect(getSyntaxErrors()).toEqual([
		{
			text: 'Unexpected !',
			code: 123,
			source: 'vfile-parser',
			start: { line: 2, offset: 3 },
			end: { line: 2, offset: 4 },
		},
	]);
	expect(getErrors(file)).toEqual([`Type 'number' is not assignable to type 'string'.`]);

	request('change', { file, line: 2, offset: 3, endLine: 2, endOffset: 4, insertString: '' });
	expect(getSyntaxErrors()).toEqual([]);
});

const { devDependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const typescriptVersions = Object.keys(devDependencies).filter(name => /^typescript-\d+\.\d+$/.test(name));

// The oldest and the latest version: each reports syntax errors before type errors, and keeps other build info.
describe.each([typescriptVersions[0], typescriptVersions[typescriptVersions.length - 1]])(
	'runTsc on %s',
	typescriptPackage => {
		function run(...args: string[]) {
			fs.writeFileSync(
				`${root}/run.js`,
				`
const ts = require(${JSON.stringify(require.resolve(typescriptPackage))});
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});
const createVirtualCode = ${languagePlugin.createVirtualCode!.toString().replace(/^createVirtualCode/, 'function ')};

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, ['.vfile'], () => [{
	languages: { vfile: ['.vfile'] },
	createVirtualCode,
	typescript: {
		extraFileExtensions: ['.vfile'],
		getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
	},
}]);
`,
			);
			const { status, stdout, stderr } = spawnSync(process.execPath, [`${root}/run.js`, ...args], {
				cwd: root,
				encoding: 'utf8',
			});
			expect(stderr).toBe('');
			return { failed: status !== 0, errors: stdout.split(/\r?\n/).filter(line => line.includes('error')) };
		}

		it.each([
			['-p'],
			['-b'],
		])('reports the errors of a plugin with `%s`, each time', { timeout: 60_000 }, option => {
			fs.writeFileSync(`${root}/lib.d.ts`, 'interface String {}\n');
			fs.writeFileSync(
				`${root}/tsconfig.json`,
				JSON.stringify({
					compilerOptions: { composite: true, types: [], outDir: 'out', module: 'esnext', moduleResolution: 'bundler' },
					include: ['*.vfile'],
				}),
			);
			const syntaxErrors = { failed: true, errors: ['a.vfile(2,3): error TS123: Unexpected !'] };
			expect(run(option, '.')).toEqual(syntaxErrors);
			expect(run(option, '.')).toEqual(syntaxErrors);

			fs.writeFileSync(`${root}/a.vfile`, 'export const a: string = 1;\n');
			expect(run(option, '.')).toEqual({
				failed: true,
				errors: [`a.vfile(1,14): error TS2322: Type 'number' is not assignable to type 'string'.`],
			});
		});
	},
);
