import { createScriptReader, type IScriptSnapshot, type LanguagePlugin } from '@volar/language-core';
import { expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { createLanguageService, createUriMap, type LanguageServicePlugin } from '../index';

const uri = URI.parse('file:///a.lines');
const start = { line: 0, character: 0 };

/** Generates a code of each line that is not empty. */
const linesPlugin: LanguagePlugin = {
	languages: { lines: ['.lines'] },
	createVirtualCode(_fileName, _languageId, snapshot) {
		const text = snapshot.getText(0, snapshot.getLength());
		return {
			id: 'root',
			languageId: 'lines',
			text,
			mappings: [],
			embeddedCodes: [...text.matchAll(/.+/g)].map(({ index, 0: line }, i) => ({
				id: `line-${i}`,
				languageId: 'line',
				text: line,
				mappings: [{
					sourceOffsets: [index],
					generatedOffsets: [0],
					lengths: [line.length],
					data: { verification: true, semantic: true },
				}],
			})),
		};
	},
};

function setup(languagePlugins: LanguagePlugin[], plugins: LanguageServicePlugin[]) {
	let snapshot: IScriptSnapshot;
	const service = createLanguageService(
		createScriptReader(languagePlugins, () => ({ id: uri, fileName: uri.path, snapshot }), URI.file, createUriMap()),
		plugins,
		{ workspaceFolders: [] },
		{},
	);
	return {
		service,
		edit: (text: string) =>
			snapshot = {
				getText: (start, end) => text.slice(start, end),
				getLength: () => text.length,
				getChangeRange: () => undefined,
			},
		getMessages: async () => (await service.getDiagnostics(uri)).map(({ message }) => message),
	};
}

it('a request for diagnostics that is still busy with an earlier text gives and keeps nothing of another one', async () => {
	const waiting = new Map<string, () => void>();
	const { edit, getMessages } = setup(
		[],
		[false, true].map(interFileDependencies => ({
			capabilities: { diagnosticProvider: { interFileDependencies, workspaceDiagnostics: false } },
			create: () => ({
				async provideDiagnostics(document) {
					const message = `${interFileDependencies ? 'types' : 'syntax'} of ${document.getText()}`;
					await new Promise<void>(resolve => waiting.set(message, resolve));
					return [{ message, range: { start, end: start } }];
				},
			}),
		})),
	);
	const goOn = async (message: string) => {
		await expect.poll(() => waiting.has(message)).toBe(true);
		waiting.get(message)!();
	};
	edit('one');
	const first = getMessages();
	await expect.poll(() => waiting.has('syntax of one')).toBe(true);
	edit('two');
	const second = getMessages();
	await goOn('syntax of two');
	await expect.poll(() => waiting.has('types of two')).toBe(true);
	await goOn('syntax of one');
	await expect.poll(() => waiting.has('types of one')).toBe(true);
	await goOn('types of two');
	expect(await second).toEqual(['types of two', 'syntax of two']);
	await goOn('types of one');
	expect(await first).toEqual(['types of one', 'syntax of one']);
});

it('the diagnostics of a file end with the code that they were found in', async () => {
	const { edit, getMessages } = setup([linesPlugin], [{
		capabilities: { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } },
		create: () => ({
			provideDiagnostics: document => [{ message: document.getText(), range: { start, end: start } }],
		}),
	}]);
	edit('one');
	expect(await getMessages()).toEqual(['one']);
	edit('');
	expect(await getMessages()).toEqual([]);
});

it('a code action is asked with the diagnostics of its text, also after an edit was read', async () => {
	const { service, edit } = setup([linesPlugin], [{
		capabilities: {
			codeActionProvider: {},
			diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
			hoverProvider: true,
		},
		create: () => ({
			provideDiagnostics: document => [{
				message: document.getText(),
				range: { start, end: document.positionAt(document.getText().length) },
			}],
			provideCodeActions: (_document, _range, { diagnostics }): vscode.CodeAction[] =>
				diagnostics.map(({ message }) => ({ title: `fix ${message}` })),
			provideHover: () => ({ contents: '' }),
		}),
	}]);
	const snapshot = edit('one\ntwo');
	const diagnostics = await service.getDiagnostics(uri);
	edit('one\nthree');
	await service.getHover(uri, start);
	const actions = await service.forVersion(uri, { snapshot }).getCodeActions(
		uri,
		{ start, end: { line: 1, character: 3 } },
		{ diagnostics },
	);
	expect(actions?.map(({ title }) => title)).toEqual(['fix one', 'fix two']);
});
