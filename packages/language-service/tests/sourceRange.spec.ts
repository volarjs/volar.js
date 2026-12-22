import {
	defaultMapperFactory,
	type LanguagePlugin,
	type MapperFactory,
	SpanMapFeature,
	SpanMapFidelity,
	SpanMapKind,
	type SpanMapSegment,
} from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import {
	createLanguage,
	createLanguageService,
	createUriMap,
	type LanguageServicePluginInstance,
	type MappedDocument,
} from '../index';
import { NoneCancellationToken } from '../lib/utils/cancellation';
import { stringToSnapshot } from '../lib/utils/common';
import { getSourcePosition, getSourceRange } from '../lib/utils/featureWorkers';

const { SpanMap: TypeScriptSpanMap } = require('typescript-7/ast') as typeof import('typescript-7/ast', {
	with: { 'resolution-mode': 'import' },
});
const typescriptMapperFactory: MapperFactory = segments => new TypeScriptSpanMap(segments);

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

for (const [name, mapperFactory] of Object.entries({ defaultMapperFactory, typescriptMapperFactory })) {
	const docs: MappedDocument = {
		source: TextDocument.create('file:///source', 'source', 0, source),
		document: TextDocument.create('file:///generated', 'generated', 0, generated),
		map: mapperFactory(segments),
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

		it('maps a range up to the text of the source that generated text is in front of', () => {
			// `_` stands for a content that the generator left out
			const element: MappedDocument = {
				source: TextDocument.create('file:///source', 'source', 0, '<a>content</a>'),
				document: TextDocument.create('file:///generated', 'generated', 0, '<a>_</a>'),
				map: mapperFactory([[0, 3, 0], [4, 8, 10]].map(([virtualStart, virtualEnd, originalStart]) => ({
					virtualStart,
					virtualEnd,
					originalStart,
					originalEnd: originalStart + virtualEnd - virtualStart,
					kind: SpanMapKind.Verbatim,
				}))),
			};
			const rangeTo = (character: number) => ({ start: { line: 0, character: 0 }, end: { line: 0, character } });
			expect(getSourceRange(element, rangeTo(4))).toEqual(rangeTo(10));
		});

		it('maps a range that ends with generated text up to an empty segment, which says where it ends', () => {
			// `</ul>` stands for no text of the source, and the empty segment for the end of the element
			const element: MappedDocument = {
				source: TextDocument.create('file:///source', 'source', 0, 'ul a'),
				document: TextDocument.create('file:///generated', 'generated', 0, 'ul>a</ul>'),
				map: mapperFactory([[0, 2, 0], [3, 4, 3], [9, 9, 4]].map(([virtualStart, virtualEnd, originalStart]) => ({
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
	const languagePlugin: LanguagePlugin<URI> = {
		getLanguageId: () => 'test',
		createVirtualCode: () => ({
			id: 'root',
			languageId: 'generated',
			snapshot: stringToSnapshot(generated),
			mappings: segments,
		}),
	};
	const language = createLanguage<URI>([languagePlugin], createUriMap(), () => {});
	language.scripts.set(uri, stringToSnapshot(source), 'test');

	const generatedEnd = rangeOf(generated + '|');
	const sourceEnd = rangeOf(source + '|');

	function createService(instance: LanguageServicePluginInstance) {
		return createLanguageService(
			language,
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

	it('inserts a completion behind the atom', async () => {
		const service = createService({
			provideCompletionItems: document => ({
				isIncomplete: false,
				items: document.languageId === 'generated'
					? [{ label: '.member', textEdit: { newText: '.member', range: generatedEnd } }]
					: [],
			}),
		});
		const list = await service.getCompletionItems(uri, sourceEnd.start);
		expect(list.items.map(item => item.textEdit)).toEqual([{ newText: '.member', range: sourceEnd }]);
	});
});
