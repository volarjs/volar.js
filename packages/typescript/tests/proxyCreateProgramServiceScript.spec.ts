import type {
	CodegenContext,
	IScriptSnapshot,
	LanguagePlugin,
	RootVirtualCode,
	VirtualCode,
} from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { queryObjects } from 'v8';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { proxyCreateProgram } from '../lib/node/proxyCreateProgram';
import type { SetupContext } from '../lib/node/serviceScripts';

class Parsed {
	constructor(public text: string) {}
}

class VfileCode implements VirtualCode {
	id = 'root';
	mappings = [];

	constructor(
		public languageId: string,
		public parsed: Parsed,
		public text: string,
		public embeddedCodes: VirtualCode[],
	) {}
}

// Generates the service script as an embedded code, beside one that only an editor reads. The root refers to what
// the plugin parsed. A class, as `createVirtualCode` may use `this`.
class VfilePlugin implements LanguagePlugin {
	generated = 0;
	typescript = {
		extraFileExtensions: ['.vfile'],
		getServiceScript(root: VirtualCode) {
			const code = root.embeddedCodes?.find(({ id }) => id === 'script');
			return code && { code, extension: '.ts', scriptKind: ts.ScriptKind.TS };
		},
	};

	languages = { vfile: ['.vfile'] };

	createVirtualCode(_fileName: string, languageId: string, snapshot: IScriptSnapshot): VirtualCode | undefined {
		if (languageId !== 'vfile') {
			return;
		}
		const parsed = new Parsed(snapshot.getText(0, snapshot.getLength()));
		this.generated++;
		const { text } = parsed;
		const mappings = [{
			sourceOffsets: [0],
			generatedOffsets: [0],
			lengths: [text.length],
			data: { verification: true },
		}];
		return new VfileCode(languageId, parsed, text, [
			{ id: 'style', languageId: 'css', text, mappings },
			{ id: 'script', languageId: 'typescript', text, mappings },
		]);
	}
}

describe('proxyCreateProgram with the code of a plugin', () => {
	let root: string;

	beforeAll(() => {
		root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-service-script-'))).replace(/\\/g, '/');
		fs.writeFileSync(`${root}/index.ts`, `import { value } from './comp.vfile';\nexport const copy: string = value;\n`);
		fs.writeFileSync(`${root}/comp.vfile`, `export const value: number = '';\n`);
	});

	afterAll(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	function setup() {
		const plugin = new VfilePlugin();
		const createProgram = proxyCreateProgram(ts, ts.createProgram, () => [plugin]);
		const build = (project: string) =>
			createProgram({
				rootNames: [`${root}/index.ts`],
				options: { noLib: true, types: [], strict: true, configFilePath: `${root}/${project}.json` },
				host: ts.createCompilerHost({}),
			});
		return { plugin, build };
	}

	const getErrors = (program: ts.Program) =>
		program.getSemanticDiagnostics().map(({ file, start, length }) =>
			`${path.basename(file!.fileName)}:${start}:${length}`
		);

	it('keeps the service script only', () => {
		const { plugin, build } = setup();
		const program = build('a');
		expect(plugin.generated).toBe(1);
		expect(queryObjects(Parsed, { format: 'count' })).toBe(0);
		expect(getErrors(program)).toEqual(['comp.vfile:13:5', 'index.ts:51:4']);
	});

	// `tsc -b` and `tsc --watch` ask with `getBindAndCheckDiagnostics`, which the declarations of TypeScript leave out.
	it.each(['getSemanticDiagnostics', 'getBindAndCheckDiagnostics'] as const)(
		'answers %s with an error that has no file',
		name => {
			fs.writeFileSync(`${root}/using.vfile`, `using value = null;\nconst wrong: string = 1;\n`);
			const program = proxyCreateProgram(ts, ts.createProgram, () => [new VfilePlugin()])({
				rootNames: [`${root}/using.vfile`],
				options: { lib: ['lib.es5.d.ts'], types: [], target: ts.ScriptTarget.ES2022 },
				host: ts.createCompilerHost({}),
			}) as ts.Program & { getBindAndCheckDiagnostics: ts.Program['getSemanticDiagnostics'] };
			const errors = program[name](program.getSourceFile(`${root}/using.vfile`))
				.map(({ file, code }) => `${file ? path.basename(file.fileName) : 'no file'}: ${code}`);
			expect(errors).toContain('no file: 2318');
			expect(errors).toContain('using.vfile: 2322');
		},
	);

	it('takes a file of a plugin as a root file', () => {
		const program = proxyCreateProgram(ts, ts.createProgram, () => [new VfilePlugin()])({
			rootNames: [`${root}/comp.vfile`],
			options: { noLib: true, types: [], strict: true },
			host: ts.createCompilerHost({}),
		});
		expect(program.getOptionsDiagnostics().map(({ messageText }) => messageText)).toEqual([]);
		expect(getErrors(program)).toEqual(['comp.vfile:13:5']);
	});

	it('keeps the errors of a TypeScript file that the code of another file was generated from', () => {
		fs.writeFileSync(`${root}/read.ts`, `export const read: string = 1;\n`);
		fs.writeFileSync(`${root}/reader.vfile`, `export {};\n`);
		const plugin = new VfilePlugin();
		const { createVirtualCode } = plugin;
		plugin.createVirtualCode = (fileName, languageId, snapshot, ctx?: CodegenContext) => {
			ctx!.getAssociatedScript(`${root}/read.ts`);
			return createVirtualCode.call(plugin, fileName, languageId, snapshot);
		};
		const program = proxyCreateProgram(ts, ts.createProgram, () => [plugin])({
			rootNames: [`${root}/reader.vfile`, `${root}/read.ts`],
			options: { noLib: true, types: [], strict: true },
			host: ts.createCompilerHost({}),
		});
		expect(getErrors(program)).toEqual(['read.ts:13:4']);
		expect(program.getSemanticDiagnostics(program.getSourceFile(`${root}/read.ts`)).length).toBe(1);
	});

	it('does not pile up what the plugin parsed until the end of the build', () => {
		for (let i = 0; i < 5; i++) {
			fs.writeFileSync(`${root}/pile${i}.vfile`, `export {};\n`);
		}
		const counts: number[] = [];
		const plugin = new VfilePlugin();
		const { createVirtualCode } = plugin;
		plugin.createVirtualCode = (fileName, languageId, snapshot) => {
			if (languageId === 'vfile') {
				counts.push(queryObjects(Parsed, { format: 'count' }));
			}
			return createVirtualCode.call(plugin, fileName, languageId, snapshot);
		};
		proxyCreateProgram(ts, ts.createProgram, () => [plugin])({
			rootNames: Array.from({ length: 5 }, (_, i) => `${root}/pile${i}.vfile`),
			options: { noLib: true, types: [] },
			host: ts.createCompilerHost({}),
		});
		expect(counts).toEqual([0, 0, 0, 0, 0]);
	});

	// as `ember-tsc` of Glint does
	it('gives the code that the plugin returned to `setup`', () => {
		const plugin = new VfilePlugin();
		let getScript!: SetupContext['getScript'];
		const program = proxyCreateProgram(ts, ts.createProgram, () => ({
			languagePlugins: [plugin],
			setup: context => getScript = context.getScript,
		}))({
			rootNames: [`${root}/index.ts`],
			options: { noLib: true, types: [], strict: true },
			host: ts.createCompilerHost({}),
		});
		expect(getErrors(program)).toEqual(['comp.vfile:13:5', 'index.ts:51:4']);
		expect(plugin.generated).toBe(1);

		const { root: code, embeddedCodes } = getScript(`${root}/comp.vfile`)!.generated!;
		expect(code).toBeInstanceOf(VfileCode);
		expect([...embeddedCodes.keys()]).toEqual(['root', 'style', 'script']);
		expect(plugin.generated).toBe(2);
	});

	// MIGRATION.md tells the authors to keep by snapshot what they read of files that are not open.
	it('has the snapshot that the code of a file was generated from, for what a plugin keeps by it', () => {
		const plugin = new VfilePlugin();
		const { createVirtualCode } = plugin;
		const errors = new WeakMap<ts.IScriptSnapshot, string[]>();
		plugin.createVirtualCode = (fileName, languageId, snapshot) => {
			errors.set(snapshot, [`error of ${path.basename(fileName)}`]);
			return createVirtualCode.call(plugin, fileName, languageId, snapshot);
		};
		let getScript!: SetupContext['getScript'];
		proxyCreateProgram(ts, ts.createProgram, () => ({
			languagePlugins: [plugin],
			setup: context => getScript = context.getScript,
		}))({
			rootNames: [`${root}/index.ts`],
			options: { noLib: true, types: [], strict: true },
			host: ts.createCompilerHost({}),
		});
		expect(errors.get(getScript(`${root}/comp.vfile`)!.snapshot)).toEqual(['error of comp.vfile']);
		expect(plugin.generated).toBe(1);
	});

	it.each([
		['with', ''],
		['without', 'nothing to check'],
	])('reports the errors that the plugin found in a file %s code for TypeScript', (_title, text) => {
		fs.writeFileSync(`${root}/errors.vfile`, `\n${text} !\nexport {};\n`);
		const plugin = new VfilePlugin();
		const { createVirtualCode } = plugin;
		plugin.createVirtualCode = (fileName, languageId, snapshot) => {
			const code: RootVirtualCode = createVirtualCode.call(plugin, fileName, languageId, snapshot)!;
			const start = snapshot.getText(0, snapshot.getLength()).indexOf('!');
			code.diagnostics = [{ messageText: 'Unexpected !', start, length: 1, code: 123 }];
			if (text) {
				code.embeddedCodes = [];
			}
			else {
				code.embeddedCodes!.forEach(code => code.mappings = []);
			}
			return code;
		};
		const program = proxyCreateProgram(ts, ts.createProgram, () => [plugin])({
			rootNames: [`${root}/errors.vfile`],
			options: { noLib: true, types: [], strict: true, allowNonTsExtensions: true },
			host: ts.createCompilerHost({}),
		});
		const line = text.length + 2;
		const isReported = (diagnostics: readonly ts.Diagnostic[]) =>
			ts.formatDiagnostics(diagnostics, {
				getCanonicalFileName: name => name,
				getCurrentDirectory: () => root,
				getNewLine: () => '\n',
			}).split('\n').includes(`errors.vfile(2,${line}): error TS123: Unexpected !`);
		expect(isReported(program.getSyntacticDiagnostics())).toBe(true);
		expect(isReported(program.getSyntacticDiagnostics(program.getSourceFile(`${root}/errors.vfile`)))).toBe(true);
		expect(isReported(program.getSemanticDiagnostics())).toBe(false);
		expect(plugin.generated).toBe(1);
	});

	it('generates a file once for the projects with the same plugin', () => {
		const { plugin, build } = setup();
		const programs = ['a', 'b'].map(build);

		expect(plugin.generated).toBe(1);
		for (const program of programs) {
			expect(getErrors(program)).toEqual(['comp.vfile:13:5', 'index.ts:51:4']);
		}
	});
});
