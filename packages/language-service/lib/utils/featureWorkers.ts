import { type MappedPosition, type Mapper, type SpanMapFeature, SpanMapFidelity } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import { leadToVersion, mapToItself } from '../sourceScript';
import {
	isContentModified,
	type LanguageServiceContext,
	type LanguageServicePlugin,
	type LanguageServicePluginInstance,
	type MappedDocument,
	type NullableProviderResult,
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
	valid: (docs: MappedDocument) => boolean,
	worker: (
		plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
		document: TextDocument,
		docs: MappedDocument,
	) => Thenable<T | null | undefined> | T | null | undefined,
	transformResult: (result: T, docs: MappedDocument) => T | undefined,
	combineResult?: (results: T[]) => T,
) {
	return languageFeatureWorker(
		context,
		declares,
		uri,
		function*(docs) {
			if (valid(docs)) {
				yield;
			}
		},
		(plugin, document, _params, docs) => worker(plugin, document, docs),
		transformResult,
		combineResult,
	);
}

export async function languageFeatureWorker<T, K>(
	context: LanguageServiceContext,
	declares: Parameters<typeof getPlugins>[1],
	uri: URI,
	eachDocumentParams: (docs: MappedDocument) => Iterable<K>,
	worker: (
		plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
		document: TextDocument,
		params: K,
		docs: MappedDocument,
	) => Thenable<T | null | undefined> | T | null | undefined,
	transformResult: (result: T, docs: MappedDocument) => T | undefined,
	combineResult?: (results: T[]) => T,
) {
	const plugins = getPlugins(context, declares);
	const results: T[] = [];

	for (const docs of getDocuments(context, uri)) {
		for (const params of eachDocumentParams(docs)) {
			for (const plugin of plugins) {
				const result = await askPlugin(
					docs,
					() => worker(plugin, docs.document, params, docs),
					`Language service plugin "${plugin[0].name}" (${
						context.plugins.indexOf(plugin)
					}) failed to provide document feature for ${docs.document.uri}.`,
				);
				const mappedResult = result ? transformResult(result, docs) : undefined;
				if (!mappedResult) {
					continue;
				}
				if (!combineResult) {
					return mappedResult;
				}
				results.push(mappedResult);
			}
		}
	}

	if (combineResult && results.length) {
		return combineResult(results);
	}
}

/**
 * Asks each plugin about the whole workspace, and gives its answer to `cb` with the context to map it in.
 *
 * No plugin is given a version of a file here. Each reads the files when it gets to them, and its places are in the texts that they
 * have when it answers: each answer gets a context of its own, and `cb` does not wait.
 */
export async function workspaceFeatureWorker<T>(
	createContext: () => LanguageServiceContext,
	declares: Parameters<typeof getPlugins>[1],
	token: vscode.CancellationToken,
	worker: (instance: LanguageServicePluginInstance) => NullableProviderResult<T>,
	cb: (
		result: T,
		context: LanguageServiceContext,
		plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
	) => void,
) {
	const context = createContext();
	for (const plugin of getPlugins(context, declares)) {
		if (token.isCancellationRequested) {
			break;
		}
		const result = await safeCall(
			() => worker(plugin[1]),
			`Language service plugin "${plugin[0].name}" (${
				context.plugins.indexOf(plugin)
			}) failed to provide a feature for the workspace.`,
		);
		if (result) {
			cb(result, createContext(), plugin);
		}
	}
}

/**
 * Calls a plugin about the document of `docs`, which leads to the version of this request: another request may have asked about it for
 * another version while the plugin before this one waited. A worker that waits before it calls its plugin does the same with
 * `leadToVersion`.
 */
export function askPlugin<T>(docs: MappedDocument, cb: () => Thenable<T> | T, errorMsg: string) {
	leadToVersion(docs);
	return safeCall(cb, errorMsg);
}

async function safeCall<T>(cb: () => Thenable<T> | T, errorMsg: string) {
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

/**
 * The documents that the service plugins are asked about for `uri`: those of a file, or the one that is generated, which is its own
 * source then, as Volar Labs asks at places of the generated text.
 */
export function getDocuments(context: LanguageServiceContext, uri: URI): MappedDocument[] {
	if (context.decodeEmbeddedDocumentUri(uri)) {
		const embedded = context.getEmbeddedDocument(uri);
		return embedded ? [mapToItself(embedded.document)] : [];
	}
	return [...context.getScript(uri)?.documents.values() ?? []]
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
	if (source === document) {
		// To look up each place of a long outline takes longer than to make it.
		return range;
	}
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
		// Behind generated text the map gives the end of the segment before that text, unless the generator says where it ends.
		const endMark = findEmptySegment(map, end)?.originalStart;
		return {
			start: source.positionAt(mapped.range.pos),
			end: source.positionAt(endMark === undefined ? mapped.range.end : Math.max(mapped.range.end, endMark)),
		};
	}
}

/** The segment at `position` that has no text. It stands for the place in the source where generated text before it ends. */
function findEmptySegment({ segments }: Mapper, position: number) {
	let low = 0;
	let high = segments.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (segments[middle].virtualStart < position) {
			low = middle + 1;
		}
		else {
			high = middle;
		}
	}
	const segment = segments[low];
	return segment?.virtualEnd === position ? segment : undefined;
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
