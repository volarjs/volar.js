import {
	type MappedPosition,
	type Mapper,
	type SourceScript,
	SpanMapFeature,
	SpanMapFidelity,
	type VirtualCode,
} from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import type { LanguageServiceContext, LanguageServicePlugin, LanguageServicePluginInstance } from '../types';

export type DocumentsAndMap = [
	sourceDocument: TextDocument,
	embeddedDocument: TextDocument,
	map: Mapper,
];

export function documentFeatureWorker<T>(
	context: LanguageServiceContext,
	uri: URI,
	valid: (info: DocumentsAndMap) => boolean,
	worker: (
		plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
		document: TextDocument,
	) => Thenable<T | null | undefined> | T | null | undefined,
	transformResult: (result: T, map?: DocumentsAndMap) => T | undefined,
	combineResult?: (results: T[]) => T,
) {
	return languageFeatureWorker(
		context,
		uri,
		() => void 0,
		function*(map) {
			if (valid(map)) {
				yield;
			}
		},
		worker,
		transformResult,
		combineResult,
	);
}

export async function languageFeatureWorker<T, K>(
	context: LanguageServiceContext,
	uri: URI,
	getRealDocParams: () => K,
	eachVirtualDocParams: (map: DocumentsAndMap) => Generator<K>,
	worker: (
		plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
		document: TextDocument,
		params: K,
		map?: DocumentsAndMap,
	) => Thenable<T | null | undefined> | T | null | undefined,
	transformResult: (result: T, map?: DocumentsAndMap) => T | undefined,
	combineResult?: (results: T[]) => T,
) {
	let sourceScript: SourceScript<URI> | undefined;
	const decoded = context.decodeEmbeddedDocumentUri(uri);
	if (decoded) {
		sourceScript = context.language.scripts.get(decoded[0]);
	}
	else {
		sourceScript = context.language.scripts.get(uri);
	}
	if (!sourceScript) {
		return;
	}

	let results: T[] = [];

	if (decoded) {
		const virtualCode = sourceScript.generated?.embeddedCodes.get(decoded[1]);
		if (virtualCode) {
			const docs: DocumentsAndMap = [
				context.documents.get(sourceScript.id, sourceScript.languageId, sourceScript.snapshot),
				context.documents.get(uri, virtualCode.languageId, virtualCode.snapshot),
				context.language.maps.get(virtualCode),
			];
			await docsWorker(docs, false);
		}
	}
	else if (sourceScript.generated) {
		for (const docs of getEmbeddedDocuments(context, sourceScript, sourceScript.generated.root)) {
			if (results.length && !combineResult) {
				continue;
			}
			await docsWorker(docs, true);
		}
	}
	else {
		const document = context.documents.get(uri, sourceScript.languageId, sourceScript.snapshot);
		const params = getRealDocParams();

		for (const [pluginIndex, plugin] of Object.entries(context.plugins)) {
			if (context.disabledServicePlugins.has(plugin[1])) {
				continue;
			}

			const embeddedResult = await safeCall(
				() => worker(plugin, document, params, undefined),
				`Language service plugin "${
					plugin[0].name
				}" (${pluginIndex}) failed to provide document feature for ${document.uri}.`,
			);
			if (!embeddedResult) {
				continue;
			}

			const result = transformResult(embeddedResult, undefined);
			if (!result) {
				continue;
			}

			results.push(result);

			if (!combineResult) {
				break;
			}
		}
	}

	if (combineResult && results.length > 0) {
		const combined = combineResult(results);
		return combined;
	}
	else if (results.length > 0) {
		return results[0];
	}

	async function docsWorker(docs: DocumentsAndMap, transform: boolean) {
		for (const mappedArg of eachVirtualDocParams(docs)) {
			if (results.length && !combineResult) {
				continue;
			}

			for (const [pluginIndex, plugin] of Object.entries(context.plugins)) {
				if (context.disabledServicePlugins.has(plugin[1])) {
					continue;
				}

				if (results.length && !combineResult) {
					continue;
				}

				const embeddedResult = await safeCall(
					() => worker(plugin, docs[1], mappedArg, docs),
					`Language service plugin "${plugin[0].name}" (${pluginIndex}) failed to provide document feature for ${
						docs[1].uri
					}.`,
				);
				if (!embeddedResult) {
					continue;
				}
				if (transform) {
					const mappedResult = transformResult(embeddedResult, docs);
					if (mappedResult) {
						results.push(mappedResult);
					}
				}
				else {
					results.push(embeddedResult);
				}
			}
		}
	}
}

export async function safeCall<T>(cb: () => Thenable<T> | T, errorMsg?: string) {
	try {
		return await cb();
	}
	catch (err) {
		console.warn(errorMsg, err);
	}
}

/**
 * The generated documents of a script, each behind those embedded in it. They are all taken at once, as an edit of the
 * source while a plugin is waited for changes the script: the map of a code generated before the edit does not fit it.
 */
export function getEmbeddedDocuments(
	context: LanguageServiceContext,
	sourceScript: SourceScript<URI>,
	current: VirtualCode,
): DocumentsAndMap[] {
	const documents = (current.embeddedCodes ?? []).flatMap(code => getEmbeddedDocuments(context, sourceScript, code));
	const embeddedDocumentUri = context.encodeEmbeddedDocumentUri(sourceScript.id, current.id);
	if (!context.disabledEmbeddedDocumentUris.get(embeddedDocumentUri)) {
		documents.push([
			context.documents.get(sourceScript.id, sourceScript.languageId, sourceScript.snapshot),
			context.documents.get(embeddedDocumentUri, current.languageId, current.snapshot),
			context.language.maps.get(current),
		]);
	}
	return documents;
}

/**
 * The source range of `range`; none if it maps with less than `fidelity`.
 *
 * Stricter than the map for a range over several segments: both of its edges have to be places in the source, as for
 * `toOriginalPosition`. The map gives an edge in generated text the nearest place, which is a guess: an edit must not go
 * there.
 */
export function getSourceRange(
	[sourceDocument, embeddedDocument, map]: DocumentsAndMap,
	range: vscode.Range,
	feature?: SpanMapFeature,
	fidelity = SpanMapFidelity.Approximate,
): vscode.Range | undefined {
	const pos = embeddedDocument.offsetAt(range.start);
	const end = embeddedDocument.offsetAt(range.end);
	if (pos >= end) {
		const mapped = toOriginalPosition(map, pos, feature);
		if (mapped.fidelity !== SpanMapFidelity.None && mapped.fidelity <= fidelity) {
			const position = sourceDocument.positionAt(mapped.position);
			return { start: position, end: position };
		}
		return;
	}
	const mapped = map.virtualToOriginalSpan({ pos, end });
	if (mapped.fidelity === SpanMapFidelity.None || mapped.fidelity > fidelity) {
		return;
	}
	const places = mapped.fidelity === SpanMapFidelity.Approximate
		? [toOriginalPosition(map, pos, feature), toOriginalPosition(map, end, feature)]
		: [lookUp(map, pos, feature)];
	if (places.every(place => place.fidelity !== SpanMapFidelity.None)) {
		// behind generated text, the map gives the end of the segment before that text
		const endsWithSegment = map.virtualToOriginalPosition(end - 1).fidelity !== SpanMapFidelity.None;
		return {
			start: sourceDocument.positionAt(mapped.range.pos),
			end: sourceDocument.positionAt(
				endsWithSegment ? mapped.range.end : Math.max(mapped.range.pos, places[places.length - 1].position),
			),
		};
	}
}

export function getSourcePosition(
	[sourceDocument, embeddedDocument, map]: DocumentsAndMap,
	position: vscode.Position,
	feature?: SpanMapFeature,
): vscode.Position | undefined {
	const mapped = toOriginalPosition(map, embeddedDocument.offsetAt(position), feature);
	if (mapped.fidelity !== SpanMapFidelity.None) {
		return sourceDocument.positionAt(mapped.position);
	}
}

export function* getGeneratedRanges(
	[sourceDocument, embeddedDocument, map]: DocumentsAndMap,
	range: vscode.Range,
	feature: SpanMapFeature,
): Generator<vscode.Range> {
	const pos = sourceDocument.offsetAt(range.start);
	const end = sourceDocument.offsetAt(range.end);
	for (const mapped of map.originalToVirtualSpans({ pos, end }, feature)) {
		yield {
			start: embeddedDocument.positionAt(mapped.range.pos),
			end: embeddedDocument.positionAt(mapped.range.end),
		};
	}
}

export function* getGeneratedPositions(
	[sourceDocument, embeddedDocument, map]: DocumentsAndMap,
	position: vscode.Position,
	feature: SpanMapFeature,
): Generator<vscode.Position> {
	for (const mapped of map.originalToVirtualPositions(sourceDocument.offsetAt(position), feature)) {
		yield embeddedDocument.positionAt(mapped.position);
	}
}

/**
 * The map counts the end of a segment as generated text, or as the start of the last segment if that is an atom. Here it is
 * the end of the segment, where the cursor is behind a word: an empty edit, or an inlay hint, goes there.
 */
function toOriginalPosition(map: Mapper, position: number, feature: SpanMapFeature | undefined): MappedPosition {
	const mapped = lookUp(map, position, feature);
	const last = map.segments[map.segments.length - 1];
	const isLastEnd = position === last?.virtualEnd && position !== last.virtualStart;
	if (mapped.fidelity !== SpanMapFidelity.None && !isLastEnd) {
		return mapped;
	}
	const { fidelity } = lookUp(map, position - 1, feature);
	return { position: map.virtualToOriginalSpan({ pos: position - 1, end: position }).range.end, fidelity };
}

function lookUp(map: Mapper, position: number, feature: SpanMapFeature | undefined) {
	return feature === undefined
		? map.virtualToOriginalPosition(position)
		: map.virtualToOriginalPositionForFeature(position, feature);
}
