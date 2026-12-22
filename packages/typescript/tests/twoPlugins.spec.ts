import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAsyncLanguageServicePlugin } from '../lib/quickstart/createAsyncLanguageServicePlugin';
import { createLanguageServicePlugin } from '../lib/quickstart/createLanguageServicePlugin';
import type { createPluginCallbackReturnValue } from '../lib/quickstart/languageServicePluginCommon';
import { startSession } from './startSession';

// Two plugins that load one copy of `@volar/typescript`, as with hoisted dependencies.

let root: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-two-plugins-'))).replace(/\\/g, '/');
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe('two plugins of one project that share a copy of this package', () => {
	const files = ['main.ts', 'x.aaa', 'y.bbb'];
	const errors = {
		'x.aaa': [`wrong: Property 'inB' is missing in type '{}' but required in type 'B'. (y.bbb inB)`],
		'y.bbb': [`wrong: Property 'inA' is missing in type '{}' but required in type 'A'. (x.aaa inA)`],
		'main.ts': [
			`a: Type '"a"' is not assignable to type '0'.`,
			`b: Type '"b"' is not assignable to type '0'.`,
		],
	};

	beforeEach(() =>
		write({
			'x.aaa': `import type { B } from './y.bbb';\nexport interface A { inA: 1 }\nconst wrong: B = {};\n`,
			'y.bbb': `import type { A } from './x.aaa';\nexport interface B { inB: 1 }\nconst wrong: A = {};\n`,
			'main.ts': `import { a } from './x.aaa';\nimport { b } from './y.bbb';\nconst both: [0, 0] = [a, b];\n`,
		})
	);

	it.each([
		['both sync', createPlugin, createPlugin],
		['the first async', createAsyncPlugin, createPlugin],
		['the second async', createPlugin, createAsyncPlugin],
		['both async', createAsyncPlugin, createAsyncPlugin],
	])('generates the code of the files of each: %s', async (_title, createFirst, createSecond) => {
		const { open, insertLine, getErrors, reloadProject } = start(['main.ts'], [
			createFirst('a', 'aaa'),
			createSecond('b', 'bbb'),
		]);
		files.forEach(open);
		files.forEach(getErrors);
		await wait();
		const getAllErrors = () => Object.fromEntries(files.map(file => [file, getErrors(file)]));
		expect(getAllErrors()).toEqual(errors);

		insertLine('x.aaa', '// edited');
		insertLine('y.bbb', '// edited');
		expect(getAllErrors()).toEqual(errors);

		reloadProject();
		await wait();
		expect(getAllErrors()).toEqual(errors);

		insertLine('x.aaa', 'const added: 0 = 1;');
		insertLine('y.bbb', 'const added: 0 = 2;');
		expect(getAllErrors()).toEqual({
			...errors,
			'x.aaa': [`added: Type '1' is not assignable to type '0'.`, ...errors['x.aaa']],
			'y.bbb': [`added: Type '2' is not assignable to type '0'.`, ...errors['y.bbb']],
		});
	});

	it('finds the files of the first when it is ready after the second generated code that imports them', async () => {
		const { open, getErrors } = start(['*'], [createAsyncPlugin('a', 'aaa'), createPlugin('b', 'bbb')]);
		open('y.bbb');
		getErrors('y.bbb');
		await wait();
		expect(getErrors('y.bbb')).toEqual(errors['y.bbb']);
		// Closed: TypeScript read it before too.
		expect(getErrors('main.ts')).toEqual(errors['main.ts']);
	});

	it('takes the files of both into the project that nothing imports', () => {
		write({ 'main.ts': '' });
		const { open, getProjectFiles } = start(['*'], [createPlugin('a', 'aaa'), createPlugin('b', 'bbb')]);
		open('main.ts');
		expect(getProjectFiles()).toEqual(['main.ts', 'x.aaa', 'y.bbb']);
	});
});

it('has the code of the first of two plugins for a file that both take', async () => {
	write({
		'x.aaa': 'const wrong: 0 = 1;\n',
		'main.ts': `import { first } from './x.aaa';\nimport { second } from './x.aaa';\n`,
	});
	for (const createSecond of [createPlugin, createAsyncPlugin]) {
		const { open, insertLine, getErrors, reloadProject } = start(['main.ts'], [
			createPlugin('first', 'aaa'),
			createSecond('second', 'aaa'),
		]);
		open('main.ts');
		open('x.aaa');
		await wait();
		const expectFirst = () => {
			expect(getErrors('x.aaa')).toEqual([`wrong: Type '1' is not assignable to type '0'.`]);
			expect(getErrors('main.ts')).toEqual([
				`second: Module '"./x.aaa"' has no exported member 'second'.`,
			]);
		};
		expectFirst();
		insertLine('x.aaa', '// edited');
		expectFirst();
		reloadProject();
		await wait();
		insertLine('x.aaa', '// edited');
		expectFirst();
	}
});

const wait = () => new Promise(resolve => setTimeout(resolve));

function write(files: Record<string, string>) {
	for (const fileName in files) {
		fs.writeFileSync(`${root}/${fileName}`, files[fileName]);
	}
}

// Its code is the text of the file after a line that exports a constant with the name of the plugin.
function createResult(name: string, extension: string): createPluginCallbackReturnValue {
	const header = `export const ${name}: '${name}' = '${name}';\n`;
	return {
		languagePlugins: [{
			languages: { [extension]: ['.' + extension] },
			createVirtualCode(_fileName, _languageId, snapshot) {
				const text = snapshot.getText(0, snapshot.getLength());
				return {
					id: 'main',
					languageId: 'typescript',
					snapshot: ts.ScriptSnapshot.fromString(header + text),
					mappings: [{
						sourceOffsets: [0],
						generatedOffsets: [header.length],
						lengths: [text.length],
						data: { verification: true },
					}],
				};
			},
			typescript: {
				extraFileExtensions: ['.' + extension],
				getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
			},
		}],
	};
}

function createPlugin(name: string, extension: string) {
	return createLanguageServicePlugin(() => createResult(name, extension));
}

function createAsyncPlugin(name: string, extension: string) {
	return createAsyncLanguageServicePlugin(
		['.' + extension],
		ts.ScriptKind.TS,
		async () => createResult(name, extension),
	);
}

function start(include: string[], plugins: ts.server.PluginModuleFactory[]) {
	const { request, changeOnDisk } = startSession(root, include, plugins);
	const config = `${root}/tsconfig.json`;
	const texts = new Map<string, string>();
	const getText = (file: string) => texts.get(file) ?? fs.readFileSync(`${root}/${file}`, 'utf8');
	const getWord = (file: string, { line, offset }: ts.server.protocol.Location) =>
		getText(file).split('\n')[line - 1].slice(offset - 1).match(/^\w+/)?.[0];
	return {
		open: (file: string) => request('open', { file: `${root}/${file}` }),
		insertLine(file: string, line: string) {
			texts.set(file, line + '\n' + getText(file));
			const start = { line: 1, offset: 1, endLine: 1, endOffset: 1 };
			request('change', { file: `${root}/${file}`, ...start, insertString: line + '\n' });
		},
		reloadProject: () => changeOnDisk(config, fs.readFileSync(config, 'utf8') + '\n'),
		// With the word that each is at.
		getErrors: (file: string) =>
			request<ts.server.protocol.Diagnostic[]>('semanticDiagnosticsSync', { file: `${root}/${file}` })
				.map(({ start, text, relatedInformation = [] }) => {
					const related = relatedInformation.map(({ span }) => {
						const relatedFile = path.basename(span!.file);
						return ` (${relatedFile} ${getWord(relatedFile, span!.start)})`;
					});
					return `${getWord(file, start)}: ${text}${related.join('')}`;
				}),
		getProjectFiles: () =>
			request<ts.server.protocol.ProjectInfo>('projectInfo', { file: `${root}/main.ts`, needFileNameList: true })
				.fileNames!.map(file => path.basename(file)).filter(file => file !== 'tsconfig.json').sort(),
	};
}
