import { createScriptReader, type IScriptSnapshot, type LanguagePlugin, type VirtualCode } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import {
	createLanguageService,
	createUriMap,
	type LanguageServiceContext,
	type LanguageServicePlugin,
	type LanguageServicePluginInstance,
	TextDocument,
} from '../index';
import { stringToSnapshot } from '../lib/utils/common';

const uri = URI.parse('file:///a.lines');
const textOf = (snapshot: IScriptSnapshot) => snapshot.getText(0, snapshot.getLength());

// A code for each line of the file.
const languagePlugin: LanguagePlugin = {
	languages: { lines: ['.lines'] },
	createVirtualCode(_fileName, _languageId, snapshot) {
		let offset = 0;
		const text = textOf(snapshot);
		const embeddedCodes = text.split('\n').map((line, i): VirtualCode => {
			const code: VirtualCode = {
				id: `Line${i}`,
				languageId: 'line',
				text: line,
				mappings: [{
					sourceOffsets: [offset],
					generatedOffsets: [0],
					lengths: [line.length],
					data: { structure: true, format: true, completion: true },
				}],
			};
			offset += line.length + 1;
			return code;
		});
		return { id: 'root', languageId: 'root', text, mappings: [], embeddedCodes };
	},
};

function setup(
	text: string,
	...plugins: (Omit<LanguageServicePlugin, 'create'> & {
		create(context: LanguageServiceContext, edit: (text: string) => void): LanguageServicePluginInstance;
	})[]
) {
	let snapshot = stringToSnapshot(text);
	const getScript = createScriptReader(
		[languagePlugin],
		() => ({ id: uri, fileName: uri.path, snapshot }),
		URI.file,
		createUriMap(),
	);
	const edit = (text: string) => {
		snapshot = stringToSnapshot(text);
	};
	const service = createLanguageService(
		getScript,
		plugins.map(plugin => ({ ...plugin, create: context => plugin.create(context, edit) })),
		{ workspaceFolders: [] },
		{},
	);
	return { service, edit };
}

/** What a plugin finds for `document`, all of it as texts. */
function describeEmbedded(context: LanguageServiceContext, document: TextDocument) {
	const { script, code, source, map, ...embedded } = context.getEmbeddedDocument(document)!;
	expect(embedded.document).toBe(document);
	expect(script.generated!.embeddedCodes.get(code.id)).toBe(code);
	const [sourceOffset] = [...map.toSourceLocation(0)][0];
	return {
		code: code.text,
		script: textOf(script.snapshot),
		source: source.getText(),
		sourceAtStart: source.getText().slice(sourceOffset),
	};
}

describe('getEmbeddedDocument', () => {
	it('gives a plugin the code of the document that it is asked about, also if the file changed before', async () => {
		const found: unknown[] = [];
		const { service } = setup('a\nb', {
			capabilities: { foldingRangeProvider: true },
			create: (_context, edit) => ({
				async provideFoldingRanges() {
					await Promise.resolve();
					edit('new\nb2');
					return undefined;
				},
			}),
		}, {
			capabilities: { foldingRangeProvider: true },
			create: context => ({
				provideFoldingRanges(document) {
					// the way without it reads the file as it is now
					const [documentUri] = context.decodeEmbeddedDocumentUri(URI.parse(document.uri))!;
					found.push([
						document.getText(),
						describeEmbedded(context, document),
						textOf(context.getScript(documentUri)!.snapshot),
					]);
					return [];
				},
			}),
		});
		await service.getFoldingRanges(uri);

		expect(found).toEqual([
			['a', { code: 'a', script: 'a\nb', source: 'a\nb', sourceAtStart: 'a\nb' }, 'new\nb2'],
			['b', { code: 'b', script: 'a\nb', source: 'a\nb', sourceAtStart: 'b' }, 'new\nb2'],
		]);
	});

	it('leads from a document whose text stayed the same to the version that was read last', async () => {
		const documents: TextDocument[] = [];
		const { service, edit } = setup('a\nb', {
			capabilities: { foldingRangeProvider: true },
			create: () => ({
				provideFoldingRanges(document) {
					documents.push(document);
					return [];
				},
			}),
		});
		await service.getFoldingRanges(uri);
		edit('longer\nb');
		await service.getFoldingRanges(uri);

		const [a, b, longer, sameB] = documents;
		expect(sameB).toBe(b);
		expect(describeEmbedded(service.context, a).source).toBe('a\nb');
		expect(describeEmbedded(service.context, longer).source).toBe('longer\nb');
		expect(describeEmbedded(service.context, b)).toEqual({
			code: 'b',
			script: 'longer\nb',
			source: 'longer\nb',
			sourceAtStart: 'b',
		});
	});

	// the diagnostics that an editor still has from before a project is reloaded are told from others by it
	it('has the same version in the next language service of a file that did not change', () => {
		const versions = [0, 1].map(() => {
			const { service, edit } = setup('a\nb');
			const getVersions = () =>
				['Line0', 'Line1'].map(id =>
					service.context.getEmbeddedDocument(service.context.encodeEmbeddedDocumentUri(uri, id))!.document.version
				);
			const before = getVersions();
			edit('a\nc');
			return [before, getVersions()];
		});
		expect(versions[0]).toEqual([[0, 0], [0, 1]]);
		expect(versions[1]).toEqual(versions[0]);
	});

	it('takes the URI of a document, for the version that the file has now', () => {
		const { service: { context }, edit } = setup('a\nb');
		const embeddedUri = context.encodeEmbeddedDocumentUri(uri, 'Line1');
		expect(context.getEmbeddedDocument(embeddedUri)!.code.text).toBe('b');
		edit('a\nc');
		expect(context.getEmbeddedDocument(embeddedUri)!.document.getText()).toBe('c');
		edit('a');
		expect(context.getEmbeddedDocument(embeddedUri)).toBeUndefined();
	});

	it('is undefined for the file itself, and for a document that a plugin made', () => {
		const { service: { context } } = setup('a');
		const { document, source } = context.getEmbeddedDocument(context.encodeEmbeddedDocumentUri(uri, 'Line0'))!;
		expect(context.getEmbeddedDocument(uri)).toBeUndefined();
		expect(context.getEmbeddedDocument(source)).toBeUndefined();
		expect(context.getEmbeddedDocument(TextDocument.create(document.uri, 'line', 0, 'a'))).toBeUndefined();
	});

	it('has the code of a document that is formatted, in which the codes in its text are words', async () => {
		const found: unknown[] = [];
		const nested: LanguagePlugin = {
			languages: { nested: ['.nested'] },
			createVirtualCode(_fileName, _languageId, snapshot) {
				const createCode = (id: string, start: number): VirtualCode => ({
					id,
					languageId: id,
					text: textOf(snapshot).slice(start),
					mappings: [{
						sourceOffsets: [start],
						generatedOffsets: [0],
						lengths: [snapshot.getLength() - start],
						data: { format: true },
					}],
				});
				return { ...createCode('outer', 0), embeddedCodes: [createCode('inner', textOf(snapshot).indexOf('b'))] };
			},
		};
		const snapshot = stringToSnapshot('a b');
		const service = createLanguageService(
			createScriptReader([nested], () => ({ id: uri, fileName: '/a.nested', snapshot }), URI.file, createUriMap()),
			[{
				capabilities: { documentFormattingProvider: true },
				create: context => ({
					provideDocumentFormattingEdits(document, { start }) {
						found.push(describeEmbedded(context, document));
						return [{ range: { start, end: start }, newText: ' ' }];
					},
				}),
			}],
			{ workspaceFolders: [] },
			{},
		);
		const { document } = service.context.getEmbeddedDocument(service.context.encodeEmbeddedDocumentUri(uri, 'inner'))!;
		const edits = await service.getDocumentFormattingEdits(
			uri,
			{ insertSpaces: true, tabSize: 2 },
			undefined,
			undefined,
		);

		expect(TextDocument.applyEdits(TextDocument.create(uri.toString(), 'nested', 0, 'a b'), edits!)).toBe(' a  b');
		expect(found).toEqual([
			{ code: 'b', script: 'a b', source: 'a b', sourceAtStart: 'b' },
			{ code: 'a b', script: 'a b', source: 'a b', sourceAtStart: 'a b' },
		]);
		expect(describeEmbedded(service.context, document).source).toBe('a b');
	});
});
