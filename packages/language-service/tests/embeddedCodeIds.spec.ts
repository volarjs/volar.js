import type { LanguagePlugin, VirtualCode } from '@volar/language-core';
import type * as ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { URI } from 'vscode-uri';
import {
	createLanguageService,
	createSourceScript,
	decodeEmbeddedDocumentUri,
	encodeEmbeddedDocumentUri,
	type LanguageServicePlugin,
} from '../index';

const uri = URI.parse('file:///a.test');

beforeEach(() => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function snapshotOf(text: string): ts.IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

// The text of each line is the code of one embedded document, with the ID given for it.
async function getErrors(text: string, ids: string[]) {
	const languagePlugin: LanguagePlugin = {
		languages: { test: ['.test'] },
		createVirtualCode(_fileName, _languageId, snapshot): VirtualCode {
			const text = snapshot.getText(0, snapshot.getLength());
			const lines = text.split('\n');
			return {
				id: 'root',
				languageId: 'test',
				text,
				mappings: [],
				embeddedCodes: ids.map((id, i) => ({
					id,
					languageId: 'line',
					text: lines[i],
					mappings: [{
						sourceOffsets: [lines.slice(0, i).join('\n').length + (i ? 1 : 0)],
						generatedOffsets: [0],
						lengths: [lines[i].length],
						data: { verification: true },
					}],
				})),
			};
		},
	};
	const servicePlugin: LanguageServicePlugin = {
		capabilities: { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } },
		create: () => ({
			provideDiagnostics(document) {
				const start = document.getText().indexOf('!');
				if (document.languageId === 'line' && start >= 0) {
					return [{
						message: document.getText(),
						range: { start: document.positionAt(start), end: document.positionAt(start + 1) },
					}];
				}
			},
		}),
	};
	const script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
	const { getDiagnostics } = createLanguageService(() => script, [servicePlugin], { workspaceFolders: [] }, {});
	const errors = await getDiagnostics(uri);
	await getDiagnostics(uri);
	return errors.map(({ message, range: { start } }) => `${start.line}:${start.character} ${message}`);
}

it('takes any ID, also one with capitals', async () => {
	const ids = ['aBc', 'abc', 'A/B%2f c'];
	expect(await getErrors('1!\n22!\n333!', ids)).toEqual(['0:1 1!', '1:2 22!', '2:3 333!']);
	expect(console.error).not.toHaveBeenCalled();
	// as after a round trip to the client
	const decoded = ids.map(id => decodeEmbeddedDocumentUri(URI.parse(encodeEmbeddedDocumentUri(uri, id).toString()))!);
	expect(decoded.map(([uri, id]) => [uri.toString(), id])).toEqual(ids.map(id => [uri.toString(), id]));
});

it('leaves out a code with the ID of another one of the file, and says so once', async () => {
	expect(await getErrors('ok\n22!\n333!', ['style', 'style', 'script'])).toEqual(['2:3 333!']);
	expect(vi.mocked(console.error).mock.calls).toEqual([
		[expect.stringMatching(/file:\/\/\/a\.test.*"style"/)],
	]);
});
