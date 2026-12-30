import { getDiagnosticSource, isDiagnosticsEnabled, shouldReportDiagnostics } from '@volar/language-core';
import type * as ts from 'typescript';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { hashDocument, sleep } from '../utils/common';
import * as dedupe from '../utils/dedupe';
import { leadToVersion } from '../utils/embeddedDocument';
import {
	documentFeatureWorker,
	type DocumentsAndMap,
	forEachMappedScript,
	getSourceRange,
} from '../utils/featureWorkers';
import { createUriMap } from '../utils/uriMap';

export interface ServiceDiagnosticData {
	uri: string;
	/** `hashDocument` of the document that it is about. */
	documentHash: number;
	original: Pick<vscode.Diagnostic, 'data'>;
	isFormat: boolean;
	pluginIndex: number;
	documentUri: string;
}

interface Cache {
	snapshot?: ts.IScriptSnapshot;
	document?: TextDocument;
	errors: vscode.Diagnostic[];
}

type CacheMap = Map<
	number,
	Map<
		string,
		{
			documentVersion: number;
			errors: vscode.Diagnostic[];
		}
	>
>;

export const errorMarkups = createUriMap<{
	error: vscode.Diagnostic;
	markup: vscode.MarkupContent;
}[]>();

/** What the requests of a language service keep for the ones after them. */
export function createState() {
	const lastResponses = createUriMap<
		{
			semantic: Cache;
			syntactic: Cache;
		}
	>();
	const cacheMaps = {
		semantic: new Map() as CacheMap,
		syntactic: new Map() as CacheMap,
	};

	return {
		lastResponses,
		cacheMaps,
		clear() {
			lastResponses.clear();
			cacheMaps.semantic.clear();
			cacheMaps.syntactic.clear();
		},
	};
}

export function register(context: LanguageServiceContext, { lastResponses, cacheMaps } = createState()) {
	return async (
		uri: URI,
		response?: (result: vscode.Diagnostic[]) => void,
		token = NoneCancellationToken,
	) => {
		const embedded = context.getEmbeddedDocument(uri);
		const script = embedded ? undefined : context.getScript(uri);
		const requestedDocument = embedded?.document
			?? (script && context.documents.get(uri, script.languageId, script.snapshot));
		if (!requestedDocument) {
			return [];
		}

		const document = requestedDocument;
		// This request goes on from what the one before it has, and the next one from this. One that is still busy with an earlier
		// text keeps its own.
		const before = lastResponses.get(uri);
		const lastResponse = { semantic: copyCache(before?.semantic), syntactic: copyCache(before?.syntactic) };
		lastResponses.set(uri, lastResponse);

		let updateCacheRangeFailed = false;
		let errorsUpdated = false;
		let lastCheckCancelAt = 0;

		for (const cache of Object.values(lastResponse)) {
			const oldSnapshot = cache.snapshot;
			const oldDocument = cache.document;
			const change = oldSnapshot && script?.snapshot.getChangeRange(oldSnapshot);

			cache.snapshot = script?.snapshot;
			cache.document = document;

			if (!updateCacheRangeFailed && oldDocument && change) {
				const changeRange = {
					range: {
						start: oldDocument.positionAt(change.span.start),
						end: oldDocument.positionAt(change.span.start + change.span.length),
					},
					newEnd: document.positionAt(change.span.start + change.newLength),
				};
				for (const error of cache.errors) {
					if (!updateRange(error.range, changeRange)) {
						updateCacheRangeFailed = true;
						break;
					}
				}
			}
		}

		await worker('syntactic', cacheMaps.syntactic, lastResponse.syntactic);
		processResponse();
		await worker('semantic', cacheMaps.semantic, lastResponse.semantic);

		return collectErrors();

		function processResponse() {
			if (errorsUpdated && !updateCacheRangeFailed) {
				response?.(collectErrors());
				errorsUpdated = false;
			}
		}

		function collectErrors() {
			return [
				...getPluginDiagnostics(),
				...Object.values(lastResponse).flatMap(({ errors }) => errors),
			];
		}

		/**
		 * The errors that the language plugin found in the script. Only if the project has TypeScript: the server beside a
		 * TypeScript plugin has not, and there the TypeScript plugin reports them, as the type errors.
		 */
		function getPluginDiagnostics(): vscode.Diagnostic[] {
			// declared by `@volar/typescript`
			const { typescript } = context.project as { typescript?: object };
			const generated = typescript && !embedded && context.getScript(uri)?.generated;
			if (!generated) {
				return [];
			}
			const source = getDiagnosticSource(generated.languagePlugin, document.languageId);
			return (generated.root.diagnostics ?? []).map(({ messageText, start, length, code }) => ({
				range: { start: document.positionAt(start), end: document.positionAt(start + length) },
				severity: 1 satisfies typeof vscode.DiagnosticSeverity.Error,
				message: messageText,
				code,
				source,
			}));
		}

		async function worker(
			kind: 'syntactic' | 'semantic',
			cacheMap: CacheMap,
			cache: Cache,
		) {
			const result = await documentFeatureWorker(
				context,
				uri,
				docs => docs[2].mappings.some(mapping => isDiagnosticsEnabled(mapping.data)),
				async (plugin, document) => {
					const interFileDependencies = plugin[0].capabilities.diagnosticProvider?.interFileDependencies;
					if (kind === 'semantic' !== interFileDependencies) {
						return;
					}

					const embedded = context.getEmbeddedDocument(document);
					// Lets the host handle what arrived while the plugins before were busy: the cancellation of this request, and
					// other requests. A host that gives no token, as the checker, has neither.
					if (token !== NoneCancellationToken && Date.now() - lastCheckCancelAt >= 10) {
						await sleep(10);
						lastCheckCancelAt = Date.now();
					}
					if (token.isCancellationRequested) {
						return;
					}

					const pluginIndex = context.plugins.indexOf(plugin);
					const pluginCache = cacheMap.get(pluginIndex) ?? cacheMap.set(pluginIndex, new Map()).get(pluginIndex)!;
					const cache = pluginCache.get(document.uri);

					if (!interFileDependencies && cache && cache.documentVersion === document.version) {
						return cache.errors;
					}

					leadToVersion(embedded);
					const errors = await plugin[1].provideDiagnostics?.(document, token) || [];

					const documentHash = errors.length ? hashDocument(document) : 0;
					errors.forEach(error => {
						error.data = {
							uri: uri.toString(),
							documentHash,
							pluginIndex: pluginIndex,
							isFormat: false,
							original: {
								data: error.data,
							},
							documentUri: document.uri,
						} satisfies ServiceDiagnosticData;
					});

					errorsUpdated = true;

					pluginCache.set(document.uri, {
						documentVersion: document.version,
						errors,
					});

					return errors;
				},
				(errors, map) => {
					return errors
						.map(error => transformDiagnostic(context, error, map))
						.filter(error => !!error);
				},
				arr => dedupe.withDiagnostics(arr.flat()),
			);
			// no plugin was asked, if there is no code to ask about any more
			if (!token.isCancellationRequested) {
				cache.errors = result ?? [];
			}
		}
	};
}

/** With ranges of its own, which are moved for the next text. */
function copyCache(cache: Cache | undefined): Cache {
	return {
		...cache,
		errors: cache?.errors.map(error => ({
			...error,
			range: { start: { ...error.range.start }, end: { ...error.range.end } },
		})) ?? [],
	};
}

export function transformDiagnostic(
	context: LanguageServiceContext,
	error: vscode.Diagnostic,
	docs: DocumentsAndMap | undefined,
) {
	// clone it to avoid modify cache
	let _error: vscode.Diagnostic = { ...error };

	if (docs) {
		const range = getSourceRange(docs, error.range, data => shouldReportDiagnostics(data, error.source, error.code));
		if (!range) {
			return;
		}
		_error.range = range;
	}

	if (_error.relatedInformation) {
		const relatedInfos: vscode.DiagnosticRelatedInformation[] = [];

		for (const info of _error.relatedInformation) {
			const embedded = context.getEmbeddedDocument(URI.parse(info.location.uri));

			if (embedded) {
				for (const docs of forEachMappedScript(context, embedded)) {
					const [sourceDocument] = docs;
					const range = getSourceRange(
						docs,
						info.location.range,
						data => shouldReportDiagnostics(data, undefined, undefined),
					);
					if (range) {
						relatedInfos.push({
							location: {
								uri: sourceDocument.uri,
								range,
							},
							message: info.message,
						});
					}
				}
			}
			else {
				relatedInfos.push(info);
			}
		}

		_error.relatedInformation = relatedInfos;
	}

	return _error;
}

export function updateRange(
	range: vscode.Range,
	change: {
		range: vscode.Range;
		newEnd: vscode.Position;
	},
) {
	if (!updatePosition(range.start, change, false)) {
		return;
	}
	if (!updatePosition(range.end, change, true)) {
		return;
	}
	if (range.end.line === range.start.line && range.end.character <= range.start.character) {
		range.end.character++;
	}
	return range;
}

function updatePosition(
	position: vscode.Position,
	change: {
		range: vscode.Range;
		newEnd: vscode.Position;
	},
	isEnd: boolean,
) {
	if (change.range.end.line > position.line) {
		if (change.newEnd.line > position.line) {
			// No change
			return true;
		}
		else if (change.newEnd.line === position.line) {
			position.character = Math.min(position.character, change.newEnd.character);
			return true;
		}
		else if (change.newEnd.line < position.line) {
			position.line = change.newEnd.line;
			position.character = change.newEnd.character;
			return true;
		}
	}
	else if (change.range.end.line === position.line) {
		const characterDiff = change.newEnd.character - change.range.end.character;
		if (position.character >= change.range.end.character) {
			if (change.newEnd.line !== change.range.end.line) {
				position.line = change.newEnd.line;
				position.character = change.newEnd.character + position.character - change.range.end.character;
			}
			else {
				if (
					isEnd
						? change.range.end.character < position.character
						: change.range.end.character <= position.character
				) {
					position.character += characterDiff;
				}
				else {
					const offset = change.range.end.character - position.character;
					if (-characterDiff > offset) {
						position.character += characterDiff + offset;
					}
				}
			}
			return true;
		}
		else {
			if (change.newEnd.line === change.range.end.line) {
				const offset = change.range.end.character - position.character;
				if (-characterDiff > offset) {
					position.character += characterDiff + offset;
				}
			}
			else if (change.newEnd.line < change.range.end.line) {
				position.line = change.newEnd.line;
				position.character = change.newEnd.character;
			}
			else {
				// No change
			}
			return true;
		}
	}
	else if (change.range.end.line < position.line) {
		position.line += change.newEnd.line - change.range.end.line;
		return true;
	}
	return false;
}
