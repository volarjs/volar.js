import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { proxyCreateProgram } from '../lib/node/proxyCreateProgram';

const generatedCode = 'export const transformed = true;\n';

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

	function watchIndex(languagePlugin: LanguagePlugin<string>) {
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
		const createProgram = proxyCreateProgram(ts, ts.createProgram, () => [languagePlugin]);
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
		const host = ts.createWatchCompilerHost(
			[`${root}/index.ts`],
			{ noLib: true, types: [], noEmit: true },
			system,
			createBuilderProgram,
			() => {},
			() => {},
		);
		const watch = ts.createWatchProgram(host);
		return {
			getText: (fileName: string) => watch.getProgram().getProgram().getSourceFile(`${root}/${fileName}`)?.text,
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
		const watch = watchIndex(plugin);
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
		const watch = watchIndex({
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
		});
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
});
