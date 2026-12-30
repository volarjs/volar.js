import { type LanguagePlugin, SpanMapFeature, SpanMapKind, type SpanMapSegment } from '@volar/language-core';
import { expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import {
	createLanguageService,
	type LanguageService,
	type LanguageServicePlugin,
	type LanguageServicePluginInstance,
} from '../index';
import { createHost } from './host';

const uri = URI.parse('file:///a.test');

/** A virtual code with the text of the source, so that the file is still to be asked while that is waited for. */
const copyPlugin: LanguagePlugin = {
	createVirtualCode: (_fileName, text) => ({
		embeddedCodes: [{ id: 'inner', languageId: 'inner', text, mappings: [segment(0, 0, text.length)] }],
	}),
};

/** The words of the source in the reverse order. */
const reversePlugin: LanguagePlugin = {
	createVirtualCode(_fileName, source) {
		const mappings: SpanMapSegment[] = [];
		let text = '';
		for (const { 0: word, index } of [...source.matchAll(/\w+/g)].reverse()) {
			mappings.push(segment(index, text.length, word.length));
			text += word + ' ';
		}
		return { embeddedCodes: [{ id: 'reverse', languageId: 'reverse', text, mappings }] };
	},
};

function segment(originalStart: number, virtualStart: number, length: number): SpanMapSegment {
	return {
		originalStart,
		originalEnd: originalStart + length,
		virtualStart,
		virtualEnd: virtualStart + length,
		kind: SpanMapKind.Verbatim,
		features: SpanMapFeature.All,
	};
}

/** A service whose plugin sees the source change to `b` while it answers for the inner code of `aa`. */
function createEditedService(instance: (edit: () => Promise<void>) => LanguageServicePluginInstance) {
	const host = createHost(copyPlugin);
	host.set(uri, 'aa');
	return createLanguageService(
		host,
		[{
			capabilities: { completionProvider: {}, foldingRangeProvider: true },
			create: () =>
				instance(async () => {
					await Promise.resolve();
					host.set(uri, 'b');
				}),
		}],
		{ workspaceFolders: [] },
	);
}

it('answers a completion from the text it was asked for when an edit comes while it waits', async () => {
	const asked: string[] = [];
	const service = createEditedService(edit => ({
		async provideCompletionItems(document) {
			asked.push(`${document.languageId}: ${document.getText()}`);
			await edit();
			return document.languageId === 'test' ? { isIncomplete: false, items: [{ label: 'found' }] } : undefined;
		},
	}));
	const list = await service.getCompletionItems(uri, { line: 0, character: 1 });
	expect(list.items.map(item => item.label)).toEqual(['found']);
	expect(asked).toEqual(['inner: aa', 'test: aa']);
});

it('answers the other requests from the text they were asked for when an edit comes while they wait', async () => {
	const asked: string[] = [];
	const service = createEditedService(edit => ({
		async provideFoldingRanges(document) {
			asked.push(`${document.languageId}: ${document.getText()}`);
			await edit();
			return [];
		},
	}));
	await service.getFoldingRanges(uri);
	expect(asked).toEqual(['inner: aa', 'test: aa']);
});

/** The word at a place of a generated document. */
function wordAt(document: TextDocument, position: vscode.Position): vscode.Range {
	const offset = document.offsetAt(position);
	const { index, 0: { length } } = [...document.getText().matchAll(/\w+/g)]
		.find(({ index, 0: { length } }) => index <= offset && offset <= index + length)!;
	return { start: document.positionAt(index), end: document.positionAt(index + length) };
}

it('maps an answer back with the code that it was given for when an edit comes while a plugin is waited for', async () => {
	const host = createHost(reversePlugin);
	host.set(uri, 'aa bb');
	const service = createLanguageService(
		host,
		[{
			capabilities: { definitionProvider: true },
			create: () => ({
				async provideDefinition(document, position) {
					const range = wordAt(document, position);
					await Promise.resolve();
					host.set(uri, 'aa bb cc');
					return [{ targetUri: document.uri, targetRange: range, targetSelectionRange: range }];
				},
			}),
		}],
		{ workspaceFolders: [] },
	);
	const position = { line: 0, character: 0 };
	const aa = { start: position, end: { line: 0, character: 2 } };
	expect((await service.getDefinition(uri, position))?.map(link => link.targetSelectionRange)).toEqual([aa]);
	// and the text after the edit is what the next request reads
	expect((await service.getDefinition(uri, position))?.map(link => link.targetSelectionRange)).toEqual([aa]);
	expect(service.context.getScript(uri)?.document.getText()).toBe('aa bb cc');
});

it('gives a plugin the code of the document that it is asked about, also if an edit came before it is asked', async () => {
	const host = createHost(reversePlugin);
	host.set(uri, 'aa bb');
	const texts: (string | undefined)[][] = [];
	const first: LanguageServicePlugin = {
		capabilities: { foldingRangeProvider: true },
		create: () => ({
			async provideFoldingRanges() {
				await Promise.resolve();
				host.set(uri, 'aa bb cc');
				return undefined;
			},
		}),
	};
	const second: LanguageServicePlugin = {
		capabilities: { foldingRangeProvider: true },
		create: context => ({
			provideFoldingRanges(document) {
				const { code, source, script } = context.getEmbeddedDocument(document)!;
				texts.push([document.getText(), code?.text, source.getText(), script.document.getText()]);
				return [];
			},
		}),
	};
	await createLanguageService(host, [first, second], { workspaceFolders: [] }).getFoldingRanges(uri);
	expect(texts).toEqual([['bb aa ', 'bb aa ', 'aa bb', 'aa bb'], ['aa bb', undefined, 'aa bb', 'aa bb']]);
});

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
])(
	'gives each plugin the version of its request, if two that wait are for versions with the same code: %s',
	async (_feature, ask) => {
		const host = createHost({
			createVirtualCode: (_fileName, text) => {
				const start = text.indexOf('\n') + 1;
				const code = text.slice(start);
				return {
					embeddedCodes: [{ id: 'inner', languageId: 'inner', text: code, mappings: [segment(start, 0, code.length)] }],
				};
			},
		});
		const asked = new Map<unknown, string[]>();
		const plugin: LanguageServicePlugin = {
			capabilities: {
				foldingRangeProvider: true,
				completionProvider: {},
				diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
				codeLensProvider: {},
				documentFormattingProvider: true,
			},
			create(context) {
				const provide = async (document: TextDocument, ...args: unknown[]) => {
					const { code, source } = context.getEmbeddedDocument(document)!;
					if (code) {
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
		const service = createLanguageService(host, [plugin, plugin, plugin], { workspaceFolders: [] });
		const tokens = [0, 1].map(() => ({
			isCancellationRequested: false,
			onCancellationRequested: () => ({ dispose() {} }),
		}));
		tokens.forEach(token => asked.set(token, []));

		host.set(uri, 'a\nbb');
		const first = ask(service, tokens[0]);
		host.set(uri, 'aa\nbb');
		await Promise.all([first, ask(service, tokens[1])]);

		expect(asked.get(tokens[0])!.length).toBeGreaterThanOrEqual(3);
		expect(new Set(asked.get(tokens[0]))).toEqual(new Set(['a\nbb']));
		expect(asked.get(tokens[1])!.length).toBe(asked.get(tokens[0])!.length);
		expect(new Set(asked.get(tokens[1]))).toEqual(new Set(['aa\nbb']));
	},
);
