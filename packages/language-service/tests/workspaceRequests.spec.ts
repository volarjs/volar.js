import { createScriptReader, type IScriptSnapshot, type LanguagePlugin } from '@volar/language-core';
import { expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import {
	createLanguageService,
	createUriMap,
	type LanguageServiceContext,
	type LanguageServicePlugin,
	type LanguageServicePluginInstance,
} from '../index';

const uri = URI.parse('file:///a.words');

/** Generates the words of the file in the reverse order, so that a word added at its end moves all of them. No code without words. */
const reversePlugin: LanguagePlugin = {
	languages: { words: ['.words'] },
	createVirtualCode(_fileName, languageId, snapshot) {
		const source = snapshot.getText(0, snapshot.getLength());
		let text = '';
		const mappings = [...source.matchAll(/\w+/g)].reverse().map(({ 0: word, index }) => {
			const mapping = {
				sourceOffsets: [index],
				generatedOffsets: [text.length],
				lengths: [word.length],
				data: { navigation: true, verification: true },
			};
			text += word + ' ';
			return mapping;
		});
		return {
			id: 'root',
			languageId,
			text: source,
			mappings: [],
			embeddedCodes: text ? [{ id: 'reverse', languageId: 'reverse', text, mappings }] : [],
		};
	},
};

const getGenerated = (context: LanguageServiceContext) =>
	context.getEmbeddedDocument(context.encodeEmbeddedDocumentUri(uri, 'reverse'))!.document;

const getWords = (document: TextDocument) =>
	[...document.getText().matchAll(/\w+/g)].map(({ 0: word, index }) => ({
		word,
		range: { start: document.positionAt(index), end: document.positionAt(index + word.length) },
	}));

const toReports = (document: TextDocument): vscode.WorkspaceFullDocumentDiagnosticReport[] => [{
	kind: 'full',
	uri: document.uri,
	version: document.version,
	items: getWords(document).map(({ word, range }) => ({ message: word, range })),
}];

function setup(text: string, ...plugins: ((context: LanguageServiceContext) => LanguageServicePluginInstance)[]) {
	let snapshot: IScriptSnapshot;
	const edit = (text: string) => {
		snapshot = {
			getText: (start, end) => text.slice(start, end),
			getLength: () => text.length,
			getChangeRange: () => undefined,
		};
	};
	edit(text);
	const service = createLanguageService(
		createScriptReader(
			[reversePlugin],
			() => ({ id: uri, fileName: uri.path, snapshot }),
			URI.file,
			createUriMap(),
		),
		plugins.map<LanguageServicePlugin>(create => ({
			capabilities: {
				diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: true },
				workspaceSymbolProvider: { resolveProvider: true },
			},
			create,
		})),
		{ workspaceFolders: [] },
		{},
	);
	return { edit, service };
}

const rangeOf = (text: string, word: string): vscode.Range => ({
	start: { line: 0, character: text.indexOf(word) },
	end: { line: 0, character: text.indexOf(word) + word.length },
});

it('gives the editor an `unchanged` report only for a file without a full one', async () => {
	const other = { kind: 'unchanged' as const, uri: 'file:///other.words', resultId: '1', version: null };
	const { service } = setup('aa', context => ({
		provideWorkspaceDiagnostics() {
			const document = getGenerated(context);
			const unchanged = { ...other, uri: document.uri, version: document.version };
			return [unchanged, ...toReports(document), unchanged, other];
		},
	}));
	expect(await service.getWorkspaceDiagnostics()).toEqual([
		{ kind: 'full', uri: uri.toString(), version: null, items: [{ message: 'aa', range: rangeOf('aa', 'aa') }] },
		other,
	]);
});
