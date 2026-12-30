import { createScriptReader, type IScriptSnapshot, type LanguagePlugin } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguageService, createUriMap, type LanguageService, type LanguageServicePlugin } from '../index';

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

// Generates the words of the file in reverse order, so a word added at the end of the file moves all of them.
const languagePlugin: LanguagePlugin = {
	languages: { words: ['.words'] },
	createVirtualCode(_id, _languageId, snapshot) {
		const text = snapshot.getText(0, snapshot.getLength());
		let generated = '';
		const mappings = [...text.matchAll(/\w+/g)].reverse().map(({ index, 0: word }) => {
			const mapping = {
				sourceOffsets: [index],
				generatedOffsets: [generated.length],
				lengths: [word.length],
				data: { navigation: true, completion: true, verification: true },
			};
			generated += word + ' ';
			return mapping;
		});
		return { id: 'root', languageId: 'reversed', text: generated, mappings };
	},
};

const before = 'aa bb';

/** The range of the word that `offset` is in. */
function getWordRange(document: TextDocument, offset: number): vscode.Range {
	const start = document.getText().lastIndexOf(' ', offset - 1) + 1;
	return { start: document.positionAt(start), end: document.positionAt(document.getText().indexOf(' ', offset)) };
}

/** The range that a plugin is given for a word of the generated code. */
function findWord(document: TextDocument, word: string) {
	return getWordRange(document, document.getText().indexOf(word));
}

// The file changes from `before` to `after` while the plugin that calls `edit` is waited for.
function setup(servicePlugins: (edit: () => Promise<void>) => LanguageServicePlugin[], after = 'aa bb cc') {
	const uri = URI.parse('file:///a.words');
	let snapshot = snapshotOf(before);
	const getScript = createScriptReader(
		[languagePlugin],
		() => ({ id: uri, fileName: uri.path, snapshot }),
		URI.file,
		createUriMap(),
	);
	const edit = async () => {
		await Promise.resolve();
		snapshot = snapshotOf(after);
	};
	const service = createLanguageService(getScript, servicePlugins(edit), { workspaceFolders: [] }, {});
	return { uri, service };
}

const getSource = ({ start, end }: vscode.Range) => before.slice(start.character, end.character);

describe('a file that changes while a request waits for a plugin', () => {
	const position = { line: 0, character: before.indexOf('aa') };

	it('maps definitions', async () => {
		const { uri, service } = setup(edit => [{
			capabilities: { definitionProvider: true },
			create: () => ({
				async provideDefinition(document, position) {
					await edit();
					const range = getWordRange(document, document.offsetAt(position));
					return [{ targetUri: document.uri, targetRange: range, targetSelectionRange: range }];
				},
			}),
		}]);
		const definitions = await service.getDefinition(uri, position);

		expect(definitions?.map(({ targetSelectionRange }) => getSource(targetSelectionRange))).toEqual(['aa']);
	});

	it('maps references', async () => {
		const { uri, service } = setup(edit => [{
			capabilities: { referencesProvider: true },
			create: () => ({
				async provideReferences(document, position) {
					await edit();
					return [{ uri: document.uri, range: getWordRange(document, document.offsetAt(position)) }];
				},
			}),
		}]);
		const references = await service.getReferences(uri, position, { includeDeclaration: true });

		expect(references?.map(({ range }) => getSource(range))).toEqual(['aa']);
	});

	it('maps the edits of a rename', async () => {
		const { uri, service } = setup(edit => [{
			capabilities: { renameProvider: {} },
			create: () => ({
				async provideRenameEdits(document, position, newText) {
					await edit();
					return {
						changes: { [document.uri]: [{ range: getWordRange(document, document.offsetAt(position)), newText }] },
					};
				},
			}),
		}]);
		const edits = await service.getRenameEdits(uri, position, 'renamed');

		expect(edits?.changes?.[uri.toString()].map(({ range }) => getSource(range))).toEqual(['aa']);
	});

	it('maps diagnostics and what they refer to, of the plugins before and after the change', async () => {
		const createPlugin = (interFileDependencies: boolean, edit?: () => Promise<void>): LanguageServicePlugin => ({
			capabilities: { diagnosticProvider: { interFileDependencies, workspaceDiagnostics: false } },
			create: () => ({
				async provideDiagnostics(document) {
					await edit?.();
					return [{
						message: document.getText().trim(),
						range: findWord(document, 'aa'),
						relatedInformation: [{
							message: '',
							location: { uri: document.uri, range: findWord(document, 'bb') },
						}],
					}];
				},
			}),
		});
		const { uri, service } = setup(edit => [createPlugin(false, edit), createPlugin(true)]);
		const diagnostics = await service.getDiagnostics(uri);

		expect(diagnostics.map(({ message, range, relatedInformation }) => [
			message,
			getSource(range),
			getSource(relatedInformation![0].location.range),
		])).toEqual([['bb aa', 'aa', 'bb'], ['bb aa', 'aa', 'bb']]);
	});

	// A request that refreshes incomplete completions asks each plugin that gave some for the document again.
	it('asks every plugin for the completions of the same version', async () => {
		let refreshing = false;
		const asked: string[] = [];
		const createPlugin = (edit?: () => Promise<void>): LanguageServicePlugin => ({
			capabilities: { completionProvider: {} },
			create: () => ({
				isAdditionalCompletion: true,
				async provideCompletionItems(document, position) {
					if (refreshing) {
						const { start, end } = getWordRange(document, document.offsetAt(position));
						asked.push(document.getText().slice(start.character, end.character));
						await edit?.();
					}
					return { isIncomplete: true, items: [{ label: 'item' }] };
				},
			}),
		});
		const { uri, service } = setup(edit => [createPlugin(edit), createPlugin()], 'cc aa bb');
		await service.getCompletionItems(uri, position, { triggerKind: 1 });
		refreshing = true;
		await service.getCompletionItems(uri, position, { triggerKind: 3 });

		expect(asked).toEqual(['aa', 'aa']);
	});
});

describe('two requests that wait, for versions with the same text of a code', () => {
	const uri = URI.parse('file:///a.lines');
	/** Generates a code of the last line. */
	const lastLinePlugin: LanguagePlugin = {
		languages: { lines: ['.lines'] },
		createVirtualCode(_id, _languageId, snapshot) {
			const source = snapshot.getText(0, snapshot.getLength());
			const start = source.indexOf('\n') + 1;
			const text = source.slice(start);
			return {
				id: 'root',
				languageId: 'lines',
				text: source,
				mappings: [],
				embeddedCodes: [{
					id: 'last',
					languageId: 'line',
					text,
					mappings: [{
						sourceOffsets: [start],
						generatedOffsets: [0],
						lengths: [text.length],
						data: {
							completion: true,
							verification: true,
							structure: true,
							navigation: true,
							semantic: true,
							format: true,
						},
					}],
				}],
			};
		},
	};

	it.each<[feature: string, ask: (service: LanguageService, token: vscode.CancellationToken) => Promise<unknown>]>([
		['folding ranges', (service, token) => service.getFoldingRanges(uri, token)],
		['completion', (service, token) => service.getCompletionItems(uri, { line: 1, character: 1 }, undefined, token)],
		['diagnostics', (service, token) => service.getDiagnostics(uri, undefined, token)],
		['code lenses', (service, token) => service.getCodeLenses(uri, token)],
		[
			'formatting',
			(service, token) =>
				service.getDocumentFormattingEdits(uri, { tabSize: 4, insertSpaces: true }, undefined, undefined, token),
		],
	])('give each plugin the version of its own: %s', async (_feature, ask) => {
		const asked = new Map<unknown, string[]>();
		const plugin: LanguageServicePlugin = {
			capabilities: { diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false } },
			create(context) {
				const provide = async (document: TextDocument, ...args: unknown[]) => {
					const { code, source } = context.getEmbeddedDocument(document)!;
					if (code.id === 'last') {
						asked.get(args[args.length - 1])!.push(source.getText());
					}
					await Promise.resolve();
					return undefined;
				};
				return {
					provideFoldingRanges: provide,
					provideCompletionItems: provide,
					provideDiagnostics: provide,
					provideCodeLenses: provide,
					provideReferencesCodeLensRanges: provide,
					provideDocumentFormattingEdits: provide,
				};
			},
		};
		let snapshot = snapshotOf('a\nbb');
		const service = createLanguageService(
			createScriptReader([lastLinePlugin], () => ({ id: uri, fileName: uri.path, snapshot }), URI.file, createUriMap()),
			[plugin, plugin, plugin],
			{ workspaceFolders: [] },
			{},
		);
		const tokens = [0, 1].map(() => ({
			isCancellationRequested: false,
			onCancellationRequested: () => ({ dispose() {} }),
		}));
		tokens.forEach(token => asked.set(token, []));

		const first = ask(service, tokens[0]);
		snapshot = snapshotOf('aa\nbb');
		await Promise.all([first, ask(service, tokens[1])]);

		expect(asked.get(tokens[0])!.length).toBeGreaterThanOrEqual(3);
		expect(new Set(asked.get(tokens[0]))).toEqual(new Set(['a\nbb']));
		expect(asked.get(tokens[1])!.length).toBe(asked.get(tokens[0])!.length);
		expect(new Set(asked.get(tokens[1]))).toEqual(new Set(['aa\nbb']));
	});
});
