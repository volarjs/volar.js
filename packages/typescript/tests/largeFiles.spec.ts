import { createSourceScript, type LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { proxyCreateProgram } from '../lib/node/proxyCreateProgram';
import { createLanguageServiceHost } from '../lib/protocol/createProject';
import { startSession } from './startSession';

// The code of a `.vfile` is its first line.
const languagePlugin: LanguagePlugin = {
	languages: { vfile: ['.vfile'] },
	createVirtualCode(_fileName, languageId, snapshot) {
		if (languageId === 'vfile') {
			return {
				id: 'main',
				languageId: 'typescript',
				text: snapshot.getText(0, snapshot.getLength()).split('\n', 1)[0],
				mappings: [],
			};
		}
	},
	typescript: {
		extraFileExtensions: ['.vfile'],
		getServiceScript: code => ({
			code,
			extension: '.ts',
			scriptKind: ts.ScriptKind.TS,
			preventLeadingOffset: true,
		}),
	},
};

const options: ts.CompilerOptions = {
	noLib: true,
	types: [],
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
};
const typeError = `Type 'string' is not assignable to type 'number'.`;

let root: string;
let index: string;

beforeAll(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-large-'))).replace(/\\/g, '/');
	index = `${root}/index.ts`;
	fs.writeFileSync(index, `import { value } from './large.vfile';\nexport const copy: number = value;\n`);
	fs.writeFileSync(`${root}/large.vfile`, `export const value: string = '';\n`.padEnd(4 * 1024 * 1024 + 1));
});

afterAll(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function getErrors(program: ts.Program) {
	return program.getSemanticDiagnostics(program.getSourceFile(index))
		.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
}

it('imports a plugin file of more than 4 MB in `tsc`', () => {
	const createProgram = proxyCreateProgram(ts, ts.createProgram, () => [languagePlugin]);
	const program = createProgram({ rootNames: [index], options, host: ts.createCompilerHost(options) });
	expect(getErrors(program)).toEqual([typeError]);
});

it('imports a plugin file of more than 4 MB in a language server', () => {
	const { languageServiceHost } = createLanguageServiceHost(
		ts,
		ts.sys,
		[languagePlugin],
		fileName => {
			const text = ts.sys.readFile(fileName);
			return text === undefined ? undefined : createSourceScript(
				[languagePlugin],
				{ id: fileName, fileName, snapshot: ts.ScriptSnapshot.fromString(text) },
				() => undefined,
			);
		},
		{
			getCurrentDirectory: () => root,
			getCompilationSettings: () => options,
			getProjectReferences: () => undefined,
			getScriptFileNames: () => [index],
			getProjectVersion: () => '0',
		},
	);
	expect(getErrors(ts.createLanguageService(languageServiceHost).getProgram()!)).toEqual([typeError]);
});

// tsserver gives such a file an empty text, as long as it is not open.
it.each([
	['in the project', ['*']],
	['outside the project', ['index.ts']],
])('does not import a plugin file of more than 4 MB in tsserver, %s', (_title, include) => {
	const suggestion =
		`Did you mean to set the 'moduleResolution' option to 'nodenext', or to add aliases to the 'paths' option?`;
	const { request, getErrors } = startSession(root, include, () => ({ languagePlugins: [languagePlugin] }));
	request('open', { file: index });
	expect(getErrors(index)).toEqual([
		`Cannot find module './large.vfile'. ${suggestion}`,
	]);
});
