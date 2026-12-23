import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createLanguageServicePlugin } from '../lib/quickstart/createLanguageServicePlugin';
import { startSession } from './startSession';

// tsserver asks each project again which references are definitions when more than one has some.

const generatedOnly = 'const generated = 0; generated; /* not in the source */\n';

let root: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-is-definition-'))).replace(/\\/g, '/');
	fs.mkdirSync(`${root}/tests`);
	fs.writeFileSync(
		`${root}/tests/tsconfig.json`,
		JSON.stringify({ compilerOptions: { strict: true, noLib: true, types: [], module: 'esnext' }, include: ['*.ts'] }),
	);
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function createPlugin(extension: string): LanguagePlugin {
	return {
		languages: { [extension]: [`.${extension}`] },
		createVirtualCode(_fileName, languageId, snapshot) {
			if (languageId === extension) {
				const source = snapshot.getText(0, snapshot.getLength());
				return {
					id: 'root',
					languageId: 'typescript',
					text: generatedOnly + source,
					mappings: [{
						sourceOffsets: [0],
						generatedOffsets: [generatedOnly.length],
						lengths: [source.length],
						data: { verification: true, navigation: true, semantic: true },
					}],
				};
			}
		},
		typescript: {
			extraFileExtensions: [`.${extension}`],
			getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
		},
	};
}

/** What tsserver says about the references to a value, asked at its definition, at an import and in the other project. */
function getAllReferences(definition: string, usage: string, extensions: string[]) {
	const files = [definition, usage, 'tests/c.ts'].map(name => `${root}/${name}`);
	const specifier = definition.replace(/\.ts$/, '');
	fs.writeFileSync(files[0]!, `export const value = 1;\nvalue;\n`);
	fs.writeFileSync(files[1]!, `import { value } from './${specifier}';\nvalue;\n`);
	fs.writeFileSync(files[2]!, `import { value } from '../${specifier}';\nvalue;\n`);

	const { request, getErrors } = startSession(
		root,
		['*'],
		extensions.map(extension => createLanguageServicePlugin(() => ({ languagePlugins: [createPlugin(extension)] }))),
	);
	const open = (file: string) => {
		request('open', { file, fileContent: fs.readFileSync(file, 'utf8') });
		expect(getErrors(file)).toEqual([]);
	};
	const getReferences = (file: string, offset: number) =>
		request<ts.server.protocol.ReferencesResponseBody>('references', { file, line: 1, offset }).refs
			.map(({ file, start, isDefinition }) =>
				`${files.indexOf(file)}:${start.line}:${start.offset}${isDefinition ? ' definition' : ''}`
			)
			.sort();

	open(files[0]!);
	open(files[1]!);
	const inOneProject = getReferences(files[0]!, 14);
	open(files[2]!);
	return { inOneProject, inTwoProjects: files.map((file, i) => getReferences(file, i ? 10 : 14)) };
}

it.each([
	['a file of a plugin', 'a.view', 'b.view', ['view']],
	['a file of the first of two plugins', 'a.view', 'b.other', ['view', 'other']],
	['a file of the second of two plugins', 'a.view', 'b.other', ['other', 'view']],
	['a file of TypeScript', 'a.ts', 'b.view', ['view']],
])('finds the definition in %s as in one without a plugin', (_, definition, usage, extensions) => {
	const expected = getAllReferences('a.ts', 'b.ts', []);
	expect(expected.inOneProject).toEqual(['0:1:14 definition', '0:2:1', '1:1:10', '1:2:1']);
	expect(expected.inTwoProjects[0]).toEqual([...expected.inOneProject, '2:1:10', '2:2:1']);
	fs.rmSync(`${root}/a.ts`);
	fs.rmSync(`${root}/b.ts`);

	expect(getAllReferences(definition, usage, extensions)).toEqual(expected);
});
