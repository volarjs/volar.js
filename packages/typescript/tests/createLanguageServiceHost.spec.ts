import {
	createScriptReader,
	FileMap,
	type LanguagePlugin,
	type SourceScript,
	type VirtualCode,
} from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLanguageServiceHost } from '../lib/protocol/createProject';

// The code of a `.vfile` is its first line; the others are a style.
const languagePlugin: LanguagePlugin = {
	languages: { vfile: ['.vfile'] },
	createVirtualCode(_fileName, languageId, snapshot): VirtualCode | undefined {
		if (languageId !== 'vfile') {
			return;
		}
		const [script, ...style] = snapshot.getText(0, snapshot.getLength()).split('\n');
		const code = (id: string, languageId: string, text: string) => ({
			id,
			languageId,
			snapshot: getSnapshot(text),
			mappings: [],
		});
		return {
			...code('script', 'typescript', script),
			embeddedCodes: [code('style', 'css', style.join('\n'))],
		};
	},
	typescript: {
		extraFileExtensions: ['.vfile'],
		getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
	},
};

// As a plugin that keeps the code whose text did not change.
const snapshots = new Map<string, ts.IScriptSnapshot>();
function getSnapshot(text: string) {
	let snapshot = snapshots.get(text);
	if (!snapshot) {
		snapshots.set(text, snapshot = ts.ScriptSnapshot.fromString(text));
	}
	return snapshot;
}

let root: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-project-'))).replace(/\\/g, '/');
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function write(fileName: string, text: string) {
	fs.mkdirSync(path.dirname(`${root}/${fileName}`), { recursive: true });
	fs.writeFileSync(`${root}/${fileName}`, text);
}

// The language service of a project, as a language server creates it.
function createProject(
	fileNames: string[],
	projectReferences?: ts.ProjectReference[],
	extraMethods?: { useSourceOfProjectReferenceRedirect(): boolean },
) {
	let projectVersion = 0;
	const getScript = createScriptReader<string>(
		[languagePlugin],
		fileName => {
			const text = ts.sys.readFile(fileName);
			return text === undefined ? undefined : { id: fileName, fileName, snapshot: getSnapshot(text) };
		},
		fileName => fileName,
		new FileMap<SourceScript<string>>(ts.sys.useCaseSensitiveFileNames),
	);
	const { languageServiceHost } = createLanguageServiceHost(ts, ts.sys, [languagePlugin], getScript, {
		getCurrentDirectory: () => root,
		getCompilationSettings: () => ({
			noLib: true,
			types: [],
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			module: ts.ModuleKind.ESNext,
		}),
		getProjectReferences: () => projectReferences,
		getScriptFileNames: () => fileNames.map(fileName => `${root}/${fileName}`),
		getProjectVersion: () => String(projectVersion),
	});
	const languageService = ts.createLanguageService(Object.assign(languageServiceHost, extraMethods));
	return {
		update(files: Record<string, string>) {
			for (const fileName in files) {
				write(fileName, files[fileName]);
			}
			projectVersion++;
		},
		getProgram: () => languageService.getProgram()!,
		getErrors: (fileName: string) =>
			languageService.getSemanticDiagnostics(`${root}/${fileName}`)
				.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n')),
	};
}

describe('the version of a project', () => {
	it('changes when a TypeScript file changes together with code that is not TypeScript', () => {
		write('index.ts', 'const value: 1 = 1;');
		write('comp.vfile', 'export {};\na {}');
		const { update, getErrors } = createProject(['index.ts', 'comp.vfile']);
		expect(getErrors('index.ts')).toEqual([]);
		update({ 'index.ts': 'const value: 1 = 2;', 'comp.vfile': 'export {};\nb {}' });
		expect(getErrors('index.ts')).toEqual([`Type '2' is not assignable to type '1'.`]);
	});

	it('keeps the program when only code changes that is not TypeScript', () => {
		write('comp.vfile', 'export {};\na {}');
		const { update, getProgram } = createProject(['comp.vfile']);
		const program = getProgram();
		update({ 'comp.vfile': 'export {};\nb {}' });
		expect(getProgram() === program).toBe(true);
		update({ 'comp.vfile': 'export default 1;\nb {}' });
		expect(getProgram() === program).toBe(false);
	});
});

describe('a referenced project with files of a plugin', () => {
	beforeEach(() => {
		write('lib/comp.vfile', 'export const value: 1 = 1;');
		write('index.ts', `import { value } from './lib/comp.vfile';\nconst wrong: 2 = value;`);
	});

	it.each([
		['to its declaration files', { outDir: 'dist' }, undefined],
		// As `typescript-auto-import-cache` has it. Without `outDir`, a file of the plugin was its own output.
		['from its declaration files to the source files', {}, { useSourceOfProjectReferenceRedirect: () => true }],
	])('takes them as they are when TypeScript redirects %s', (_title, options, extraMethods) => {
		write('lib/tsconfig.json', JSON.stringify({ compilerOptions: { composite: true, ...options }, include: ['*'] }));
		const { update, getProgram, getErrors } = createProject(['index.ts'], [{ path: `${root}/lib` }], extraMethods);
		expect(getErrors('index.ts')).toEqual([`Type '1' is not assignable to type '2'.`]);

		const program = getProgram();
		update({});
		expect(getProgram() === program).toBe(true);
	});
});
