import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { type URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { isEqualRange, isInsideRange } from '../utils/common';
import { getGeneratedPositions, getSourceRange, languageFeatureWorker } from '../utils/featureWorkers';
import { transformSelectionRange } from '../utils/transform';

export function register(context: LanguageServiceContext) {
	return async (uri: URI, positions: vscode.Position[], token = NoneCancellationToken) => {
		// every list has one entry per position, undefined for a position without a place or a range
		const result = await languageFeatureWorker<(vscode.SelectionRange | undefined)[], (vscode.Position | undefined)[]>(
			context,
			capabilities => capabilities.selectionRangeProvider,
			uri,
			() => positions,
			function*(docs) {
				const places = positions.map(position => {
					for (const place of getGeneratedPositions(docs, position, SpanMapFeature.SelectionRanges)) {
						return place;
					}
				});
				if (places.some(place => place)) {
					yield places;
				}
			},
			async (plugin, document, places) => {
				if (token.isCancellationRequested) {
					return;
				}

				const askedPlaces = places.filter(place => !!place);
				const selectionRanges = await plugin[1].provideSelectionRanges?.(document, askedPlaces, token);
				if (!selectionRanges) {
					return;
				}
				if (selectionRanges.length !== askedPlaces.length) {
					console.error(
						'Selection ranges count should be equal to positions count:',
						plugin[0].name,
						selectionRanges.length,
						askedPlaces.length,
					);
					return;
				}

				let next = 0;
				return places.map(place => place && selectionRanges[next++]);
			},
			(data, docs) => {
				if (!docs) {
					return data;
				}
				return data.map(selectionRange =>
					selectionRange && transformSelectionRange(
						selectionRange,
						range => getSourceRange(docs, range, SpanMapFeature.SelectionRanges),
					)
				);
			},
			results => positions.map((position, i) => mergeSelectionRanges(position, results.map(ranges => ranges[i]))),
		);
		return result?.map((selectionRange, i) => selectionRange ?? { range: emptyRangeAt(positions[i]) });
	};
}

/**
 * The ranges that contain `position`, from the inner to the outer.
 *
 * An editor rejects the ranges of all cursors if one of them does not contain its cursor, or the range before it. A mapped
 * range may not: a cursor inside an atom is at the start of the atom in the generated code.
 */
function mergeSelectionRanges(position: vscode.Position, selectionRanges: (vscode.SelectionRange | undefined)[]) {
	const ranges: vscode.Range[] = [];
	for (let current of selectionRanges) {
		for (; current; current = current.parent) {
			if (isInsideRange(current.range, emptyRangeAt(position))) {
				ranges.push(current.range);
			}
		}
	}
	ranges.sort((a, b) => comparePositions(b.start, a.start) || comparePositions(a.end, b.end));

	const nested: vscode.Range[] = [];
	for (const range of ranges) {
		const inner = nested[nested.length - 1];
		if (!inner || isInsideRange(range, inner) && !isEqualRange(range, inner)) {
			nested.push(range);
		}
	}
	return nested.reduceRight<vscode.SelectionRange | undefined>((parent, range) => ({ range, parent }), undefined);
}

function emptyRangeAt(position: vscode.Position): vscode.Range {
	return { start: position, end: position };
}

function comparePositions(a: vscode.Position, b: vscode.Position) {
	return a.line - b.line || a.character - b.character;
}
