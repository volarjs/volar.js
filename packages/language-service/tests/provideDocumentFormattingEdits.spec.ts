import type { IScriptSnapshot, LanguagePlugin, VirtualCode } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguageService, createSourceScript, type LanguageServicePlugin } from '../index';

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

// Its embedded code is the text without the last character.
function createCode(snapshot: IScriptSnapshot): VirtualCode {
	const text = snapshot.getText(0, snapshot.getLength());
	const createMappings = (length: number) => [{
		sourceOffsets: [0],
		generatedOffsets: [0],
		lengths: [length],
		data: { format: true },
	}];
	return {
		id: 'root',
		languageId: 'vfile',
		snapshot,
		mappings: createMappings(text.length),
		embeddedCodes: [{
			id: 'inner',
			languageId: 'inner',
			snapshot: snapshotOf(text.slice(0, -1)),
			mappings: createMappings(text.length - 1),
		}],
	};
}

describe(`Test provideDocumentFormattingEdits()`, () => {
	it(`generates each formatted text with the document's own file name, from the copy generated before it`, async () => {
		const uri = URI.parse('file:///a.vfile');
		const text = 'let   a   =  1;';

		const generated: { fileName: string; text: string; old: string | undefined }[] = [];
		const getText = ({ snapshot }: VirtualCode) => snapshot.getText(0, snapshot.getLength());
		const languagePlugin: LanguagePlugin = {
			languages: { vfile: ['.vfile'] },
			createVirtualCode(fileName, _languageId, snapshot, _ctx, old) {
				const code = createCode(snapshot);
				generated.push({ fileName, text: getText(code), old: old && getText(old) });
				return code;
			},
		};
		const servicePlugin: LanguageServicePlugin = {
			capabilities: { documentFormattingProvider: true },
			create() {
				return {
					// one space less at each level
					provideDocumentFormattingEdits: document => [{
						range: { start: document.positionAt(0), end: document.positionAt(document.getText().length) },
						newText: document.getText().replace(/ ( +)/g, '$1'),
					}],
				};
			},
		};

		const sourceScript = createSourceScript([languagePlugin], {
			id: uri,
			fileName: uri.path,
			snapshot: snapshotOf(text),
		});
		const service = createLanguageService(() => sourceScript, [servicePlugin], { workspaceFolders: [] }, {});
		const root = sourceScript.generated!.root;

		const edits = await service.getDocumentFormattingEdits(
			uri,
			{ tabSize: 4, insertSpaces: true },
			undefined,
			undefined,
		);

		expect(TextDocument.applyEdits(TextDocument.create(uri.toString(), 'vfile', 0, text), edits ?? []))
			.toBe('let a = 1;');
		expect(sourceScript.generated!.root).toBe(root);
		// The document's own code is not given as the old one: it is that of the document's next version.
		expect(generated).toEqual([
			{ fileName: '/a.vfile', text, old: undefined },
			{ fileName: '/a.vfile', text: 'let  a  = 1;', old: undefined },
			{ fileName: '/a.vfile', text: 'let a = 1;', old: 'let  a  = 1;' },
		]);
	});

	// formats `text` with `edits` of the document that the formatter sees
	const format = async (
		text: string,
		generated: string,
		mappings: [sourceOffset: number, generatedOffset: number, length: number][],
		edits: [start: number, end: number, newText: string][],
	) => {
		const uri = URI.parse('file:///a.vfile');
		const languagePlugin: LanguagePlugin = {
			languages: { vfile: ['.vfile'] },
			createVirtualCode: () => ({
				id: 'root',
				languageId: 'vfile',
				snapshot: snapshotOf(text),
				mappings: [],
				embeddedCodes: [{
					id: 'inner',
					languageId: 'inner',
					snapshot: snapshotOf(generated),
					mappings: [{
						sourceOffsets: mappings.map(([sourceOffset]) => sourceOffset),
						generatedOffsets: mappings.map(([, generatedOffset]) => generatedOffset),
						lengths: mappings.map(([, , length]) => length),
						data: { format: true },
					}],
				}],
			}),
		};
		const script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
		const service = createLanguageService(
			() => script,
			[{
				capabilities: { documentFormattingProvider: true },
				create: () => ({
					provideDocumentFormattingEdits: document =>
						edits.map(([start, end, newText]) => ({
							range: { start: document.positionAt(start), end: document.positionAt(end) },
							newText,
						})),
				}),
			}],
			{ workspaceFolders: [] },
			{},
		);
		const result = await service.getDocumentFormattingEdits(
			uri,
			{ tabSize: 4, insertSpaces: true },
			undefined,
			undefined,
		);
		return TextDocument.applyEdits(TextDocument.create(uri.toString(), 'vfile', 0, text), result ?? []);
	};

	it.each<[title: string, generated: string, mappings: [number, number, number][]]>([
		['blanked and mapped with the rest', 'a   b        c   d', [[0, 0, 18]]],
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

	describe('a code with an expression, blank elsewhere', () => {
		const text = '<a>{ b }</a>';
		// what each formatter is asked for in `text`, in which `{ b }` is a code with the text of the file
		const getFormatted = async (start: number, end: number) => {
			const uri = URI.parse('file:///a.vfile');
			const copy = (id: string, start: number, end: number, embeddedCodes?: VirtualCode[]): VirtualCode => ({
				id,
				languageId: id,
				snapshot: snapshotOf(text.slice(start, end).padStart(end).padEnd(text.length)),
				mappings: [{
					sourceOffsets: [start],
					generatedOffsets: [start],
					lengths: [end - start],
					data: { format: true },
				}],
				embeddedCodes,
			});
			const languagePlugin: LanguagePlugin = {
				languages: { vfile: ['.vfile'] },
				createVirtualCode: () => copy('html', 0, text.length, [copy('expression', 4, 7)]),
			};
			const script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
			const formatted: string[] = [];
			const service = createLanguageService(
				() => script,
				[{
					capabilities: { documentFormattingProvider: true },
					create: () => ({
						provideDocumentFormattingEdits(document) {
							formatted.push(document.languageId);
							return undefined;
						},
					}),
				}],
				{ workspaceFolders: [] },
				{},
			);
			const document = TextDocument.create(uri.toString(), 'vfile', 0, text);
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
