import { type MappedPosition, type Mapper, type SpanMapFeature, SpanMapFidelity } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import {
	isContentModified,
	type LanguageServiceContext,
	type LanguageServicePlugin,
	type LanguageServicePluginInstance,
	type MappedDocument,
	type SourceScript,
} from '../types';

/**
 * The plugins to ask for a feature: those whose capabilities declare it. A server announces its features by the same
 * declarations, so a function for a feature that its plugin does not declare is not called.
 */
export function getPlugins(
	context: LanguageServiceContext,
	declares: (capabilities: LanguageServicePlugin['capabilities']) => unknown,
) {
	return context.plugins.filter(([{ capabilities }, instance]) =>
		!context.disabledServicePlugins.has(instance) && declares(capabilities)
	);
}

export function documentFeatureWorker<T>(
	context: LanguageServiceContext,
	declares: Parameters<typeof getPlugins>[1],
	uri: URI,
	valid: (info: MappedDocument) => boolean,
	worker: (
		plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
		document: TextDocument,
	) => Thenable<T | null | undefined> | T | null | undefined,
	transformResult: (result: T, map?: MappedDocument) => T | undefined,
	combineResult?: (results: T[]) => T,
) {
	return languageFeatureWorker(
		context,
		declares,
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
	declares: Parameters<typeof getPlugins>[1],
	uri: URI,
	getRealDocParams: () => K,
	eachVirtualDocParams: (map: MappedDocument) => Generator<K>,
	worker: (
		plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
		document: TextDocument,
		params: K,
		map?: MappedDocument,
	) => Thenable<T | null | undefined> | T | null | undefined,
	transformResult: (result: T, map?: MappedDocument) => T | undefined,
	combineResult?: (results: T[]) => T,
) {
	const embedded = context.getEmbeddedDocument(uri);
	const sourceScript = embedded?.script ?? context.getScript(uri);
	if (!sourceScript) {
		return;
	}

	const plugins = getPlugins(context, declares);
	let results: T[] = [];

	if (embedded) {
		await docsWorker(embedded, false);
	}
	else if (sourceScript.generated) {
		for (const docs of getEmbeddedDocuments(context, sourceScript)) {
			if (results.length && !combineResult) {
				continue;
			}
			await docsWorker(docs, true);
		}
	}
	else {
		const { document } = sourceScript;
		const params = getRealDocParams();

		for (const plugin of plugins) {
			const embeddedResult = await safeCall(
				() => worker(plugin, document, params, undefined),
				`Language service plugin "${plugin[0].name}" (${
					context.plugins.indexOf(plugin)
				}) failed to provide document feature for ${document.uri}.`,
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

	async function docsWorker(docs: MappedDocument, transform: boolean) {
		for (const mappedArg of eachVirtualDocParams(docs)) {
			if (results.length && !combineResult) {
				continue;
			}

			for (const plugin of plugins) {
				if (results.length && !combineResult) {
					continue;
				}

				const embeddedResult = await safeCall(
					() => worker(plugin, docs.document, mappedArg, docs),
					`Language service plugin "${plugin[0].name}" (${
						context.plugins.indexOf(plugin)
					}) failed to provide document feature for ${docs.document.uri}.`,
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
		if (isContentModified(err)) {
			throw err;
		}
		console.warn(errorMsg, err);
	}
}

/** The generated documents of a script that the service plugins are asked about, each behind those embedded in it. */
export function getEmbeddedDocuments(context: LanguageServiceContext, { generated }: SourceScript) {
	return [...generated?.embeddedDocuments.values() ?? []]
		.filter(({ document }) => !context.disabledEmbeddedDocumentUris.has(document.uri));
}

/**
 * The source range of `range`; none if it maps with less than `fidelity`.
 *
 * Stricter than the map for a range over several segments: both of its edges have to be places in the source, as for
 * `toOriginalPosition`. The map gives an edge in generated text the nearest place, which is a guess: an edit must not go
 * there.
 */
export function getSourceRange(
	{ source, document, map }: MappedDocument,
	range: vscode.Range,
	feature?: SpanMapFeature,
	fidelity: Exclude<SpanMapFidelity, SpanMapFidelity.None> = SpanMapFidelity.Approximate,
): vscode.Range | undefined {
	const pos = document.offsetAt(range.start);
	const end = document.offsetAt(range.end);
	if (pos >= end) {
		const mapped = toOriginalPosition(map, pos, feature, fidelity);
		if (mapped.fidelity <= fidelity) {
			const position = source.positionAt(mapped.position);
			return { start: position, end: position };
		}
		return;
	}
	const mapped = map.virtualToOriginalSpan({ pos, end });
	if (mapped.fidelity > fidelity) {
		return;
	}
	const places = mapped.fidelity === SpanMapFidelity.Approximate
		? [toOriginalPosition(map, pos, feature), toOriginalPosition(map, end, feature)]
		: [lookUp(map, pos, feature)];
	if (places.every(place => place.fidelity !== SpanMapFidelity.None)) {
		// behind generated text, the map gives the end of the segment before that text
		const endsWithSegment = map.virtualToOriginalPosition(end - 1).fidelity !== SpanMapFidelity.None;
		return {
			start: source.positionAt(mapped.range.pos),
			end: source.positionAt(
				endsWithSegment ? mapped.range.end : Math.max(mapped.range.pos, places[places.length - 1].position),
			),
		};
	}
}

/**
 * The source range of a text edit; none unless one verbatim segment has all of `range`. Only there is an edit of the generated
 * text the same edit of the source.
 *
 * The features of the segment do not count, as in TypeScript 7.1: they say where a request starts and what it shows.
 */
export function getSourceEditRange(docs: MappedDocument, range: vscode.Range) {
	return getSourceRange(docs, range, undefined, SpanMapFidelity.Exact);
}

export function getSourcePosition(
	{ source, document, map }: MappedDocument,
	position: vscode.Position,
	feature?: SpanMapFeature,
): vscode.Position | undefined {
	const mapped = toOriginalPosition(map, document.offsetAt(position), feature);
	if (mapped.fidelity !== SpanMapFidelity.None) {
		return source.positionAt(mapped.position);
	}
}

export function* getGeneratedRanges(
	{ source, document, map }: MappedDocument,
	range: vscode.Range,
	feature: SpanMapFeature,
): Generator<vscode.Range> {
	const pos = source.offsetAt(range.start);
	const end = source.offsetAt(range.end);
	for (const mapped of map.originalToVirtualSpans({ pos, end }, feature)) {
		yield {
			start: document.positionAt(mapped.range.pos),
			end: document.positionAt(mapped.range.end),
		};
	}
}

export function* getGeneratedPositions(
	{ source, document, map }: MappedDocument,
	position: vscode.Position,
	feature: SpanMapFeature,
): Generator<vscode.Position> {
	for (const mapped of map.originalToVirtualPositions(source.offsetAt(position), feature)) {
		yield document.positionAt(mapped.position);
	}
}

/**
 * The map counts the end of a segment as generated text, or as the start of the last segment if that is an atom. Here it is
 * the end of the segment, where the cursor is behind a word: an empty edit, or an inlay hint, goes there. If another segment
 * starts at `position`, that one comes first, unless it maps with less than `fidelity`.
 */
function toOriginalPosition(
	map: Mapper,
	position: number,
	feature: SpanMapFeature | undefined,
	fidelity = SpanMapFidelity.Approximate,
): MappedPosition {
	const mapped = lookUp(map, position, feature);
	const last = map.segments[map.segments.length - 1];
	const isLastEnd = position === last?.virtualEnd && position !== last.virtualStart;
	if (mapped.fidelity <= fidelity && !isLastEnd) {
		return mapped;
	}
	return {
		position: map.virtualToOriginalSpan({ pos: position - 1, end: position }).range.end,
		fidelity: lookUp(map, position - 1, feature).fidelity,
	};
}

function lookUp(map: Mapper, position: number, feature: SpanMapFeature | undefined) {
	return feature === undefined
		? map.virtualToOriginalPosition(position)
		: map.virtualToOriginalPositionForFeature(position, feature);
}
