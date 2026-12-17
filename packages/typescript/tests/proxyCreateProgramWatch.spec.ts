import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { proxyCreateProgram } from '../lib/node/proxyCreateProgram';

const generatedCode = 'export const transformed = true;\n';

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

const plugin: LanguagePlugin<string> = {
	getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
	createVirtualCode: (_fileName, languageId) =>
		languageId === 'vfile'
			? {
				id: 'main',
				languageId: 'typescript',
				snapshot: ts.ScriptSnapshot.fromString(generatedCode),
				mappings: [],
			}
			: undefined,
	typescript: {
		extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
		getServiceScript: root => ({
			code: root,
			extension: '.ts',
			scriptKind: ts.ScriptKind.TS,
			preventLeadingOffset: true,
		}),
	},
};

describe('proxyCreateProgram in watch mode', () => {
	let root: string;

	beforeAll(() => {
		root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-watch-'))).replace(/\\/g, '/');
		fs.writeFileSync(`${root}/index.ts`, `import './comp.vfile';\nexport const edit = 0;\n`);
		fs.writeFileSync(`${root}/comp.vfile`, 'source text of the plugin file\n');
	});

	afterAll(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	// Watches `index.ts`, or the project of a config file.
	function startWatch(create: Parameters<typeof proxyCreateProgram>[2], configFileName?: string) {
		const fileWatchers = new Map<string, ts.FileWatcherCallback>();
		let pendingUpdate: (() => void) | undefined;
		const system: ts.System = {
			...ts.sys,
			watchFile: (fileName, callback) => {
				fileWatchers.set(fileName, callback);
				return { close: () => fileWatchers.delete(fileName) };
			},
			watchDirectory: () => ({ close: () => {} }),
			setTimeout: (callback: () => void) => {
				pendingUpdate = callback;
				return 0;
			},
			clearTimeout: () => {
				pendingUpdate = undefined;
			},
		};
		const createProgram = proxyCreateProgram(ts, ts.createProgram, create);
		const createBuilderProgram: ts.CreateProgram<ts.EmitAndSemanticDiagnosticsBuilderProgram> = (
			rootNames,
			options,
			compilerHost,
			oldProgram,
			configFileParsingDiagnostics,
			projectReferences,
		) =>
			ts.createEmitAndSemanticDiagnosticsBuilderProgram(
				createProgram({
					rootNames: rootNames ?? [],
					options: options ?? {},
					host: compilerHost,
					oldProgram: oldProgram?.getProgram(),
					configFileParsingDiagnostics,
					projectReferences,
				}),
				compilerHost!,
				oldProgram,
				configFileParsingDiagnostics,
			);
		let reported: string[] = [];
		const reportDiagnostic = (diagnostic: ts.Diagnostic) =>
			reported.push(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
		const watch = configFileName
			? ts.createWatchProgram(
				ts.createWatchCompilerHost(configFileName, undefined, system, createBuilderProgram, reportDiagnostic, () => {}),
			)
			: ts.createWatchProgram(
				ts.createWatchCompilerHost(
					[`${root}/index.ts`],
					{ noLib: true, types: [], noEmit: true },
					system,
					createBuilderProgram,
					reportDiagnostic,
					() => {},
				),
			);
		return {
			getSourceFile: (fileName: string) => watch.getProgram().getProgram().getSourceFile(`${root}/${fileName}`),
			getText: (fileName: string) => watch.getProgram().getProgram().getSourceFile(`${root}/${fileName}`)?.text,
			// The errors reported since the last call, as `tsc --watch` reports them.
			takeReported() {
				const result = reported;
				reported = [];
				return result;
			},
			edit(fileName: string, text: string) {
				fs.writeFileSync(`${root}/${fileName}`, text);
				fileWatchers.get(`${root}/${fileName}`)!(`${root}/${fileName}`, ts.FileWatcherEventKind.Changed);
				expect(pendingUpdate).toBeDefined();
				pendingUpdate!();
			},
			close: () => watch.close(),
		};
	}

	it('keeps plugin files transformed after an incremental edit', () => {
		const watch = startWatch(() => [plugin]);
		try {
			expect(watch.getText('comp.vfile')).toBe(generatedCode);

			watch.edit('index.ts', `import './comp.vfile';\nexport const edit = 1;\n`);

			expect(watch.getText('index.ts')).toContain('edit = 1');
			expect(watch.getText('comp.vfile')).toBe(generatedCode);
		}
		finally {
			watch.close();
		}
	});

	// A plugin file keeps the code generated for it as long as its text is the same.
	it('generates the code of a plugin file again after it is edited', () => {
		const watch = startWatch(() => [{
			...plugin,
			createVirtualCode: (_fileName, languageId, snapshot) =>
				languageId === 'vfile'
					? {
						id: 'main',
						languageId: 'typescript',
						snapshot: ts.ScriptSnapshot.fromString(
							`export const source = ${JSON.stringify(snapshot.getText(0, snapshot.getLength()))};\n`,
						),
						mappings: [],
					}
					: undefined,
		}]);
		const source = fs.readFileSync(`${root}/comp.vfile`, 'utf8');
		try {
			expect(watch.getText('comp.vfile')).toBe(`export const source = ${JSON.stringify(source)};\n`);

			const edited = source.replace('source', 'edited');
			watch.edit('comp.vfile', edited);

			expect(watch.getText('comp.vfile')).toBe(`export const source = ${JSON.stringify(edited)};\n`);
		}
		finally {
			watch.close();
			fs.writeFileSync(`${root}/comp.vfile`, source);
		}
	});

	// The language of a project is created with the plugin options in its config file. After those options change,
	// the code generated with the old ones must not stay, also when the compiler options stay the same.
	it('generates plugin files again after their plugin options change', () => {
		const dir = `${root}/plugin-options`;
		fs.mkdirSync(dir);
		fs.writeFileSync(`${dir}/lib.d.ts`, lib);
		fs.writeFileSync(`${dir}/index.ts`, `import { flavor } from './comp.vfile';\nexport const check: 'b' = flavor;\n`);
		fs.writeFileSync(`${dir}/comp.vfile`, 'plugin file\n');
		// `allowArbitraryExtensions`, which proxyCreateProgram sets for plugin files, is set here as well, so that the
		// compiler options of the changed config file are the same as before.
		const config = (flavor: string, strict: boolean, noUnusedLocals = false) =>
			JSON.stringify({
				compilerOptions: { noLib: true, noEmit: true, allowArbitraryExtensions: true, strict, noUnusedLocals },
				files: ['index.ts', 'lib.d.ts'],
				pluginOptions: { flavor },
			});
		fs.writeFileSync(`${dir}/tsconfig.json`, config('a', false));
		const watch = startWatch((_ts, options) => {
			const { flavor } = JSON.parse(fs.readFileSync(`${options.options.configFilePath}`, 'utf8')).pluginOptions;
			return [{
				...plugin,
				createVirtualCode: (_fileName, languageId) =>
					languageId === 'vfile'
						? {
							id: 'main',
							languageId: 'typescript',
							snapshot: ts.ScriptSnapshot.fromString(`export const flavor = '${flavor}' as const;\n`),
							mappings: [],
						}
						: undefined,
				typescript: {
					...plugin.typescript!,
					// The code follows blank text as long as the source file, which is filled in with that text.
					getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
				},
			}];
		}, `${dir}/tsconfig.json`);
		try {
			expect(watch.takeReported()).toContain(`Type '"a"' is not assignable to type '"b"'.`);

			watch.edit('plugin-options/tsconfig.json', config('b', false));
			expect(watch.takeReported()).toEqual([]);

			watch.edit('plugin-options/tsconfig.json', config('b', true));
			expect(watch.takeReported()).toEqual([]);

			// The code generated with the same plugin options is not parsed again.
			const parsed = watch.getSourceFile('plugin-options/comp.vfile');
			watch.edit('plugin-options/tsconfig.json', config('b', true, true));
			expect(watch.takeReported()).toEqual([]);
			expect(watch.getSourceFile('plugin-options/comp.vfile')).toBe(parsed);
		}
		finally {
			watch.close();
		}
	});

	// After its config file changes, a project is built with a new language. The program built before still maps
	// through the old language until the new program is created; then the code of the old language is disposed.
	it('disposes the code of the language of a changed config file once the new program is created', () => {
		const dir = `${root}/dispose`;
		fs.mkdirSync(dir);
		fs.writeFileSync(`${dir}/lib.d.ts`, lib);
		fs.writeFileSync(`${dir}/index.ts`, `import { value } from './comp.vfile';\nexport const copy = value;\n`);
		fs.writeFileSync(`${dir}/comp.vfile`, `export const value: number = 'text';\n`);
		const config = (strict: boolean) =>
			JSON.stringify({ compilerOptions: { noLib: true, noEmit: true, strict }, files: ['index.ts', 'lib.d.ts'] });
		fs.writeFileSync(`${dir}/tsconfig.json`, config(false));
		const events: string[] = [];
		let languages = 0;
		const watch = startWatch(() => {
			const language = ++languages;
			const disposed = new WeakSet<object>();
			return [{
				...plugin,
				createVirtualCode: (_fileName, languageId, snapshot) => {
					if (languageId !== 'vfile') {
						return;
					}
					events.push(`create ${language}`);
					const code = {
						id: 'main',
						languageId: 'typescript',
						// A program reads the code when it is created, and maps through it when it reports.
						get snapshot() {
							if (disposed.has(code)) {
								events.push(`read after dispose ${language}`);
							}
							return snapshot;
						},
						mappings: [{
							sourceOffsets: [0],
							generatedOffsets: [0],
							lengths: [snapshot.getLength()],
							data: { verification: true },
						}],
					};
					return code;
				},
				disposeVirtualCode: (_fileName, code) => {
					disposed.add(code);
					events.push(`dispose ${language}`);
				},
			}];
		}, `${dir}/tsconfig.json`);
		try {
			expect(watch.takeReported()).toEqual([`Type 'string' is not assignable to type 'number'.`]);
			expect(events).toEqual(['create 1']);

			watch.edit('dispose/tsconfig.json', config(true));

			expect(watch.takeReported()).toEqual([`Type 'string' is not assignable to type 'number'.`]);
			expect(events).toEqual(['create 1', 'create 2', 'dispose 1']);
		}
		finally {
			watch.close();
		}
	});
});
