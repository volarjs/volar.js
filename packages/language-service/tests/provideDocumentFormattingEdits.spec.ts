import {
	type IScriptSnapshot,
	type LanguagePlugin,
	SpanMapFeature,
	SpanMapKind,
	type SpanMapSegment,
	type VirtualCode,
} from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguage, createLanguageService, createUriMap, type LanguageServicePlugin } from '../index';

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

function setText(code: VirtualCode, snapshot: IScriptSnapshot) {
	const mappings: SpanMapSegment[] = [{
		virtualStart: 0,
		virtualEnd: snapshot.getLength(),
		originalStart: 0,
		originalEnd: snapshot.getLength(),
		kind: SpanMapKind.Verbatim,
		features: SpanMapFeature.Formatting,
	}];
	code.snapshot = snapshot;
	code.mappings = mappings;
	code.embeddedCodes = [{ id: 'inner', languageId: 'inner', snapshot, mappings }];
}

describe(`Test provideDocumentFormattingEdits()`, () => {
	it(`formats embedded code with a plugin that only accepts the document's own file name`, async () => {
		const uri = URI.parse('file:///a.vfile');
		const text = 'let  a   =  1;';

		// Like a host that hands the plugin only the files with its extensions, and a plugin that caches its
		// virtual codes by script ID and updates them in place.
		const virtualCodes = new Map<string, VirtualCode>();
		const languagePlugin: LanguagePlugin<URI> = {
			getLanguageId: id => id.path.endsWith('.vfile') ? 'vfile' : undefined,
			createVirtualCode(id, _languageId, snapshot) {
				if (!id.path.endsWith('.vfile')) {
					return;
				}
				let code = virtualCodes.get(id.toString());
				if (!code) {
					code = { id: 'root', languageId: 'vfile', snapshot, mappings: [] };
					virtualCodes.set(id.toString(), code);
				}
				setText(code, snapshot);
				return code;
			},
			disposeVirtualCode(id) {
				virtualCodes.delete(id.toString());
			},
		};
		const servicePlugin: LanguageServicePlugin = {
			capabilities: { documentFormattingProvider: true },
			create() {
				return {
					provideDocumentFormattingEdits(document) {
						if (document.languageId !== 'inner') {
							return;
						}
						return [{
							range: { start: document.positionAt(0), end: document.positionAt(document.getText().length) },
							newText: document.getText().replace(/ +/g, ' '),
						}];
					},
				};
			},
		};

		const language = createLanguage<URI>([languagePlugin], createUriMap(), () => {});
		const service = createLanguageService(language, [servicePlugin], { workspaceFolders: [] });
		const sourceScript = language.scripts.set(uri, snapshotOf(text), 'vfile')!;
		const root = sourceScript.generated!.root;

		const edits = await service.getDocumentFormattingEdits(
			uri,
			{ tabSize: 4, insertSpaces: true },
			undefined,
			undefined,
		);

		expect(TextDocument.applyEdits(TextDocument.create(uri.toString(), 'vfile', 0, text), edits ?? []))
			.toBe('let a = 1;');
		// the document's own virtual code is left as it was
		expect(sourceScript.generated!.root).toBe(root);
		expect(root.snapshot.getText(0, root.snapshot.getLength())).toBe(text);
		expect([...virtualCodes.keys()]).toEqual([uri.toString()]);
	});

	// formats `text` with `edits` of the document that the formatter sees
	const format = async (
		text: string,
		generated: string,
		mappings: [originalStart: number, virtualStart: number, length: number][],
		edits: [start: number, end: number, newText: string][],
	) => {
		const uri = URI.parse('file:///a.vfile');
		const languagePlugin: LanguagePlugin<URI> = {
			getLanguageId: () => 'vfile',
			createVirtualCode: () => ({
				id: 'root',
				languageId: 'vfile',
				snapshot: snapshotOf(text),
				mappings: [],
				embeddedCodes: [{
					id: 'inner',
					languageId: 'inner',
					snapshot: snapshotOf(generated),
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
		const language = createLanguage<URI>([languagePlugin], createUriMap(), () => {});
		const service = createLanguageService(language, [{
			capabilities: { documentFormattingProvider: true },
			create: () => ({
				provideDocumentFormattingEdits: document =>
					edits.map(([start, end, newText]) => ({
						range: { start: document.positionAt(start), end: document.positionAt(end) },
						newText,
					})),
			}),
		}], { workspaceFolders: [] });
		language.scripts.set(uri, snapshotOf(text), 'vfile');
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
});
