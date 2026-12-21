import { type LanguagePlugin, SpanMapFeature, SpanMapKind, type SpanMapSegment } from '@volar/language-core';
import { expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguage, createLanguageService, createUriMap, type LanguageServicePlugin } from '../index';
import { stringToSnapshot } from '../lib/utils/common';

const uri = URI.parse('file:///a.test');

/** The texts selected at each `|` of `marked`, in brackets. A segment with an `originalLength` is an atom. */
async function select(
	marked: string,
	generated: string,
	segments: [virtualStart: number, originalStart: number, length: number, originalLength?: number][],
	...answers: ((offset: number, text: string) => [start: number, end: number][])[]
) {
	const source = marked.replaceAll('|', '');
	const sourceDocument = TextDocument.create(uri.toString(), 'test', 0, source);
	const cursors = marked.split('|').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('').length);
	const languagePlugin: LanguagePlugin<URI> = {
		getLanguageId: () => 'test',
		createVirtualCode: () => ({
			id: 'root',
			languageId: 'generated',
			snapshot: stringToSnapshot(generated),
			mappings: segments.map(([virtualStart, originalStart, length, originalLength]): SpanMapSegment => ({
				virtualStart,
				virtualEnd: virtualStart + length,
				originalStart,
				originalEnd: originalStart + (originalLength ?? length),
				kind: originalLength === undefined ? SpanMapKind.Verbatim : SpanMapKind.Atom,
				features: SpanMapFeature.All,
			})),
		}),
	};
	const servicePlugins = answers.map((answer): LanguageServicePlugin => ({
		capabilities: { selectionRangeProvider: true },
		create: () => ({
			provideSelectionRanges: (document, positions) =>
				positions.map(position =>
					answer(document.offsetAt(position), document.getText()).reduceRight<vscode.SelectionRange | undefined>(
						(parent, [start, end]) => ({
							range: { start: document.positionAt(start), end: document.positionAt(end) },
							parent,
						}),
						undefined,
					)!
				),
		}),
	}));
	const language = createLanguage<URI>([languagePlugin], createUriMap(), () => {});
	language.scripts.set(uri, stringToSnapshot(source), 'test');
	const service = createLanguageService(language, servicePlugins, { workspaceFolders: [] });
	const result = await service.getSelectionRanges(uri, cursors.map(cursor => sourceDocument.positionAt(cursor)));
	return result?.map(first => {
		const texts: string[] = [];
		for (let current: vscode.SelectionRange | undefined = first; current; current = current.parent) {
			const start = sourceDocument.offsetAt(current.range.start);
			const end = sourceDocument.offsetAt(current.range.end);
			texts.push(`${source.slice(0, start)}[${source.slice(start, end)}]${source.slice(end)}`);
		}
		return texts;
	});
}

/** The word at the cursor, then the whole text. */
function wordAndText(offset: number, text: string): [number, number][] {
	const word = [...text.matchAll(/\w+/g)].find(({ index, 0: { length } }) =>
		index <= offset && offset <= index + length
	);
	return [...word ? [[word.index, word.index + word[0].length] as [number, number]] : [], [0, text.length]];
}

it('gives each cursor its own ranges, and the empty one to a cursor that has no place in the generated code', async () => {
	expect(await select('a|a -- b|b -- c|c', 'aa cc', [[0, 0, 2], [3, 12, 2]], wordAndText)).toEqual([
		['[aa] -- bb -- cc', '[aa -- bb -- cc]'],
		['aa -- b[]b -- cc'],
		['aa -- bb -- [cc]', '[aa -- bb -- cc]'],
	]);
});

it('gives the ranges of all services from the inner to the outer', async () => {
	expect(
		await select(
			'(a (b|))',
			'(a (b))',
			[[0, 0, 7]],
			() => [[4, 5], [1, 6], [0, 7]],
			() => [[3, 6]],
			// neither contains, nor is inside, the one of the service above
			() => [[2, 5]],
		),
	).toEqual([['(a ([b]))', '(a [(b)])', '([a (b)])', '[(a (b))]']]);
});

it('gives only ranges that hold a cursor in an atom, whose place in the generated code is its start', async () => {
	expect(await select('<a>x</a> bl|ank', '<a>x</a> _____', [[0, 0, 9], [9, 9, 5, 5]], () => [[0, 9], [0, 14]])).toEqual(
		[
			['[<a>x</a> blank]'],
		],
	);
	expect(await select('<a>x</a> bl|ank', '<a>x</a> _____', [[0, 0, 9], [9, 9, 5, 5]], () => [[9, 9]])).toEqual([
		['<a>x</a> bl[]ank'],
	]);
});

it('leaves out a range without a place in the source, and not those around it', async () => {
	// the parentheses are generated
	const segments: [number, number, number][] = [[0, 0, 2], [4, 2, 1], [7, 3, 2]];
	expect(await select('{ |a }', '{ ((a)) }', segments, () => [[3, 6], [0, 9]])).toEqual([['[{ a }]']]);
	expect(await select('{ |a }', '{ ((a)) }', segments, () => [[4, 5], [3, 6], [0, 9]])).toEqual([
		['{ [a] }', '[{ a }]'],
	]);
});
