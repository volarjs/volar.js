import { createScriptReader, type IScriptSnapshot, type LanguagePlugin } from '@volar/language-core';
import { expect, it, vi } from 'vitest';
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

const toSymbols = (document: TextDocument): vscode.WorkspaceSymbol[] =>
	getWords(document).map(({ word, range }) => ({ name: word, kind: 12, location: { uri: document.uri, range } }));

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

const getErrors = (report: vscode.WorkspaceDocumentDiagnosticReport) => report.kind === 'full' ? report.items : [];

const rangeOf = (text: string, word: string): vscode.Range => ({
	start: { line: 0, character: text.indexOf(word) },
	end: { line: 0, character: text.indexOf(word) + word.length },
});

it('maps the answer of each plugin with the texts that it had, if an edit comes between two', async () => {
	const { edit, service } = setup(
		'aa bb',
		context => ({
			provideWorkspaceSymbols: () => toSymbols(getGenerated(context)),
			provideWorkspaceDiagnostics: () => toReports(getGenerated(context)),
		}),
		context => ({
			async provideWorkspaceSymbols() {
				await Promise.resolve();
				edit('aa bb cc');
				return toSymbols(getGenerated(context));
			},
			async provideWorkspaceDiagnostics() {
				await Promise.resolve();
				edit('aa bb cc dd');
				return toReports(getGenerated(context));
			},
		}),
	);
	const expected = (text: string, words: string[]) => words.map(word => ({ word, range: rangeOf(text, word) }));

	expect(
		(await service.getWorkspaceSymbols('')).map(({ name, location }) => ({
			word: name,
			range: (location as vscode.Location).range,
		})),
	).toEqual([...expected('aa bb', ['bb', 'aa']), ...expected('aa bb cc', ['cc', 'bb', 'aa'])]);
	expect(
		(await service.getWorkspaceDiagnostics()).flatMap(getErrors)
			.map(({ message, range }) => ({ word: message, range })),
	).toEqual(expected('aa bb cc dd', ['cc', 'bb', 'aa', 'dd']));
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

it('leaves out what is about a code that the file does not have any more', async () => {
	const { edit, service } = setup('aa bb', context => {
		const document = getGenerated(context);
		return {
			provideWorkspaceSymbols: () => toSymbols(document),
			provideWorkspaceDiagnostics: () => toReports(document),
		};
	});
	edit('');
	expect(await service.getWorkspaceSymbols('')).toEqual([]);
	expect(await service.getWorkspaceDiagnostics()).toEqual([]);
});

it('gives a symbol that gets its range when it is resolved a place in the file', async () => {
	const { service } = setup('aa bb', context => {
		const document = getGenerated(context);
		// kept for the next request
		const symbols = toSymbols(document).map(({ name, kind, location }) => ({
			name,
			kind,
			location: { uri: location.uri },
			data: name,
		}));
		return {
			provideWorkspaceSymbols: () => symbols,
			resolveWorkspaceSymbol: symbol => ({
				...symbol,
				location: { uri: document.uri, range: getWords(document).find(({ word }) => word === symbol.data)!.range },
			}),
		};
	});
	for (let request = 0; request < 2; request++) {
		// as they come back from the editor
		const symbols: vscode.WorkspaceSymbol[] = JSON.parse(JSON.stringify(await service.getWorkspaceSymbols('')));
		expect(symbols.map(({ location }) => location)).toEqual([{ uri: uri.toString() }, { uri: uri.toString() }]);
		expect(await Promise.all(symbols.map(symbol => service.resolveWorkspaceSymbol(symbol)))).toEqual(
			['bb', 'aa'].map(name => ({
				name,
				kind: 12,
				location: { uri: uri.toString(), range: rangeOf('aa bb', name) },
			})),
		);
	}
});

it('has the answers of the other plugins if one throws', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	const { service } = setup(
		'aa',
		() => {
			const fail = () => {
				throw new Error('broken');
			};
			return { provideWorkspaceSymbols: fail, provideWorkspaceDiagnostics: fail };
		},
		context => ({
			provideWorkspaceSymbols: () => toSymbols(getGenerated(context)),
			provideWorkspaceDiagnostics: () => toReports(getGenerated(context)),
		}),
	);
	expect((await service.getWorkspaceSymbols('')).map(({ name }) => name)).toEqual(['aa']);
	expect((await service.getWorkspaceDiagnostics()).flatMap(getErrors).map(({ message }) => message))
		.toEqual(['aa']);
	expect(warn).toHaveBeenCalledTimes(2);
	warn.mockRestore();
});
