import {
	type LanguagePlugin,
	SpanMapFeature,
	SpanMapKind,
	type SpanMapSegment,
	type VirtualCode,
} from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguageService, type LanguageServicePlugin } from '../index';
import { createHost } from './host';

describe(`Test provideDocumentFormattingEdits()`, () => {
	it('formats each level in the text that the levels before it left, and leaves the version of the document as it was', async () => {
		const uri = URI.parse('file:///a.vfile');
		const text = 'let  a   =  1;';

		const fileNames = new Set<string>();
		const languagePlugin: LanguagePlugin = {
			createVirtualCode(fileName, text) {
				fileNames.add(fileName);
				const copy = (id: string, length: number, embeddedCodes?: VirtualCode[]): VirtualCode => ({
					id,
					languageId: id,
					text: text.slice(0, length),
					mappings: [{
						virtualStart: 0,
						virtualEnd: length,
						originalStart: 0,
						originalEnd: length,
						kind: SpanMapKind.Verbatim,
						features: SpanMapFeature.Formatting,
					}],
					embeddedCodes,
				});
				return copy('root', text.length, [copy('inner', text.length, [copy('innermost', text.length - 1)])]);
			},
		};
		const servicePlugin: LanguageServicePlugin = {
			capabilities: { documentFormattingProvider: true },
			create() {
				return {
					provideDocumentFormattingEdits(document) {
						const newText = document.languageId === 'inner'
							? document.getText().replace(/ +/g, ' ')
							: document.languageId === 'innermost'
							? document.getText().replace(' = ', '=')
							: undefined;
						return newText === undefined ? undefined : [{
							range: { start: document.positionAt(0), end: document.positionAt(document.getText().length) },
							newText,
						}];
					},
				};
			},
		};

		const host = createHost(languagePlugin);
		const service = createLanguageService(host, [servicePlugin], { workspaceFolders: [] });
		host.set(uri, text);
		const script = service.context.getScript(uri)!;

		const edits = await service.getDocumentFormattingEdits(
			uri,
			{ tabSize: 4, insertSpaces: true },
			undefined,
			undefined,
		);

		expect(TextDocument.applyEdits(TextDocument.create(uri.toString(), 'vfile', 0, text), edits ?? []))
			.toBe('let a=1;');
		expect(service.context.getScript(uri)).toBe(script);
		expect([...script.generated!.embeddedDocuments.values()].map(({ document }) => document.getText()))
			.toEqual([text.slice(0, -1), text, text]);
		expect(service.context.getEmbeddedDocument(script.generated!.embeddedDocuments.get('root')!.document))
			.toBe(script.generated!.embeddedDocuments.get('root'));
		expect([...fileNames]).toEqual(['/a.vfile']);
	});

	// formats `text` with `edits` of the document that the formatter sees
	const format = async (
		text: string,
		generated: string,
		mappings: [originalStart: number, virtualStart: number, length: number][],
		edits: [start: number, end: number, newText: string][],
	) => {
		const uri = URI.parse('file:///a.vfile');
		const languagePlugin: LanguagePlugin = {
			createVirtualCode: () => ({
				id: 'root',
				languageId: 'vfile',
				text: text,
				mappings: [],
				embeddedCodes: [{
					id: 'inner',
					languageId: 'inner',
					text: generated,
					mappings: mappings.map(([originalStart, virtualStart, length]): SpanMapSegment => ({
						virtualStart,
						virtualEnd: virtualStart + length,
						originalStart,
						originalEnd: originalStart + length,
						kind: SpanMapKind.Verbatim,
					})),
				}],
			}),
		};
		const host = createHost(languagePlugin);
		const service = createLanguageService(host, [{
			capabilities: { documentFormattingProvider: true },
			create: () => ({
				provideDocumentFormattingEdits: document =>
					edits.map(([start, end, newText]) => ({
						range: { start: document.positionAt(start), end: document.positionAt(end) },
						newText,
					})),
			}),
		}], { workspaceFolders: [] });
		host.set(uri, text);
		const result = await service.getDocumentFormattingEdits(
			uri,
			{ tabSize: 4, insertSpaces: true },
			undefined,
			undefined,
		);
		return TextDocument.applyEdits(TextDocument.create(uri.toString(), 'vfile', 0, text), result ?? []);
	};

	it.each<[title: string, generated: string, mappings: [number, number, number][]]>([
		['blanked', 'a   b        c   d', [[0, 0, 6], [12, 12, 6]]],
		['left out', 'a   b  c   d', [[0, 0, 6], [12, 6, 6]]],
	])('makes no edit over source text that is %s', async (_title, generated, mappings) => {
		const text = 'a   b [code] c   d';
		// one edit for the whole document, as js-beautify makes
		expect(await format(text, generated, mappings, [[0, generated.length, 'a b c d']])).toBe(text);
		// an edit on each side
		const lastSpaces = generated.lastIndexOf('   ');
		expect(await format(text, generated, mappings, [[1, 4, ' '], [lastSpaces, lastSpaces + 3, ' ']]))
			.toBe('a b [code] c d');
	});

	it('makes an edit over white space that is generated in another way', async () => {
		expect(await format('a   b\r\nc   d', 'a   b\nc   d', [[0, 0, 5], [7, 6, 5]], [[0, 11, 'a b\nc d']]))
			.toBe('a b\nc d');
	});

	it('takes an edit that changes nothing', async () => {
		expect(await format('a', 'a', [[0, 0, 1]], [[0, 1, 'a']])).toBe('a');
	});

	describe('a code with an expression, blank elsewhere', () => {
		const text = '<a>{ b }</a>';
		// what each formatter is asked for in `text`, in which `{ b }` is a code with the text of the file
		const getFormatted = async (start: number, end: number) => {
			const uri = URI.parse('file:///a.vfile');
			const copy = (
				id: string,
				start: number,
				end: number,
				embeddedCodes?: VirtualCode[],
			): VirtualCode => ({
				id,
				languageId: id,
				text: text.slice(start, end).padStart(end).padEnd(text.length),
				mappings: [{
					virtualStart: start,
					virtualEnd: end,
					originalStart: start,
					originalEnd: end,
					kind: SpanMapKind.Verbatim,
				}],
				embeddedCodes,
			});
			const formatted: string[] = [];
			const host = createHost({
				createVirtualCode: () => copy('html', 0, text.length, [copy('expression', 4, 7)]),
			});
			const service = createLanguageService(host, [{
				capabilities: { documentFormattingProvider: true },
				create: () => ({
					provideDocumentFormattingEdits(document) {
						formatted.push(document.languageId);
						return undefined;
					},
				}),
			}], { workspaceFolders: [] });
			host.set(uri, text);
			const { document } = service.context.getScript(uri)!;
			await service.getDocumentFormattingEdits(
				uri,
				{ tabSize: 4, insertSpaces: true },
				{ start: document.positionAt(start), end: document.positionAt(end) },
				undefined,
			);
			return formatted;
		};

		it.each<[title: string, start: number, end: number, formatted: string[]]>([
			['the file', 0, text.length, ['html', 'expression']],
			['the braces', 3, 8, ['html', 'expression']],
			['the expression', 4, 7, ['expression']],
			['the name in it', 5, 6, ['expression']],
			['a tag', 0, 3, ['html']],
		])(
			'is formatted with the code around it where that has text of its own: %s',
			async (_title, start, end, formatted) => {
				expect(await getFormatted(start, end)).toEqual(formatted);
			},
		);
	});
});
