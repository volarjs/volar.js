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

	describe('codes in codes, `<a>{ code }</a>`', () => {
		type Edit = [start: number, end: number, newText: string];

		// each `<a>` holds a code `a`, which is generated between braces; of a code `x`, only the first character is formatted
		const createCodes = (text: string, start: number, end: number): VirtualCode[] =>
			[...text.slice(start, end).matchAll(/<(\w)>(.*?)(?:<\/\1>|$)/gs)].map(({ index, 1: id, 2: content }) => {
				const originalStart = start + index + `<${id}>`.length;
				const createSegment = (start: number, end: number, features: SpanMapFeature): SpanMapSegment => ({
					virtualStart: 1 + start,
					virtualEnd: 1 + end,
					originalStart: originalStart + start,
					originalEnd: originalStart + end,
					kind: SpanMapKind.Verbatim,
					features,
				});
				return {
					id,
					languageId: id,
					text: `{${content}}`,
					mappings: id === 'x'
						? [createSegment(0, 1, SpanMapFeature.All), createSegment(1, content.length, SpanMapFeature.Hover)]
						: [createSegment(0, content.length, SpanMapFeature.All)],
					embeddedCodes: createCodes(text, originalStart, originalStart + content.length),
				};
			});

		// what each formatter is asked for, if some make edits: `[` and `]` are the ends of a range, `|` is a position
		const getAsked = async (marked: string, edits: Record<string, Edit[]> = {}) => {
			const uri = URI.parse('file:///a.vfile');
			const text = marked.replace(/[[\]|]/g, '');
			const asked: string[] = [];
			const host = createHost({
				createVirtualCode: (_fileName, text) => ({
					id: 'root',
					languageId: 'root',
					text,
					mappings: [{
						virtualStart: 0,
						virtualEnd: text.length,
						originalStart: 0,
						originalEnd: text.length,
						kind: SpanMapKind.Verbatim,
					}],
					embeddedCodes: createCodes(text, 0, text.length),
				}),
			});
			const getEdits = (document: TextDocument) =>
				edits[document.languageId]?.map(([start, end, newText]) => ({
					range: { start: document.positionAt(start), end: document.positionAt(end) },
					newText,
				}));
			const service = createLanguageService(host, [{
				capabilities: {
					documentFormattingProvider: true,
					documentOnTypeFormattingProvider: { triggerCharacters: [';', '>', '\n'] },
				},
				create: () => ({
					provideDocumentFormattingEdits(document, { start, end }) {
						const text = document.getText();
						const range = document.getText({ start, end });
						const offset = document.offsetAt(start);
						asked.push(
							`${document.languageId}: ${text.slice(0, offset)}[${range}]${text.slice(offset + range.length)}`,
						);
						return getEdits(document);
					},
					provideOnTypeFormattingEdits(document, position) {
						const offset = document.offsetAt(position);
						const text = document.getText();
						asked.push(`${document.languageId}: ${text.slice(0, offset)}|${text.slice(offset)}`);
						return getEdits(document);
					},
				}),
			}], { workspaceFolders: [] });
			host.set(uri, text);
			const { document } = service.context.getScript(uri)!;
			const cursor = marked.indexOf('|');
			await service.getDocumentFormattingEdits(
				uri,
				{ tabSize: 4, insertSpaces: true },
				marked.includes('[')
					? { start: document.positionAt(marked.indexOf('[')), end: document.positionAt(marked.indexOf(']') - 1) }
					: undefined,
				cursor >= 0 ? { ch: text[cursor - 1], position: document.positionAt(cursor) } : undefined,
			);
			return asked;
		};

		it.each<[title: string, text: string, edits: Record<string, Edit[]>, asked: string[]]>([
			[
				'the file, longer than it was',
				'<a>b;c;</a>',
				{ root: [[3, 3, '    ']] },
				['root: [<a>b;c;</a>]', 'a: [{    b;c;}]'],
			],
			[
				'the file, with text behind it',
				'<a>b;c;',
				{ root: [[7, 7, '\n']] },
				['root: [<a>b;c;]', 'a: [{b;c;\n}]'],
			],
			[
				'the file, over three levels',
				'<a>b;<b>c;d;</b></a>',
				{ root: [[3, 3, '  ']], a: [[8, 8, '    ']] },
				['root: [<a>b;<b>c;d;</b></a>]', 'a: [{  b;<b>c;d;</b>}]', 'b: [{    c;d;}]'],
			],
			[
				'a selection behind the edit',
				'<a>b;[c;</a>]',
				{ root: [[3, 3, '  ']] },
				['root: <a>b;[c;</a>]', 'a: {  b;[c;}]'],
			],
			[
				'a selection in front of the edit',
				'[<a>b;]c;</a>',
				{ root: [[7, 11, '</a>\n']] },
				['root: [<a>b;]c;</a>', 'a: [{b;]c;}'],
			],
			[
				'a selection around the edit',
				'[<a>b;]c;</a>',
				{ root: [[3, 3, '  ']] },
				['root: [<a>b;]c;</a>', 'a: [{  b;]c;}'],
			],
			[
				'a selection that gets shorter',
				'[<a>    b;]c;</a>',
				{ root: [[3, 7, '']] },
				['root: [<a>    b;]c;</a>', 'a: [{b;]c;}'],
			],
			[
				'text that is put at the start of a selection is not in it',
				'<a>b;[c;</a>]',
				{ root: [[5, 5, '\n']] },
				['root: <a>b;[c;</a>]', 'a: {b;\n[c;}]'],
			],
			[
				'text that is put at the end of a selection is not in it',
				'[<a>b;]c;</a>',
				{ root: [[5, 5, '\n']] },
				['root: [<a>b;]c;</a>', 'a: [{b;]\nc;}'],
			],
			[
				'text that is replaced up to the start of a selection is not in it',
				'<a>b; [c;</a>]',
				{ root: [[5, 6, '\n']] },
				['root: <a>b; [c;</a>]', 'a: {b;\n[c;}]'],
			],
			[
				'text that is replaced from the end of a selection is not in it',
				'[<a>b;] c;</a>',
				{ root: [[5, 6, '\n']] },
				['root: [<a>b;] c;</a>', 'a: [{b;]\nc;}'],
			],
			[
				'a selection in an edit of the whole code that changes white space',
				'<a>b;[c;<b>d;]e;</b></a>',
				{ a: [[1, 16, '\n b;\n c; <b>\n  d;\n  e;\n </b>\n']] },
				['a: {b;[c;<b>d;]e;</b>}', 'b: [{\n  d;]\n  e;\n }'],
			],
			[
				'a selection of lines that starts in an embedded code, in an edit of the whole code',
				'<a><b>c;\n[d;\n</b>e;\n]f;</a>',
				{ a: [[1, 19, '\n<b>\n  c;\n  d;\n</b>\ne;\nf;\n']] },
				['a: {<b>c;\n[d;\n</b>e;\n]f;}', 'b: {\n  c;\n  [d;\n}]'],
			],
			[
				'an edit across the start of a selection that changes more is in it as a whole',
				'<a>b;[c;</a>]',
				{ root: [[3, 7, 'b, c;']] },
				['root: <a>b;[c;</a>]', 'a: [{b, c;}]'],
			],
			[
				'an edit across the end of a selection that changes more is in it as a whole',
				'[<a>b;]c;</a>',
				{ root: [[3, 7, 'b, c;']] },
				['root: [<a>b;]c;</a>', 'a: [{b, c;}]'],
			],
			[
				'an empty code in the file',
				'<a></a>',
				{ root: [[0, 0, '\n']] },
				['root: [<a></a>]', 'a: [{}]'],
			],
			[
				'a cursor in a code',
				'<a>b;[]c;</a>',
				{},
				['a: {b;[]c;}'],
			],
			[
				'nothing of a code that a selection only touches',
				'[<a>]b;</a>',
				{},
				['root: [<a>]b;</a>'],
			],
		])('is asked for in the text that the code around left: %s', async (_title, text, edits, asked) => {
			expect(await getAsked(text, edits)).toEqual(asked);
		});

		it.each<[title: string, text: string, asked: string[]]>([
			['in a code', '<a>b;|c;</a>', ['a: {b;|c;}']],
			['at the end of a code', '<a>b;|</a>', ['a: {b;|}']],
			['in front of a code', '<a>|b;</a>', ['root: <a>|b;</a>']],
			['behind a line break in front of a code', '\n|<a>b;</a>', ['root: \n|<a>b;</a>']],
			['behind a line break in a code', '<a>\n|b;</a>', ['a: {\n|b;}']],
			['behind a code', '<a>b;</a>;|', ['root: <a>b;</a>;|']],
			['in the innermost of three codes', '<a>b;<b>c;|d;</b></a>', ['b: {c;|d;}']],
			['in the middle one of three codes', '<a>b;|<b>c;d;</b></a>', ['a: {b;|<b>c;d;</b>}']],
			['in a part of a code that is not formatted', '<x>b;|c;</x>', ['root: <x>b;|c;</x>']],
		])('asks for the code of the character that was typed: %s', async (_title, text, asked) => {
			expect(await getAsked(text)).toEqual(asked);
			// each code would move the position of the next one
			expect(await getAsked(text, { root: [[0, 0, '    ']], a: [[1, 1, '    ']] })).toEqual(asked);
		});
	});

	describe('codes of one level, `(code)`', () => {
		// The formatter of a code indents its lines by the level that it is given, and all but the last one by one more. One that starts
		// with `!` is put on one line.
		const format = async (marked: string, reverse = false) => {
			const uri = URI.parse('file:///a.vfile');
			const text = marked.replace(/[[\]]/g, '');
			const host = createHost({
				createVirtualCode(_fileName, text) {
					const embeddedCodes = [...text.matchAll(/(?<=\()[^()]+/g)].map(({ index, 0: code }): VirtualCode => ({
						id: `code_${index}`,
						languageId: 'code',
						text: code,
						mappings: [{
							virtualStart: 0,
							virtualEnd: code.length,
							originalStart: index,
							originalEnd: index + code.length,
							kind: SpanMapKind.Verbatim,
						}],
					}));
					return {
						id: 'root',
						languageId: 'root',
						text,
						mappings: [],
						embeddedCodes: reverse ? embeddedCodes.reverse() : embeddedCodes,
					};
				},
			});
			const service = createLanguageService(
				host,
				[{
					capabilities: { documentFormattingProvider: true },
					create: () => ({
						provideDocumentFormattingEdits(document, range, _options, codeOptions) {
							if (document.languageId !== 'code') {
								return;
							}
							const text = document.getText();
							return [...text.matchAll(/\n\t*/g)]
								.filter(({ index }) => document.offsetAt(range.start) <= index && index < document.offsetAt(range.end))
								.map(({ index, 0: indent }) => {
									const isLast = index + indent.length === text.length;
									return {
										range: { start: document.positionAt(index), end: document.positionAt(index + indent.length) },
										newText: text[0] === '!'
											? ' '
											: '\n' + '\t'.repeat(codeOptions!.initialIndentLevel + (isLast ? 0 : 1)),
									};
								});
						},
					}),
				}],
				{ workspaceFolders: [] },
			);
			host.set(uri, text);
			const document = TextDocument.create(uri.toString(), 'vfile', 0, text);
			const edits = await service.getDocumentFormattingEdits(
				uri,
				{ tabSize: 4, insertSpaces: false },
				marked.includes('[')
					? { start: document.positionAt(marked.indexOf('[')), end: document.positionAt(marked.indexOf(']') - 1) }
					: undefined,
				undefined,
			);
			return TextDocument.applyEdits(document, edits ?? []);
		};

		it.each<[title: string, text: string, formatted: string]>([
			[
				'on the line on which the one in front ends',
				'\t(\na\n) (\nb\n) (\nc\n)\n(\nd\n)',
				'\t(\n\t\ta\n\t) (\n\t\tb\n\t) (\n\t\tc\n\t)\n(\n\td\n)',
			],
			[
				'on a line that the one in front takes to its own',
				'\t(!\na\n) (!b) (\nc\n)',
				'\t(! a ) (!b) (\n\t\tc\n\t)',
			],
			[
				'in a selection that starts in the one in front',
				'\t(\n[a\n) (\nb\n)]',
				'\t(\na\n\t) (\n\t\tb\n\t)',
			],
			[
				'in a selection that starts behind the one in front',
				'\t(\na\n) [(\nb\n)]',
				'\t(\na\n) (\n\tb\n)',
			],
		])('are indented like the line that the ones in front leave: %s', async (_title, text, formatted) => {
			expect(await format(text)).toBe(formatted);
			// in the order of the source, not in that of the codes
			expect(await format(text, true)).toBe(formatted);
		});
	});

	describe('its answer', () => {
		const getEdits = async (text: string, newText: string) => {
			const uri = URI.parse('file:///a.vfile');
			const host = createHost({
				createVirtualCode: (_fileName, text) => ({
					id: 'root',
					languageId: 'root',
					text,
					mappings: [{
						virtualStart: 0,
						virtualEnd: text.length,
						originalStart: 0,
						originalEnd: text.length,
						kind: SpanMapKind.Verbatim,
					}],
				}),
			});
			const service = createLanguageService(
				host,
				[{
					capabilities: { documentFormattingProvider: true },
					create: () => ({
						provideDocumentFormattingEdits: document => [{
							range: { start: document.positionAt(0), end: document.positionAt(text.length) },
							newText,
						}],
					}),
				}],
				{ workspaceFolders: [] },
			);
			host.set(uri, text);
			const document = TextDocument.create(uri.toString(), 'vfile', 0, text);
			const edits =
				await service.getDocumentFormattingEdits(uri, { tabSize: 4, insertSpaces: true }, undefined, undefined)
					?? [];
			return {
				edits: edits.map(({ range, newText }) => [document.getText(range), newText]),
				text: TextDocument.applyEdits(document, edits),
			};
		};
		const lines = Array.from({ length: 20 }, (_, i) => `const name${i} = ${i};\n`).join('');

		it.each<[title: string, text: string, newText: string, edits: [text: string, newText: string][]]>([
			['nothing', 'a = 1;', 'a = 1;', []],
			['white space at two places', `a=1;\n${lines}b =   2;\n`, `a = 1;\n${lines}b = 2;\n`, [
				['', ' '],
				['', ' '],
				['  ', ''],
			]],
			['the indentation', '{\n\ta;\n\t\tb;\n}\n', '{\n\ta;\n\tb;\n}', [['\t', ''], ['\n', '']]],
			['a line break of two characters', 'a;\r\nb;\r\n', 'a;\nb;\r\n', [['\r\n', '\n']]],
			['characters at two places', `a = 'b'\n${lines}c = 'd'`, `a = "b";\n${lines}c = "d";`, [
				["'b'", '"b";'],
				["'d'", '"d";'],
			]],
			['a long text that is left out', `a;\n${lines}b;`, 'a;\nb;', [[lines, '']]],
			['a line that is put elsewhere', `${lines}import a;\n`, `import a;\n${lines}`, [
				['', 'import a;\n'],
				[';\nimport a', ''],
			]],
			['one of two halves of a character', '\u{1f600} a', '\u{1f601} a', [['\u{1f600}', '\u{1f601}']]],
			['all', 'a b c', '(d)\n', [['a b c', '(d)\n']]],
		])('is about what changes: %s', async (_title, text, newText, edits) => {
			expect(await getEdits(text, newText)).toEqual({ edits, text: newText });
		});

		it('makes the text of the formatters, whatever that is', async () => {
			let seed = 1;
			const random = (count: number) => (seed = seed * 48271 % 2147483647) % count;
			const parts = ['\r', '\n', '\r\n', ' ', '\t', 'a', 'b', '\u{1f600}', '\u{1f601}', '\ud83d', 'ab;ab;ab;ab;'];
			const createText = () => Array.from({ length: random(12) }, () => parts[random(parts.length)]);
			for (let i = 0; i < 1000; i++) {
				const text = createText();
				const newText = [...text];
				for (let count = random(4); count >= 0; count--) {
					newText.splice(random(newText.length + 1), random(3), ...createText().slice(0, 2));
				}
				expect((await getEdits(text.join(''), newText.join(''))).text).toBe(newText.join(''));
			}
		});
	});
});
