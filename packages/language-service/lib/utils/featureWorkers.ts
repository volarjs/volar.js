import type { CodeInformation, LinkedCodeMap, Mapper, SourceScript, VirtualCode } from '@volar/language-core';
import { getEmbeddedCodes, getMappers } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import {
	type EmbeddedDocument,
	isContentModified,
	type LanguageServiceContext,
	type LanguageServicePlugin,
	type LanguageServicePluginInstance,
	type NullableProviderResult,
} from '../types';
import { getEmbeddedDocumentOf, leadToVersion, toEmbeddedDocument } from './embeddedDocument';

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
	const embedded = context.getEmbeddedDocument(uri);
	const sourceScript = embedded?.script ?? context.getScript(uri);
	if (!sourceScript) {
		return;
	}

	let results: T[] = [];

	if (embedded) {
		await docsWorker([embedded.source, embedded.document, embedded.map], false);
	}
	else if (sourceScript.generated) {
		for (const docs of forEachEmbeddedDocument(context, sourceScript, sourceScript.generated.root)) {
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
		const embedded = getEmbeddedDocumentOf(docs[1]);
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
					() => {
						leadToVersion(embedded);
						return worker(plugin, docs[1], mappedArg, docs);
					},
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

/**
 * Asks each plugin about the whole workspace, and gives its answer to `cb` with the context to map it in.
 *
 * No plugin is given a version of a file here. Each reads the files when it gets to them, and its places are in the texts that they
 * have when it answers: each answer gets a context of its own, and `cb` does not wait.
 */
export async function workspaceFeatureWorker<T>(
	createContext: () => LanguageServiceContext,
	token: vscode.CancellationToken,
	worker: (instance: LanguageServicePluginInstance) => NullableProviderResult<T>,
	cb: (
		result: T,
		context: LanguageServiceContext,
		plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
	) => void,
) {
	const context = createContext();
	for (const [pluginIndex, plugin] of context.plugins.entries()) {
		if (context.disabledServicePlugins.has(plugin[1])) {
			continue;
		}
		if (token.isCancellationRequested) {
			break;
		}
		const result = await safeCall(
			() => worker(plugin[1]),
			`Language service plugin "${plugin[0].name}" (${pluginIndex}) failed to provide a feature for the workspace.`,
		);
		if (result) {
			cb(result, createContext(), plugin);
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

export function* forEachEmbeddedDocument(
	context: LanguageServiceContext,
	sourceScript: SourceScript<URI>,
	current: VirtualCode,
): Generator<DocumentsAndMap> {
	if (current.embeddedCodes) {
		for (const embeddedCode of current.embeddedCodes) {
			yield* forEachEmbeddedDocument(context, sourceScript, embeddedCode);
		}
	}
	if (hasEmbeddedDocument(context, sourceScript.id, sourceScript.generated!.root, current)) {
		const { source, document, map } = toEmbeddedDocument(context, sourceScript, current);
		yield [source, document, map];
	}
}

const reportedCodes = new WeakSet<VirtualCode>();

/** Whether `code`, embedded in `root`, is asked for features. One that has the ID of another would get those of that one. */
export function hasEmbeddedDocument(context: LanguageServiceContext, uri: URI, root: VirtualCode, code: VirtualCode) {
	const first = getEmbeddedCodes(root).get(code.id);
	if (first && first !== code) {
		if (!reportedCodes.has(code)) {
			reportedCodes.add(code);
			console.error(
				`Two codes that a language plugin generated from ${uri.toString()} have the ID "${code.id}" `
					+ `(${first.languageId} and ${code.languageId}): the second one is left out. Each needs an ID of its own.`,
			);
		}
		return false;
	}
	return !context.disabledEmbeddedDocumentUris.get(context.encodeEmbeddedDocumentUri(uri, code.id));
}

/**
 * The scripts that `code` has mappings for, in the versions that it was generated from.
 */
export function* forEachMappedScript(
	context: LanguageServiceContext,
	{ script, code, document }: EmbeddedDocument,
): Generator<DocumentsAndMap> {
	for (const [fileName, map] of getMappers(script, code)) {
		const mappedScript = fileName === script.fileName
			? script
			: [...script.associatedScripts.values()].find(associated => associated?.fileName === fileName);
		if (mappedScript) {
			yield [
				context.documents.get(mappedScript.id, mappedScript.languageId, mappedScript.snapshot),
				document,
				map,
			];
		}
	}
}

export function getSourceRange(
	docs: DocumentsAndMap,
	range: vscode.Range,
	filter?: (data: CodeInformation) => boolean,
) {
	for (const result of getSourceRanges(docs, range, filter)) {
		return result;
	}
}

export function getGeneratedRange(
	docs: DocumentsAndMap,
	range: vscode.Range,
	filter?: (data: CodeInformation) => boolean,
) {
	for (const result of getGeneratedRanges(docs, range, filter)) {
		return result;
	}
}

export function* getSourceRanges(
	[sourceDocument, embeddedDocument, map]: DocumentsAndMap,
	range: vscode.Range,
	filter?: (data: CodeInformation) => boolean,
) {
	for (
		const [mappedStart, mappedEnd] of map.toSourceRange(
			embeddedDocument.offsetAt(range.start),
			embeddedDocument.offsetAt(range.end),
			true,
			filter,
		)
	) {
		yield { start: sourceDocument.positionAt(mappedStart), end: sourceDocument.positionAt(mappedEnd) };
	}
}

export function* getGeneratedRanges(
	[sourceDocument, embeddedDocument, map]: DocumentsAndMap,
	range: vscode.Range,
	filter?: (data: CodeInformation) => boolean,
) {
	for (
		const [mappedStart, mappedEnd] of map.toGeneratedRange(
			sourceDocument.offsetAt(range.start),
			sourceDocument.offsetAt(range.end),
			true,
			filter,
		)
	) {
		yield { start: embeddedDocument.positionAt(mappedStart), end: embeddedDocument.positionAt(mappedEnd) };
	}
}

export function* getSourcePositions(
	[sourceDocument, embeddedDocument, map]: DocumentsAndMap,
	position: vscode.Position,
	filter: (data: CodeInformation) => boolean = () => true,
) {
	for (const mapped of map.toSourceLocation(embeddedDocument.offsetAt(position), filter)) {
		yield sourceDocument.positionAt(mapped[0]);
	}
}

export function* getGeneratedPositions(
	[sourceDocument, embeddedDocument, map]: DocumentsAndMap,
	position: vscode.Position,
	filter: (data: CodeInformation) => boolean = () => true,
) {
	for (const mapped of map.toGeneratedLocation(sourceDocument.offsetAt(position), filter)) {
		yield embeddedDocument.positionAt(mapped[0]);
	}
}

export function* getLinkedCodePositions(document: TextDocument, linkedMap: LinkedCodeMap, posotion: vscode.Position) {
	for (const linkedPosition of linkedMap.getLinkedOffsets(document.offsetAt(posotion))) {
		yield document.positionAt(linkedPosition);
	}
}
