import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSession } from './startSession';

// Generates the code of a `.ts` file from the `.tpl` file of the same name too.
const languagePlugin: LanguagePlugin = {
	languages: { template: ['.tpl'], typescript: ['.ts'] },
	isAssociatedFileOnly: (_fileName, languageId) => languageId === 'template',
	createVirtualCode(fileName, languageId, snapshot, { getAssociatedScript }) {
		const template = languageId === 'typescript' && !fileName.endsWith('.d.ts')
			? getAssociatedScript(fileName.replace(/\.ts$/, '.tpl'))
			: undefined;
		if (template) {
			const text = snapshot.getText(0, snapshot.getLength());
			const templateText = template.snapshot.getText(0, template.snapshot.getLength());
			const createMappings = (generatedOffset: number, length: number) => [
				{ sourceOffsets: [0], generatedOffsets: [generatedOffset], lengths: [length], data: { verification: true } },
			];
			return {
				id: 'main',
				languageId: 'typescript',
				text: text + templateText,
				mappings: createMappings(0, text.length),
				associatedScriptMappings: new Map([[template.fileName, createMappings(text.length, templateText.length)]]),
			};
		}
	},
	typescript: {
		extraFileExtensions: ['.tpl'],
		getServiceScript: code => ({
			code,
			extension: '.ts',
			scriptKind: ts.ScriptKind.TS,
			preventLeadingOffset: true,
		}),
	},
};

let root: string;
let index: string;
let template: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-associated-'))).replace(/\\/g, '/');
	index = `${root}/index.ts`;
	template = `${root}/index.tpl`;
	fs.writeFileSync(index, 'const x: Value = 1;\n');
	fs.writeFileSync(template, 'type Value = number;');
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe.each([
	['in the project', ['*']],
	['outside the project', ['index.ts']],
])('a file associated with another one, %s', (_title, include) => {
	const error = `Type 'number' is not assignable to type 'string'.`;

	it('updates the errors of the file generated from it when only it is edited', () => {
		const { request, getErrors } = startSession(root, include, () => ({ languagePlugins: [languagePlugin] }));
		request('open', { file: index });
		expect(getErrors(index)).toEqual([]);
		request('open', { file: template });
		expect(getErrors(index)).toEqual([]);

		request('change', { file: template, line: 1, offset: 14, endLine: 1, endOffset: 20, insertString: 'string' });
		expect(getErrors(index)).toEqual([error]);
		request('change', { file: template, line: 1, offset: 14, endLine: 1, endOffset: 20, insertString: 'number' });
		expect(getErrors(index)).toEqual([]);
	});

	it('updates the errors of the file generated from it when only it changes on disk', () => {
		const { request, getErrors, changeOnDisk } = startSession(
			root,
			include,
			() => ({ languagePlugins: [languagePlugin] }),
		);
		request('open', { file: index });
		expect(getErrors(index)).toEqual([]);

		// what an editor asks for the errors of its open files again on
		expect(changeOnDisk(template, 'type Value = string;')).toContain('projectsUpdatedInBackground');
		expect(getErrors(index)).toEqual([error]);
	});

	// tsserver gives no text of it, and throws when the project does not have it.
	it('takes one of more than 4 MB as missing', () => {
		fs.writeFileSync(template, 'type Value = number;'.padEnd(4 * 1024 * 1024 + 1));
		const { request, getErrors } = startSession(root, include, () => ({ languagePlugins: [languagePlugin] }));
		request('open', { file: index });
		expect(getErrors(index)).toEqual([`Cannot find name 'Value'.`]);
	});
});

it('updates the errors of a file when the one that it is generated from is created', () => {
	const other = `${root}/other.ts`;
	fs.writeFileSync(other, 'export {};');
	fs.rmSync(template);
	const { request, getErrors } = startSession(
		root,
		['index.ts', 'other.ts'],
		() => ({ languagePlugins: [languagePlugin] }),
	);
	request('open', { file: index });
	request('open', { file: other });
	expect(getErrors(index)).toEqual([`Cannot find name 'Value'.`]);

	// No file of the project is changed by this: TypeScript asks for the files again after the next edit.
	fs.writeFileSync(template, 'type Value = number;');
	request('change', { file: other, line: 1, offset: 1, endLine: 1, endOffset: 1, insertString: ' ' });
	expect(getErrors(index)).toEqual([]);
});
