import { type LanguagePlugin, SpanMapFidelity, SpanMapKind } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import {
	createLanguageService,
	type EmbeddedDocument,
	encodeEmbeddedDocumentUri,
	type LanguageServicePlugin,
} from '../index';
import { createHost } from './host';

const uri = URI.parse('file:///a.test');

/** The text of the file behind a line that is generated. */
const languagePlugin: LanguagePlugin = {
	createVirtualCode: (_fileName, text) => ({
		embeddedCodes: [{
			id: 'code',
			languageId: 'generated',
			text: `// generated\n${text}`,
			mappings: [{
				virtualStart: 13,
				virtualEnd: 13 + text.length,
				originalStart: 0,
				originalEnd: text.length,
				kind: SpanMapKind.Verbatim,
			}],
		}],
	}),
};

function createService(languagePlugin: LanguagePlugin | undefined, text: string, servicePlugin: LanguageServicePlugin) {
	const host = createHost(languagePlugin);
	host.set(uri, text);
	return createLanguageService(host, [servicePlugin], { workspaceFolders: [] });
}

describe('a service plugin is asked about the file itself', () => {
	it.each<[title: string, languagePlugin: LanguagePlugin | undefined, languageIds: string[]]>([
		['behind what is generated from it', languagePlugin, ['generated', 'test']],
		['without a language plugin', undefined, ['test']],
	])('%s', async (_title, languagePlugin, languageIds) => {
		const asked: EmbeddedDocument[] = [];
		const service = createService(languagePlugin, 'text', {
			capabilities: { foldingRangeProvider: true },
			create: context => ({
				provideFoldingRanges(document) {
					const embedded = context.getEmbeddedDocument(document)!;
					expect(embedded.document).toBe(document);
					expect(context.getEmbeddedDocument(URI.parse(document.uri))).toBe(embedded);
					asked.push(embedded);
					return [];
				},
			}),
		});
		await service.getFoldingRanges(uri);
		expect(asked.map(({ document }) => document.languageId)).toEqual(languageIds);

		const { document, source, code, map } = asked[asked.length - 1];
		expect([document.uri, document.getText(), code]).toEqual([uri.toString(), 'text', undefined]);
		expect(document).toBe(source);
		expect(map.virtualToOriginalSpan({ pos: 1, end: 4 })).toEqual({
			range: { pos: 1, end: 4 },
			fidelity: SpanMapFidelity.Exact,
		});
	});
});

it('an object that says what the file is, as the root code did, is an error', () => {
	const old: LanguagePlugin[] = [
		// @ts-expect-error
		{ createVirtualCode: (_fileName, text) => ({ id: 'root', languageId: 'test', text, mappings: [] }) },
		// @ts-expect-error
		{ createVirtualCode: () => ({ mappings: [], embeddedCodes: [] }) },
		// @ts-expect-error
		{ createVirtualCode: () => ({ languageId: 'test', embeddedCodes: [] }) },
	];
	for (const languagePlugin of old) {
		const { context } = createService(languagePlugin, 'text', { capabilities: {}, create: () => ({}) });
		expect(() => context.getScript(uri)).toThrow(/for file:\/\/\/a\.test\. .* put the code into "embeddedCodes"/);
	}
});

it('answers at the places of a generated document for a request about it, as those of Volar Labs', async () => {
	const service = createService(languagePlugin, 'text', {
		capabilities: { hoverProvider: true, completionProvider: { resolveProvider: true } },
		create: () => ({
			provideHover: ({ languageId }, position) => ({ contents: languageId, range: { start: position, end: position } }),
			provideCompletionItems: ({ languageId }) => ({ isIncomplete: false, items: [{ label: languageId }] }),
			resolveCompletionItem: item => ({
				...item,
				textEdit: { newText: item.label, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } } },
			}),
		}),
	});
	const generatedUri = encodeEmbeddedDocumentUri(uri, 'code');
	for (const position of [{ line: 0, character: 3 }, { line: 1, character: 3 }]) {
		expect(await service.getHover(generatedUri, position)).toMatchObject({
			contents: { value: 'generated' },
			range: { start: position },
		});
		const { items } = await service.getCompletionItems(generatedUri, position);
		expect(items).toMatchObject([{ label: 'generated' }]);
		expect((await service.resolveCompletionItem(items[0])).textEdit).toMatchObject({ range: { start: { line: 1 } } });
	}
});

it('formats a file without a language plugin as one with generated code', async () => {
	const text = 'a  b\r\nc  d\r\n';
	const contexts: unknown[] = [];
	const service = createService(undefined, text, {
		capabilities: { documentFormattingProvider: true },
		create: () => ({
			// one edit for the whole text, also for a selection
			provideDocumentFormattingEdits(document, _range, _options, embeddedCodeContext) {
				contexts.push(embeddedCodeContext);
				const range = { start: document.positionAt(0), end: document.positionAt(text.length) };
				return [{ range, newText: 'a b\n\tc d\n' }];
			},
		}),
	});
	const format = async (selected?: Parameters<typeof service.getDocumentFormattingEdits>[2]) => {
		const edits = await service.getDocumentFormattingEdits(
			uri,
			{ tabSize: 4, insertSpaces: false },
			selected,
			undefined,
		);
		return TextDocument.applyEdits(TextDocument.create(uri.toString(), 'test', 0, text), edits!);
	};
	expect(await format()).toBe('a b\r\n\tc d\r\n');
	expect(await format({ start: { line: 1, character: 0 }, end: { line: 1, character: 4 } })).toBe('a  b\r\n\tc d\r\n');
	expect(contexts).toEqual([undefined, undefined]);
});
