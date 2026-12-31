import type { LanguagePlugin } from '@volar/language-core';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { proxyCreateProgram } from '../lib/node/proxyCreateProgram';

// Not all errors come from the check of a file: TypeScript has functions of their own for those of the declaration files, and for
// those about the files that a program has. Their places are in the source file too.
const header = '// header\n// header\n';

function createLanguagePlugin(header: string, preventLeadingOffset: boolean): LanguagePlugin {
	return {
		languages: { vfile: ['.vfile'] },
		createVirtualCode: (_fileName, languageId, snapshot) =>
			languageId === 'vfile'
				? {
					id: 'main',
					languageId: 'typescript',
					text: header + snapshot.getText(0, snapshot.getLength()),
					mappings: [{
						sourceOffsets: [0],
						generatedOffsets: [header.length],
						lengths: [snapshot.getLength()],
						data: { verification: true },
					}],
				}
				: undefined,
		typescript: {
			extraFileExtensions: ['.vfile'],
			getServiceScript: root => ({
				code: root,
				extension: '.ts',
				scriptKind: 3 satisfies ts.ScriptKind.TS,
				preventLeadingOffset,
			}),
		},
	};
}

const lib = [
	'Array<T>',
	'Boolean',
	'CallableFunction',
	'Function',
	'IArguments',
	'NewableFunction',
	'Number',
	'Object',
	'RegExp',
	'String',
]
	.map(name => `interface ${name} {}\n`)
	.join('');

const roots: string[] = [];

afterAll(() => {
	for (const root of roots) {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

function createRoot(files: Record<string, string>) {
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-diagnostic-places-')))
		.replace(/\\/g, '/');
	roots.push(root);
	for (const fileName in files) {
		fs.mkdirSync(path.dirname(`${root}/${fileName}`), { recursive: true });
		fs.writeFileSync(`${root}/${fileName}`, files[fileName]);
	}
	return root;
}

const { devDependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const typescriptVersions = Object.keys(devDependencies).filter(name => /^typescript-\d+\.\d+$/.test(name));

describe.each(typescriptVersions)('runTsc on %s', typescriptPackage => {
	const runner = `
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, {
	extraSupportedExtensions: ['.vfile'],
	extraExtensionsToRemove: [],
}, () => [(${createLanguagePlugin})(${JSON.stringify(header)}, false)]);
`;
	// TypeScript reports the errors of declaration files that it does not write since 5.6.
	const [major, minor] = typescriptPackage.match(/\d+/g)!.map(Number);
	const checksDeclarations = major > 5 || minor >= 6;

	function createProject(source: string, compilerOptions: ts.CompilerOptions & Record<string, unknown>) {
		const root = createRoot({
			'run.js': runner,
			'project/tsconfig.json': JSON.stringify({
				compilerOptions: { noLib: true, types: [], declaration: true, outDir: 'out', ...compilerOptions },
				files: ['lib.d.ts', 'comp.vfile'],
			}),
			'project/lib.d.ts': lib,
			'project/comp.vfile': source,
			'outside.ts': 'export const outside = 1;\n',
		});
		return (...args: string[]) => {
			const { stdout, stderr } = spawnSync(process.execPath, [`${root}/run.js`, ...args, '--pretty', 'false'], {
				cwd: `${root}/project`,
				encoding: 'utf8',
			});
			expect(stderr).toBe('');
			return stdout.match(/^\S.*?error TS\d+/gm) ?? [];
		};
	}

	const errorOfDeclaration = `export type T = 1;\nexport const Base = class { private value = 1 };\n`;

	it.skipIf(!checksDeclarations)('error of a declaration file, with `noEmit`', { timeout: 60_000 }, () => {
		const tsc = createProject(errorOfDeclaration, { noEmit: true, incremental: true });
		const errors = ['comp.vfile(2,14): error TS4094'];
		expect(tsc('-p', '.', '--incremental', 'false'), '-p').toEqual(errors);
		expect(tsc('-p', '.'), '-p, incremental').toEqual(errors);
		expect(tsc('-p', '.'), '-p, from the build info').toEqual(errors);
		expect(tsc('-b', '--force'), '-b').toEqual(errors);
	});

	it('error of a declaration file, with `noEmitOnError`', { timeout: 60_000 }, () => {
		const tsc = createProject(errorOfDeclaration, { noEmitOnError: true });
		expect(tsc('-p', '.')).toEqual(['comp.vfile(2,14): error TS4094']);
	});

	it('import of a file that is not in the project', { timeout: 60_000 }, () => {
		const tsc = createProject(
			`export type T = 1;\nexport { outside } from '../outside';\n`,
			{ composite: true, rootDir: '..' },
		);
		const errors = ['comp.vfile(2,25): error TS6307'];
		expect(tsc('-p', '.'), '-p').toEqual(errors);
		expect(tsc('-p', '.'), '-p, from the build info').toEqual(errors);
		expect(tsc('-b', '--force'), '-b').toEqual(errors);
	});
});

// No declaration file is written then: without the error, nothing says why it is missing.
it.each([false, true])(
	'`emit` gives an error of a declaration file that only the code has, with `preventLeadingOffset: %s`',
	preventLeadingOffset => {
		const root = createRoot({ 'lib.d.ts': lib, 'comp.vfile': '\nexport {};\n' });
		const options: ts.CompilerOptions = { declaration: true, noLib: true, types: [], outDir: `${root}/out` };
		const program = proxyCreateProgram(
			ts,
			ts.createProgram,
			() => [createLanguagePlugin('export const Base = class { private value = 1 };\n', preventLeadingOffset)],
		)({
			rootNames: [`${root}/lib.d.ts`, `${root}/comp.vfile`],
			options,
			host: ts.createCompilerHost(options),
		});
		const { diagnostics } = program.emit();
		expect(fs.readdirSync(`${root}/out`)).toEqual(['comp.vfile.js']);
		expect(diagnostics.map(({ file, start, length, code }) => ({ fileName: file!.fileName, start, length, code })))
			.toEqual([{ fileName: `${root}/comp.vfile`, start: 0, length: 0, code: 4094 }]);
	},
);

describe.each([false, true])('`emit` with `noEmitOnError` and `preventLeadingOffset: %s`', preventLeadingOffset => {
	it.each([
		['the check', 'export const value: number = "";\n', 'value'],
		['the declaration file', 'export const Base = class { private value = 1 };\n', 'Base'],
	])('gives an error of %s again at its place', (_name, statement, name) => {
		const source = `// Longer than the header.\n// Longer than the header.\n${statement}`;
		const root = createRoot({ 'lib.d.ts': lib, 'comp.vfile': source });
		const options: ts.CompilerOptions = {
			noEmitOnError: true,
			declaration: true,
			noLib: true,
			types: [],
			outDir: `${root}/out`,
		};
		const program = proxyCreateProgram(
			ts,
			ts.createProgram,
			() => [createLanguagePlugin(header, preventLeadingOffset)],
		)({
			rootNames: [`${root}/lib.d.ts`, `${root}/comp.vfile`],
			options,
			host: ts.createCompilerHost(options),
		});
		const { diagnostics, emitSkipped } = program.emit();
		expect(emitSkipped).toBe(true);
		expect(diagnostics.map(({ start, length }) => source.substr(start!, length!))).toEqual([name]);
	});
});

function getErrors(source: string, header: string) {
	const root = createRoot({ 'lib.d.ts': lib, 'comp.vfile': source, 'outside.ts': 'export const outside = 1;\n' });
	const options: ts.CompilerOptions = {
		noEmit: true,
		composite: true,
		noLib: true,
		types: [],
		configFilePath: `${root}/tsconfig.json`,
	};
	const host = ts.createIncrementalCompilerHost(options);
	const program = ts.createEmitAndSemanticDiagnosticsBuilderProgram(
		proxyCreateProgram(ts, ts.createProgram, () => [createLanguagePlugin(header, false)])({
			rootNames: [`${root}/lib.d.ts`, `${root}/comp.vfile`],
			options,
			host,
		}),
		host,
	);
	return [...program.getSemanticDiagnostics(), ...program.getDeclarationDiagnostics()].map(
		({ file, start, length, code }) => {
			expect(file!.fileName).toBe(`${root}/comp.vfile`);
			return { start, length, code };
		},
	);
}

it.each([
	['a declaration file', 'export const Base = class { private value = 1 };\n', 4094],
	['a file that is not in the project', `export { outside } from './outside';\n`, 6307],
])('reports an error about %s at the start of the source file if only the code has it', (_name, header, code) => {
	expect(getErrors('\nexport {};\n', header)).toEqual([{ start: 0, length: 0, code }]);
});

// TypeScript looks for the comment by the lines of two files, that of the program and that of the error.
it('finds the comment above an import also without a line break at the end of the file', () => {
	const statement = `export { outside } from './outside';`;
	expect(getErrors(`// @ts-nothing\n${statement}`, '')).toEqual([{ start: 39, length: 11, code: 6307 }]);
	expect(getErrors(`// @ts-ignore\n${statement}`, '')).toEqual([]);
	expect(getErrors(`${statement} // @ts-ignore\nexport {};`, header)).toEqual([{ start: 24, length: 11, code: 6307 }]);
});
