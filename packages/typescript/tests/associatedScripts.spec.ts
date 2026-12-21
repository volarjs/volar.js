import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSession } from './startSession';

// Generates the code of a `.ts` file from the `.tpl` file of the same name too.
const languagePlugin: LanguagePlugin<string> = {
	getLanguageId: fileName => fileName.endsWith('.tpl') ? 'template' : undefined,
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
				snapshot: ts.ScriptSnapshot.fromString(text + templateText),
				mappings: createMappings(0, text.length),
				associatedScriptMappings: new Map([[template.id, createMappings(text.length, templateText.length)]]),
			};
		}
	},
	typescript: {
		extraFileExtensions: [{ extension: 'tpl', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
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
});
