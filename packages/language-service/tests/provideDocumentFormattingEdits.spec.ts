import type { CodeInformation, CodeMapping, IScriptSnapshot, LanguagePlugin, VirtualCode } from '@volar/language-core';
import { describe, expect, it, vi } from 'vitest';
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
		text,
		mappings: createMappings(text.length),
		embeddedCodes: [{
			id: 'inner',
			languageId: 'inner',
			text: text.slice(0, -1),
			mappings: createMappings(text.length - 1),
		}],
	};
}

describe(`Test provideDocumentFormattingEdits()`, () => {
	it(`has one formatter for each character, and formats the codes that the document has`, async () => {
		const uri = URI.parse('file:///a.vfile');
		const text = 'let   a   =  1;';

		let generated = 0;
		const languagePlugin: LanguagePlugin = {
			languages: { vfile: ['.vfile'] },
			createVirtualCode(_fileName, _languageId, snapshot) {
				generated++;
				return createCode(snapshot);
			},
		};
		const servicePlugin: LanguageServicePlugin = {
			capabilities: { documentFormattingProvider: true },
			create() {
				return {
					// one space less at each place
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
			.toBe('let  a  = 1;');
		expect(sourceScript.generated!.root).toBe(root);
		expect(generated).toBe(1);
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
				text,
				mappings: [],
				embeddedCodes: [{
					id: 'inner',
					languageId: 'inner',
					text: generated,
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
		expect(await format(text, generated, mappings, [[0, generated.length, 'a b c d']])).toBe('a b [code] c d');
		// an edit on each side
		const lastSpaces = generated.lastIndexOf('   ');
		expect(await format(text, generated, mappings, [[1, 4, ' '], [lastSpaces, lastSpaces + 3, ' ']]))
			.toBe('a b [code] c d');
	});

	it('changes the indentation of a line behind source text that is left out', async () => {
		// as pug has a value of several lines
		expect(
			await format('[ \\\n  a,  \\\n  b]', '[ \n  a,  \n  b]', [[0, 0, 2], [3, 2, 7], [11, 9, 5]], [
				[0, 14, '[\n\ta,\n\tb]'],
			]),
		).toBe('[ \\\n\ta,  \\\n\tb]');
	});

	it('leaves white space that is generated in another way and that the formatter did not change', async () => {
		expect(await format('a   b\r\nc   d', 'a   b\nc   d', [[0, 0, 5], [7, 6, 5]], [[0, 11, 'a b\nc d']]))
			.toBe('a b\r\nc d');
	});

	it('makes an edit of white space that starts in what is generated around the source', async () => {
		expect(await format('\nb;', '() => \nb;', [[0, 6, 3]], [[0, 9, '() =>\n\tb;']])).toBe('\n\tb;');
	});

	describe('a code with an expression, blank elsewhere', () => {
		const text = '<a>{ b }</a>';
		// what each formatter is asked for in `text`, in which `{ b }` is a code with the text of the file
		const getFormatted = async (start: number, end: number) => {
			const uri = URI.parse('file:///a.vfile');
			const copy = (id: string, start: number, end: number, embeddedCodes?: VirtualCode[]): VirtualCode => ({
				id,
				languageId: id,
				text: text.slice(start, end).padStart(end).padEnd(text.length),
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
			['the file', 0, text.length, ['expression', 'html']],
			['the braces', 3, 8, ['expression', 'html']],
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
		// each `<a>` holds a code `a`, which is generated between braces; of a code `x`, only the first character is formatted
		const createCodes = (text: string, start: number, end: number): VirtualCode[] =>
			[...text.slice(start, end).matchAll(/<(\w)>(.*?)(?:<\/\1>|$)/gs)].map(({ index, 1: id, 2: content }) => {
				const originalStart = start + index + `<${id}>`.length;
				const createMapping = (start: number, end: number, data: CodeInformation): CodeMapping => ({
					sourceOffsets: [originalStart + start],
					generatedOffsets: [1 + start],
					lengths: [end - start],
					data,
				});
				return {
					id,
					languageId: id,
					text: `{${content}}`,
					mappings: id === 'x'
						? [createMapping(0, 1, { format: true }), createMapping(1, content.length, { semantic: true })]
						: [createMapping(0, content.length, { format: true })],
					embeddedCodes: createCodes(text, originalStart, originalStart + content.length),
				};
			});

		// `[` and `]` are the ends of a range, `|` is a position; the file is mapped in pieces of `mappingLength`
		const setup = (marked: string, servicePlugin: LanguageServicePlugin, mappingLength = Infinity) => {
			const uri = URI.parse('file:///a.vfile');
			const text = marked.replace(/[[\]|]/g, '');
			const mappings: CodeMapping[] = [];
			for (let offset = 0; offset < text.length || !offset; offset += mappingLength) {
				mappings.push({
					sourceOffsets: [offset],
					generatedOffsets: [offset],
					lengths: [Math.min(mappingLength, text.length - offset)],
					data: { format: true },
				});
			}
			const languagePlugin: LanguagePlugin = {
				languages: { vfile: ['.vfile'] },
				createVirtualCode: () => ({
					id: 'root',
					languageId: 'root',
					text,
					mappings,
					embeddedCodes: createCodes(text, 0, text.length),
				}),
			};
			const script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
			const service = createLanguageService(() => script, [servicePlugin], { workspaceFolders: [] }, {});
			const document = TextDocument.create(uri.toString(), 'vfile', 0, text);
			const cursor = marked.indexOf('|');
			return {
				document,
				edits: service.getDocumentFormattingEdits(
					uri,
					{ tabSize: 4, insertSpaces: false },
					marked.includes('[')
						? { start: document.positionAt(marked.indexOf('[')), end: document.positionAt(marked.indexOf(']') - 1) }
						: undefined,
					cursor >= 0 ? { ch: text[cursor - 1], position: document.positionAt(cursor) } : undefined,
				),
			};
		};
		const readable = (text: string) => text.replace(/\ua78f/g, '·').replace(/\v/g, '␣');

		describe('the text and the range that a formatter is given', () => {
			const getAsked = async (marked: string) => {
				const asked: string[] = [];
				await setup(marked, {
					capabilities: {
						documentFormattingProvider: true,
						documentOnTypeFormattingProvider: { triggerCharacters: [';', '>', '\n'] },
					},
					create: () => ({
						provideDocumentFormattingEdits(document, { start, end }) {
							const text = document.getText();
							const [from, to] = [document.offsetAt(start), document.offsetAt(end)];
							asked.push(
								readable(`${document.languageId}: ${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`),
							);
							return undefined;
						},
						provideOnTypeFormattingEdits(document, position) {
							const offset = document.offsetAt(position);
							const text = document.getText();
							asked.push(readable(`${document.languageId}: ${text.slice(0, offset)}|${text.slice(offset)}`));
							// would move the position of the next one
							return [{ range: { start: document.positionAt(0), end: document.positionAt(0) }, newText: '    ' }];
						},
					}),
				}).edits;
				return asked;
			};

			it.each<[title: string, text: string, asked: string[]]>([
				['the file', '<a>b;c;</a>', ['a: [{b;c;}]', 'root: [<a>····</a>]']],
				['the file, over three levels', '<a>b;<b>c;d;</b></a>', [
					'b: [{c;d;}]',
					'a: [{b;<b>····</b>}]',
					'root: [<a>·············</a>]',
				]],
				['the file, with a code of several lines', '<a> b; c;\n\td;\r\n\n e; </a>', [
					'root: [<a>␣·····\n\t··\r\n\n ··␣</a>]',
					'a: [{ b; c;\n\td;\r\n\n e; }]',
				]],
				['a selection that starts in a code', '<a>b;[c;</a>]', ['a: {b;[c;}]', 'root: <a>····[</a>]']],
				['a selection that ends in a code', '[<a>b;]c;</a>', ['a: [{b;]c;}', 'root: [<a>]····</a>']],
				['a selection of lines that starts in a code', '<a><b>c;\n[d;\n</b>e;\n]f;</a>', [
					'a: {<b>··\n··\n[</b>e;]\nf;}',
					'b: {c;\n[d;\n}]',
				]],
				['an empty code in the file', '<a></a>', ['a: [{}]', 'root: [<a></a>]']],
				['a cursor in a code', '<a>b;[]c;</a>', ['a: {b;[]c;}']],
				['nothing of a code that a selection only touches', '[<a>]b;</a>', ['root: [<a>]··</a>']],
			])('%s', async (_title, text, asked) => {
				expect(await getAsked(text)).toEqual(asked);
			});

			it.each<[title: string, text: string, asked: string[]]>([
				['in a code', '<a>b;|c;</a>', ['a: {b;|c;}']],
				['at the end of a code', '<a>b;|</a>', ['a: {b;|}']],
				['in front of a code', '<a>|b;</a>', ['root: <a>|··</a>']],
				['behind a line break in front of a code', '\n|<a>b;</a>', ['root: \n|<a>··</a>']],
				['behind a line break in a code', '<a>\n|b;</a>', ['a: {\n|b;}']],
				['behind a code', '<a>b;</a>;|', ['root: <a>··</a>;|']],
				['in the innermost of three codes', '<a>b;<b>c;|d;</b></a>', ['b: {c;|d;}']],
				['in the middle one of three codes', '<a>b;|<b>c;d;</b></a>', ['a: {b;|<b>····</b>}']],
				['in a part of a code that is not formatted', '<x>b;|c;</x>', ['root: <x>·;|c;</x>']],
			])('of the character that was typed: %s', async (_title, text, asked) => {
				expect(await getAsked(text)).toEqual(asked);
			});
		});

		describe('what the formatters make of the file', () => {
			// `formatters` make a new text, by the ID of the code; it is one edit for the whole text
			const format = async (
				marked: string,
				formatters: Record<string, (text: string, indentLevel: number) => string>,
				mappingLength?: number,
			) => {
				const { document, edits } = setup(marked, {
					capabilities: { documentFormattingProvider: true },
					create: () => ({
						provideDocumentFormattingEdits: (document, _range, _options, codeOptions) =>
							formatters[document.languageId] && [{
								range: { start: document.positionAt(0), end: document.positionAt(document.getText().length) },
								newText: formatters[document.languageId](document.getText(), codeOptions!.initialIndentLevel),
							}],
					}),
				}, mappingLength);
				return TextDocument.applyEdits(document, await edits ?? []);
			};
			const oneBlank = (text: string) => text.replace(/ +/g, ' ');
			// each line in as many tabs as it is deep in the lines `(` and `)`
			const indent = (text: string) => {
				let depth = 0;
				return text.replace(/[ \t]*([^\s]*)[ \t]*(\r?\n|$)/g, (_match, line: string, lineBreak: string) => {
					depth -= line === ')' ? 1 : 0;
					const result = line && '\t'.repeat(depth) + line;
					depth += line === '(' ? 1 : 0;
					return result + lineBreak;
				});
			};

			it('keeps the code that has no formatter', async () => {
				expect(await format('<a>b;  c;\n  d;</a>  <a>e</a>', { root: oneBlank }))
					.toBe('<a>b;  c;\n  d;</a> <a>e</a>');
			});

			// what the formatter of the text around an `<a>`, and the one of the code in it, make of the ends of the code
			it.each<[title: string, text: string, root: string, a: string | undefined, formatted: string]>([
				['blanks that only the outer one writes', '<a>b</a>', ' b ', undefined, '<a> b </a>'],
				['blanks that the outer one writes in the place of others', '<a>   b</a>', ' b ', undefined, '<a> b </a>'],
				['blanks that the outer one takes away', '<a>  b </a>', 'b', undefined, '<a>b</a>'],
				['blanks that both write', '<a>b</a>', ' b ', '  b  ', '<a> b </a>'],
				['blanks that only the inner one writes', '<a>b</a>', '=', ' b ', '<a> b </a>'],
				['blanks that only the inner one takes away', '<a> b </a>', '=', 'b', '<a>b</a>'],
				['line breaks that only the outer one writes', '<a>b</a>', '\nb\n', undefined, '<a>\nb\n</a>'],
				['line breaks that the outer one writes, for an inner one without', '<a> b</a>', '\nb\n', 'b', '<a>\nb\n</a>'],
				['line breaks that the inner one indents', '<a>b</a>', '\nb\n', '\n\tb\n', '<a>\n\tb\n</a>'],
				['line breaks in the place of others', '<a>\n\n\nb</a>', '\nb\n', undefined, '<a>\nb\n</a>'],
				['line breaks that the inner one leaves out', '<a>\nb\n</a>', '=', 'b', '<a>\nb\n</a>'],
				['line breaks that the inner one makes blanks', '<a>\nb\n</a>', '=', ' b ', '<a> b </a>'],
			])(
				'has at the ends of a code, at the first run and at the second: %s',
				async (_title, text, root, a, formatted) => {
					const formatters = {
						root: (text: string) =>
							root === '=' ? text : text.replace(/<a>\s*(.*?)\s*<\/a>/, () => `<a>${root.replace('b', RegExp.$1)}</a>`),
						a: (text: string) => a === undefined ? text : `{${a}}`,
					};
					expect(await format(text, formatters)).toBe(formatted);
					expect(await format(formatted, formatters)).toBe(formatted);
				},
			);

			it('leaves out any other text that the outer formatter puts at the ends of a code', async () => {
				// as Prettier, which formats the content of a `<script>` too
				const root = (text: string) => text.replace('</a>', ';\n</a>').replace('  ', ' ');
				expect(await format('<a>b</a>  <b>c</b>', { root, a: text => text.replace('b', 'b;') }))
					.toBe('<a>b;\n</a> <b>c</b>');
			});

			it('gives a formatter the code in its text as wide as it will be', async () => {
				const addBlanks = (text: string) => text.replace(/ *\+ */, ' + ');
				const widths: string[] = [];
				const root = (text: string) => {
					widths.push(readable(text));
					return text;
				};
				expect(await format('<a>b  +  c</a> <b>d+e</b>', { root, a: addBlanks, b: addBlanks }))
					.toBe('<a>b + c</a> <b>d + e</b>');
				expect(widths).toEqual(['<a>·····</a> <b>·····</b>']);
			});

			it('gives a code that gets several lines the indentation that its line gets', async () => {
				const a = (text: string, level: number) =>
					text.replace(/b/, `\n${'\t'.repeat(level + 1)}b\n${'\t'.repeat(level)}`);
				expect(await format('<b>\n<a>b</a>\n</b>', { b: text => text.replace('<a>', '\t\t<a>'), a }))
					.toBe('<b>\n\t\t<a>\n\t\t\tb\n\t\t</a>\n</b>');
			});

			it('takes mappings that follow each other for one', async () => {
				const texts: string[] = [];
				const root = (text: string) => {
					texts.push(readable(text));
					return text.replace(/\s*(<\/?a>)\s*/g, ' $1 ');
				};
				expect(await format('b;  <a>\n\nc;\n</a>  d;', { root, a: () => '{ c; }' }, 1)).toBe('b; <a> c; </a> d;');
				expect(texts).toEqual(['b;  <a>\n\n··\n</a>  d;']);
			});

			it('makes no change of a formatter that moves the code in its text', async () => {
				const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
				expect(
					await format('<a>b;</a>  <b>c;d;</b>', {
						root: text => text.replace(/^(.*)  (.*)$/, '$2 $1'),
						a: () => '{b ;}',
					}),
				)
					.toBe('<a>b ;</a>  <b>c;d;</b>');
				expect(warn).toHaveBeenCalledTimes(1);
				warn.mockRestore();
			});

			it.each<[title: string, text: string, formatted: string]>([
				['a line', '(\n(\n[b;]\nc;\n)\n)', '(\n(\n\t\tb;\nc;\n)\n)'],
				['a line and its line break', '(\n(\n[b;\n]c;\n)\n)', '(\n(\n\t\tb;\nc;\n)\n)'],
				['a line and its line break of two characters', '(\r\n[b;\r\n]c;\r\n)', '(\r\n\tb;\r\nc;\r\n)'],
				['a line without its indentation', '(\n  [b;]\n  c;\n)', '(\n\tb;\n  c;\n)'],
				['a line behind empty ones', '(\n  \n\n[b;]\nc;\n)', '(\n  \n\n\tb;\nc;\n)'],
				[
					'from one code to another one',
					'(\n<a>\nb;\n[c;\n</a>\nd;]\ne;\n)',
					'(\n<a>\nb;\n\t\tc;\n\t</a>\n\td;\ne;\n)',
				],
			])('changes white space in the selected lines only: %s', async (_title, text, formatted) => {
				expect(await format(text, { root: indent, a: text => text.replace(/\n(?=.;)/g, '\n\t\t') })).toBe(formatted);
			});

			it('takes the changes of a formatter that changes more than white space elsewhere as a whole', async () => {
				const root = (text: string) => text.replace(/'/g, '"').replace(/;/g, ' ;');
				expect(await format(`['a;]\nb';`, { root })).toBe(`"a ;\nb" ;`);
			});
		});
	});

	describe('text that is mapped twice, `a=1`', () => {
		const text = 'a=1';
		const map = (generatedOffsets: number[]): CodeMapping[] => [{
			sourceOffsets: generatedOffsets.map(() => 0),
			generatedOffsets,
			lengths: generatedOffsets.map(() => text.length),
			data: { format: true },
		}];
		const code = (id: string, text: string, mappings: CodeMapping[]): VirtualCode => ({
			id,
			languageId: 'code',
			text,
			mappings,
		});

		it.each<[title: string, embeddedCodes: VirtualCode[], formatted: string[]]>([
			['by two codes', [code('one', text, map([0])), code('two', text, map([0]))], ['a=1']],
			['by one code', [code('one', `${text};${text}`, map([0, 4]))], ['a=1;a=1']],
		])('is formatted once: %s', async (_title, embeddedCodes, formatted) => {
			const uri = URI.parse('file:///a.vfile');
			const languagePlugin: LanguagePlugin = {
				languages: { vfile: ['.vfile'] },
				createVirtualCode: () => ({ id: 'root', languageId: 'root', text, embeddedCodes }),
			};
			const script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
			const texts: string[] = [];
			const service = createLanguageService(
				() => script,
				[{
					capabilities: { documentFormattingProvider: true },
					create: () => ({
						provideDocumentFormattingEdits(document) {
							if (document.languageId === 'code') {
								texts.push(document.getText());
								return [...document.getText().matchAll(/=/g)].map(({ index }) => ({
									range: { start: document.positionAt(index), end: document.positionAt(index + 1) },
									newText: ' = ',
								}));
							}
						},
					}),
				}],
				{ workspaceFolders: [] },
				{},
			);
			const edits = await service.getDocumentFormattingEdits(
				uri,
				{ tabSize: 4, insertSpaces: true },
				undefined,
				undefined,
			);
			expect(TextDocument.applyEdits(TextDocument.create(uri.toString(), 'vfile', 0, text), edits!)).toBe('a = 1');
			expect(texts).toEqual(formatted);
		});
	});

	describe('codes of one level, `(code)`', () => {
		// The formatter of a code indents its lines by the level that it is given, and all but the last one by one more. One that starts
		// with `!` is put on one line.
		const format = async (marked: string, reverse = false) => {
			const uri = URI.parse('file:///a.vfile');
			const text = marked.replace(/[[\]]/g, '');
			const languagePlugin: LanguagePlugin = {
				languages: { vfile: ['.vfile'] },
				createVirtualCode(_fileName, _languageId, snapshot) {
					const text = snapshot.getText(0, snapshot.getLength());
					const embeddedCodes = [...text.matchAll(/(?<=\()[^()]+/g)].map(({ index, 0: code }): VirtualCode => ({
						id: `code_${index}`,
						languageId: 'code',
						text: code,
						mappings: [{
							sourceOffsets: [index],
							generatedOffsets: [0],
							lengths: [code.length],
							data: { format: true },
						}],
					}));
					return {
						id: 'root',
						languageId: 'root',
						text,
						embeddedCodes: reverse ? embeddedCodes.reverse() : embeddedCodes,
					};
				},
			};
			const script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
			const service = createLanguageService(
				() => script,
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
				{},
			);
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
			const script = createSourceScript(
				[{ languages: { vfile: ['.vfile'] }, createVirtualCode: () => ({ id: 'root', languageId: 'root', text }) }],
				{ id: uri, fileName: uri.path, snapshot: snapshotOf(text) },
			);
			const service = createLanguageService(
				() => script,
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
				{},
			);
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

		it('has the line breaks of the file', async () => {
			expect(await getEdits('{\r\na;\r\n}\r\n', '{\n\ta;\n\n}')).toEqual({
				edits: [['', '\t'], ['', '\r\n'], ['\r\n', '']],
				text: '{\r\n\ta;\r\n\r\n}',
			});
		});

		it('makes the text of the formatters, whatever that is', async () => {
			const withoutCarriageReturns = (text: string) => text.replace(/\r\n/g, '\n');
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
				expect(withoutCarriageReturns((await getEdits(text.join(''), newText.join(''))).text))
					.toBe(withoutCarriageReturns(newText.join('')));
			}
		});
	});
});
