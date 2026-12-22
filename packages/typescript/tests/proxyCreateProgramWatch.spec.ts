import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { setFlagsFromString } from 'v8';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInNewContext } from 'vm';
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

const plugin: LanguagePlugin = {
	languages: { vfile: ['.vfile'] },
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
		extraFileExtensions: ['.vfile'],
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

	// Generates `export const flavor = …` from the text of the file that the text of a plugin file names.
	const flavorPlugin: LanguagePlugin = {
		...plugin,
		createVirtualCode(fileName, languageId, snapshot, ctx) {
			const code = plugin.createVirtualCode!(fileName, languageId, snapshot, ctx);
			const name = snapshot.getText(0, snapshot.getLength());
			const flavor = code && ctx.getAssociatedScript(path.posix.join(path.posix.dirname(fileName), name))?.snapshot;
			return code && {
				...code,
				snapshot: ts.ScriptSnapshot.fromString(
					`export const flavor = '${flavor?.getText(0, flavor.getLength()) ?? 'none'}' as const;\n`,
				),
			};
		},
	};

	function writeFlavorProject(name: string) {
		const dir = `${root}/${name}`;
		fs.mkdirSync(dir);
		fs.writeFileSync(`${dir}/lib.d.ts`, lib);
		fs.writeFileSync(`${dir}/other.ts`, '');
		fs.writeFileSync(`${dir}/index.ts`, `import { flavor } from './comp.vfile';\nexport const check: 'b' = flavor;\n`);
		fs.writeFileSync(`${dir}/comp.vfile`, 'flavor.txt');
		fs.writeFileSync(
			`${dir}/tsconfig.json`,
			JSON.stringify({
				compilerOptions: { noLib: true, noEmit: true, incremental: true, tsBuildInfoFile: 'tsbuildinfo' },
				files: ['index.ts', 'other.ts', 'lib.d.ts'],
			}),
		);
		return dir;
	}

	it('generates a plugin file again after a file changes that its plugin asked for', () => {
		const dir = writeFlavorProject('associated');
		const watch = startWatch(() => [flavorPlugin], `${dir}/tsconfig.json`);
		// TypeScript does not watch the file, which is not in the program: it is read again with the next program.
		const updateFlavor = (flavor: string, edit: number) => {
			fs.writeFileSync(`${dir}/flavor.txt`, flavor);
			watch.edit('associated/other.ts', `export const edit = ${edit};\n`);
		};
		try {
			expect(watch.takeReported()).toEqual([`Type '"none"' is not assignable to type '"b"'.`]);

			updateFlavor('a', 1);
			expect(watch.takeReported()).toEqual([`Type '"a"' is not assignable to type '"b"'.`]);

			updateFlavor('b', 2);
			expect(watch.takeReported()).toEqual([]);

			const parsed = watch.getSourceFile('associated/comp.vfile');
			updateFlavor('b', 3);
			expect(watch.getSourceFile('associated/comp.vfile')).toBe(parsed);
		}
		finally {
			watch.close();
		}
	});

	it('checks a plugin file again in the next incremental build after a file changed that its plugin asked for', () => {
		const dir = writeFlavorProject('associated-incremental');
		// each as in a process of its own
		const build = () => {
			const { fileNames, options } = ts.getParsedCommandLineOfConfigFile(`${dir}/tsconfig.json`, {}, {
				...ts.sys,
				onUnRecoverableConfigFileDiagnostic: () => {},
			})!;
			const host = ts.createIncrementalCompilerHost(options);
			const createProgram = proxyCreateProgram(ts, ts.createProgram, () => [flavorPlugin]);
			const program = ts.createEmitAndSemanticDiagnosticsBuilderProgram(
				createProgram({ rootNames: fileNames, options, host }),
				host,
				ts.readBuilderProgram(options, host),
			);
			const checked: string[] = [];
			const errors: string[] = [];
			for (
				let next;
				next = program.getSemanticDiagnosticsOfNextAffectedFile(
					undefined,
					file => (checked.push(path.basename(file.fileName)), false),
				);
			) {
				errors.push(...next.result.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n')));
			}
			program.emit();
			return { checked, errors };
		};
		fs.writeFileSync(`${dir}/flavor.txt`, 'b');
		expect(build().errors).toEqual([]);
		expect(build().checked).toEqual([]);

		fs.writeFileSync(`${dir}/flavor.txt`, 'a');
		expect(build().errors).toEqual([`Type '"a"' is not assignable to type '"b"'.`]);
	});

	// Bundler plugins that emit declarations watch for hours, while files are added and removed.
	it('keeps nothing of a plugin file that left the program', async () => {
		const index = fs.readFileSync(`${root}/index.ts`, 'utf8');
		const snapshots = new Map<string, WeakRef<ts.IScriptSnapshot>>();
		const mappings = new Map<string, WeakRef<object>>();
		const watch = startWatch(() => [{
			...plugin,
			createVirtualCode(fileName, languageId, snapshot, ctx) {
				if (languageId === 'vfile') {
					ctx.getAssociatedScript(`${fileName}.json`);
					const code = plugin.createVirtualCode!(fileName, languageId, snapshot, ctx)!;
					code.mappings = [];
					snapshots.set(path.basename(fileName), new WeakRef(snapshot));
					mappings.set(path.basename(fileName), new WeakRef(code.mappings));
					return code;
				}
			},
		}]);
		setFlagsFromString('--expose-gc');
		const getKept = async () => {
			// A `WeakRef` keeps its target until the job that made or read it is over.
			await new Promise(resolve => setTimeout(resolve));
			runInNewContext('gc')();
			return [snapshots, mappings].map(refs => [...refs].filter(([, ref]) => ref.deref()).map(([name]) => name));
		};
		try {
			fs.writeFileSync(`${root}/removed.vfile`, 'another plugin file\n');
			watch.edit('index.ts', `${index}import './removed.vfile';\n`);
			expect(await getKept()).toEqual([['comp.vfile', 'removed.vfile'], ['comp.vfile', 'removed.vfile']]);

			watch.edit('index.ts', index);
			// TypeScript has the program before too, until the next one is created.
			watch.edit('index.ts', `${index}export {};\n`);
			expect(await getKept()).toEqual([['comp.vfile'], ['comp.vfile']]);

			watch.edit('index.ts', `${index}import './removed.vfile';\n`);
			expect(watch.getText('removed.vfile')).toBe(generatedCode);
		}
		finally {
			watch.close();
			fs.writeFileSync(`${root}/index.ts`, index);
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

	// After its config file changes, a project is built with a new language. The old one is kept until then, as the
	// program built before still maps through it.
	it('keeps no language of a changed config file once the new program is created', async () => {
		const dir = `${root}/released`;
		fs.mkdirSync(dir);
		fs.writeFileSync(`${dir}/lib.d.ts`, lib);
		fs.writeFileSync(`${dir}/index.ts`, `import { value } from './comp.vfile';\nexport const copy = value;\n`);
		fs.writeFileSync(`${dir}/comp.vfile`, `export const value: number = 'text';\n`);
		const config = (strict: boolean) =>
			JSON.stringify({ compilerOptions: { noLib: true, noEmit: true, strict }, files: ['index.ts', 'lib.d.ts'] });
		fs.writeFileSync(`${dir}/tsconfig.json`, config(false));
		const languagePlugins: WeakRef<LanguagePlugin>[] = [];
		const watch = startWatch(() => {
			const languagePlugin: LanguagePlugin = {
				...plugin,
				createVirtualCode: (_fileName, languageId, snapshot) =>
					languageId === 'vfile'
						? {
							id: 'main',
							languageId: 'typescript',
							snapshot,
							mappings: [{
								sourceOffsets: [0],
								generatedOffsets: [0],
								lengths: [snapshot.getLength()],
								data: { verification: true },
							}],
						}
						: undefined,
			};
			languagePlugins.push(new WeakRef(languagePlugin));
			return [languagePlugin];
		}, `${dir}/tsconfig.json`);
		setFlagsFromString('--expose-gc');
		const getUsedPlugins = async () => {
			// A `WeakRef` keeps its target until the job that made or read it is over.
			await new Promise(resolve => setTimeout(resolve));
			runInNewContext('gc')();
			return languagePlugins.map(plugin => !!plugin.deref());
		};
		try {
			expect(watch.takeReported()).toEqual([`Type 'string' is not assignable to type 'number'.`]);
			expect(await getUsedPlugins()).toEqual([true]);

			watch.edit('released/tsconfig.json', config(true));

			expect(watch.takeReported()).toEqual([`Type 'string' is not assignable to type 'number'.`]);
			expect(await getUsedPlugins()).toEqual([false, true]);
		}
		finally {
			watch.close();
		}
	});
});
