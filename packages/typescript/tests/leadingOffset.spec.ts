import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServiceScripts } from '../lib/node/serviceScripts';
import { toSourceOffset, transformTextSpan } from '../lib/node/transform';
import { startSession } from './startSession';

const data = { verification: true, completion: true, navigation: true, semantic: true, structure: true, format: true };

// Generates a file as it is, or after a line that has no mapping. `mapsStart` says that the start of the code is that of the file.
function createLanguagePlugin(header: string, preventLeadingOffset: boolean, mapsStart = false): LanguagePlugin {
	return {
		languages: { typescript: ['.ts'] },
		createVirtualCode: (_fileName, languageId, snapshot) => ({
			id: 'root',
			languageId,
			text: header + snapshot.getText(0, snapshot.getLength()),
			mappings: [
				{ sourceOffsets: [0], generatedOffsets: [header.length], lengths: [snapshot.getLength()], data },
				...mapsStart ? [{ sourceOffsets: [0], generatedOffsets: [0], lengths: [0], data }] : [],
			],
		}),
		typescript: {
			extraFileExtensions: [],
			getServiceScript: code => ({
				code,
				extension: '.ts',
				scriptKind: ts.ScriptKind.TS,
				preventLeadingOffset,
			}),
		},
	};
}

describe('an edit at the start of the file', () => {
	let root: string;

	beforeEach(() => {
		root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-leading-'))).replace(/\\/g, '/');
		fs.writeFileSync(`${root}/value.ts`, 'export const value = 1;\n');
		fs.writeFileSync(`${root}/main.ts`, 'value;\n');
	});

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	it.each([
		['with blank text in front of the code', '', false],
		['without', '', true],
		['with blank text and code of the plugin', 'declare function macro(): void;\n', false],
		['with code of the plugin', 'declare function macro(): void;\n', true],
	])('adds the first import, %s', (_title, header, preventLeadingOffset) => {
		const { request } = startSession(root, ['*'], () => ({
			languagePlugins: [createLanguagePlugin(header, preventLeadingOffset, !!header)],
		}));
		const file = `${root}/main.ts`;
		request('configure', { formatOptions: { newLineCharacter: '\n' } });
		request('open', { file });

		const fixes = request<ts.server.protocol.CodeFixAction[]>('getCodeFixes', {
			file,
			startLine: 1,
			startOffset: 1,
			endLine: 1,
			endOffset: 6,
			errorCodes: [2304],
		});
		const [{ codeActions }] = request<ts.server.protocol.CompletionEntryDetails[]>('completionEntryDetails', {
			file,
			line: 1,
			offset: 6,
			entryNames: [{ name: 'value', source: './value', data: { exportName: 'value', fileName: `${root}/value.ts` } }],
		});
		const start = { line: 1, offset: 1 };
		const changes = [{
			fileName: file,
			textChanges: [{ start, end: start, newText: `import { value } from "./value";\n\n` }],
		}];
		expect(fixes.map(({ changes }) => changes)).toEqual([changes]);
		expect(codeActions?.map(({ changes }) => changes)).toEqual([changes]);
		// The first character is still in the code of the file.
		expect(request<ts.server.protocol.SelectionRange[]>('selectionRange', { file, locations: [start] })[0].textSpan)
			.toEqual({ start, end: { line: 1, offset: 6 } });
	});
});

describe.each([
	['with a mapping at its start', '', 0],
	['without', '/**/\n', undefined],
])('a position in the blank text in front of the code, %s', (_title, header, inPadding) => {
	const text = 'const a = 1;\n';
	const fileName = '/a.ts';
	const snapshot = ts.ScriptSnapshot.fromString(text);

	it('is the start of the code', () => {
		const { getServiceScript } = createServiceScripts(
			[createLanguagePlugin(header, false)],
			name => name === fileName ? snapshot : undefined,
			true,
		);
		const [serviceScript, targetScript] = getServiceScript(fileName);
		const codeStart = text.length;
		const sourceStart = codeStart + header.length;
		const toOffset = (position: number) =>
			toSourceOffset(undefined, serviceScript!, targetScript!, position, () => true);
		const toSpan = (start: number, end: number) =>
			transformTextSpan(undefined, serviceScript!, targetScript!, { start, length: end - start }, false, () => true)
				?.[1];

		for (const position of [0, 1, codeStart - 1, codeStart]) {
			expect(toOffset(position)?.[1]).toBe(inPadding);
			expect(toSpan(position, position)).toEqual(inPadding === undefined ? undefined : { start: 0, length: 0 });
			expect(toSpan(position, sourceStart + 5)).toEqual(inPadding === undefined ? undefined : { start: 0, length: 5 });
		}
		expect(toOffset(sourceStart)?.[1]).toBe(0);
		expect(toSpan(sourceStart, sourceStart + 5)).toEqual({ start: 0, length: 5 });
	});
});
