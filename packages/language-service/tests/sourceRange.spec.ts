import {
	type LanguagePlugin,
	SpanMap,
	SpanMapFeature,
	SpanMapFidelity,
	SpanMapKind,
	type SpanMapSegment,
} from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguageService, type LanguageServicePluginInstance, type MappedDocument } from '../index';
import { NoneCancellationToken } from '../lib/utils/cancellation';
import { getSourceEditRange, getSourcePosition, getSourceRange } from '../lib/utils/featureWorkers';
import { createHost } from './host';

const { SpanMap: TypeScriptSpanMap } = require('typescript-7/ast') as typeof import('typescript-7/ast', {
	with: { 'resolution-mode': 'import' },
});

const source = 'first; second';
const generated = '(first) + (second) + renamed';
const segments: SpanMapSegment[] = [
	segmentOf('first', 'first'),
	segmentOf('second', 'second', SpanMapKind.Verbatim, SpanMapFeature.Hover),
	segmentOf('renamed', 'second', SpanMapKind.Atom),
];

function segmentOf(virtual: string, original: string, kind = SpanMapKind.Verbatim, features = SpanMapFeature.All) {
	const virtualStart = generated.indexOf(virtual);
	const originalStart = source.indexOf(original);
	return {
		virtualStart,
		virtualEnd: virtualStart + virtual.length,
		originalStart,
		originalEnd: originalStart + original.length,
		kind,
		features,
	};
}

/** The range between the two `|` of `marked`, or the empty one at its only `|`. */
function rangeOf(marked: string): vscode.Range {
	const start = marked.indexOf('|');
	const end = marked.replace('|', '').indexOf('|');
	const text = marked.replaceAll('|', '');
	expect([source, generated]).toContain(text);
	return { start: { line: 0, character: start }, end: { line: 0, character: end < 0 ? start : end } };
}

for (const [name, Map] of Object.entries({ SpanMap, TypeScriptSpanMap })) {
	const docs: MappedDocument = {
		source: TextDocument.create('file:///source', 'source', 0, source),
		document: TextDocument.create('file:///generated', 'generated', 0, generated),
		map: new Map(segments),
	};

	describe(`getSourceRange with ${name}`, () => {
		it('takes the end of a segment as a place in the source, also if generated text follows it', () => {
			expect(getSourceRange(docs, rangeOf('(first|) + (second) + renamed'))).toEqual(rangeOf('first|; second'));
			expect(getSourcePosition(docs, rangeOf('(first|) + (second) + renamed').start, SpanMapFeature.Rename))
				.toEqual(rangeOf('first|; second').start);
			expect(getSourcePosition(docs, rangeOf('(first) + (second|) + renamed').start, SpanMapFeature.Rename))
				.toBeUndefined();
			expect(getSourceRange(docs, rangeOf('(first) |+ (second) + renamed'))).toBeUndefined();
			expect(getSourceRange(docs, rangeOf('|(first) + (second) + renamed'))).toBeUndefined();
		});

		it('takes the end of the last segment as its end, not as its start', () => {
			expect(getSourceRange(docs, rangeOf('(first) + (second) + renamed|'))).toEqual(rangeOf('first; second|'));
		});

		it('does not guess a place for an edge in generated text', () => {
			expect(getSourceRange(docs, rangeOf('|(first|) + (second) + renamed'))).toBeUndefined();
			expect(getSourceRange(docs, rangeOf('(|first) +| (second) + renamed'))).toBeUndefined();
			expect(getSourceRange(docs, rangeOf('(first|) + (|second) + renamed'))).toBeUndefined();
		});

		it('maps a range over several segments, unless the caller wants one', () => {
			const range = rangeOf('(|first) + (second|) + renamed');
			expect(getSourceRange(docs, range)).toEqual(rangeOf('|first; second|'));
			expect(getSourceRange(docs, range, SpanMapFeature.Hover)).toEqual(rangeOf('|first; second|'));
			expect(getSourceRange(docs, range, SpanMapFeature.Rename)).toBeUndefined();
			expect(getSourceRange(docs, range, undefined, SpanMapFidelity.Atom)).toBeUndefined();
		});

		it('inserts at the end of a text, not at an atom that starts there', () => {
			// `b` is generated as `B`
			const docs: MappedDocument = {
				source: TextDocument.create('file:///source', 'source', 0, 'a b'),
				document: TextDocument.create('file:///generated', 'generated', 0, 'aB'),
				map: new Map([
					{ virtualStart: 0, virtualEnd: 1, originalStart: 0, originalEnd: 1, kind: SpanMapKind.Verbatim },
					{ virtualStart: 1, virtualEnd: 2, originalStart: 2, originalEnd: 3, kind: SpanMapKind.Atom },
				]),
			};
			const emptyRangeAt = (character: number) => ({ start: { line: 0, character }, end: { line: 0, character } });
			expect(getSourceEditRange(docs, emptyRangeAt(1))).toEqual(emptyRangeAt(1));
			expect(getSourceRange(docs, emptyRangeAt(1))).toEqual(emptyRangeAt(2));
			expect(getSourceEditRange(docs, emptyRangeAt(2))).toBeUndefined();
		});

		it('maps a range that ends with generated text up to the text before it, not to that of the next element', () => {
			// `</p>` stands for no text of the source
			const elements: MappedDocument = {
				source: TextDocument.create('file:///source', 'source', 0, 'p a  b'),
				document: TextDocument.create('file:///generated', 'generated', 0, 'p>a</p>b'),
				map: new Map([[0, 1, 0], [2, 3, 2], [7, 8, 5]].map(([virtualStart, virtualEnd, originalStart]) => ({
					virtualStart,
					virtualEnd,
					originalStart,
					originalEnd: originalStart + virtualEnd - virtualStart,
					kind: SpanMapKind.Verbatim,
				}))),
			};
			const rangeTo = (character: number) => ({ start: { line: 0, character: 0 }, end: { line: 0, character } });
			expect(getSourceRange(elements, rangeTo(7))).toEqual(rangeTo(3));
		});

		it('maps a range up to an empty segment between generated text', () => {
			// the content of `a` is not a part of the source for this document, but the range of a fold ends in it
			const element: MappedDocument = {
				source: TextDocument.create('file:///source', 'source', 0, '<a>content</a>'),
				document: TextDocument.create('file:///generated', 'generated', 0, '<a>content</a>'),
				map: new Map([[0, 3, 0], [8, 8, 8], [10, 14, 10]].map(([virtualStart, virtualEnd, originalStart]) => ({
					virtualStart,
					virtualEnd,
					originalStart,
					originalEnd: originalStart + virtualEnd - virtualStart,
					kind: SpanMapKind.Verbatim,
				}))),
			};
			const rangeTo = (character: number) => ({ start: { line: 0, character: 0 }, end: { line: 0, character } });
			expect(getSourceRange(element, rangeTo(8))).toEqual(rangeTo(8));
		});

		it('maps a range that ends with generated text up to an empty segment, which says where it ends', () => {
			// `</ul>` stands for no text of the source, and the empty segment for the end of the element
			const element: MappedDocument = {
				source: TextDocument.create('file:///source', 'source', 0, 'ul a'),
				document: TextDocument.create('file:///generated', 'generated', 0, 'ul>a</ul>'),
				map: new Map([[0, 2, 0], [3, 4, 3], [9, 9, 4]].map(([virtualStart, virtualEnd, originalStart]) => ({
					virtualStart,
					virtualEnd,
					originalStart,
					originalEnd: originalStart + virtualEnd - virtualStart,
					kind: SpanMapKind.Verbatim,
				}))),
			};
			const rangeTo = (character: number) => ({ start: { line: 0, character: 0 }, end: { line: 0, character } });
			expect(getSourceRange(element, rangeTo(9), SpanMapFeature.DocumentSymbols)).toEqual(rangeTo(4));
			expect(getSourceRange(element, rangeTo(8), SpanMapFeature.DocumentSymbols)).toBeUndefined();
		});
	});
}

describe('at the end of a file that ends with an atom', () => {
	const uri = URI.parse('file:///a.test');
	const languagePlugin: LanguagePlugin = {
		createVirtualCode: () => ({
			embeddedCodes: [{ id: 'code', languageId: 'generated', text: generated, mappings: segments }],
		}),
	};
	const host = createHost(languagePlugin);
	host.set(uri, source);

	const generatedEnd = rangeOf(generated + '|');
	const sourceEnd = rangeOf(source + '|');

	function createService(instance: LanguageServicePluginInstance) {
		return createLanguageService(
			host,
			[{ capabilities: { inlayHintProvider: {}, completionProvider: {} }, create: () => instance }],
			{ workspaceFolders: [] },
		);
	}

	it('shows an inlay hint behind the atom', async () => {
		const service = createService({
			provideInlayHints: document =>
				document.languageId === 'generated' ? [{ label: ': hint', position: generatedEnd.start }] : [],
		});
		const hints = await service.getInlayHints(uri, rangeOf(`|${source}|`), NoneCancellationToken);
		expect(hints?.map(hint => hint.position)).toEqual([sourceEnd.start]);
	});

	it('offers no completion that inserts behind the atom', async () => {
		const service = createService({
			provideCompletionItems: document => ({
				isIncomplete: false,
				items: document.languageId === 'generated'
					? [{ label: '.member', textEdit: { newText: '.member', range: generatedEnd } }]
					: [],
			}),
		});
		const list = await service.getCompletionItems(uri, sourceEnd.start);
		expect(list.items).toEqual([]);
	});
});
