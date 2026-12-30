import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { leadToVersion } from '../sourceScript';
import type { LanguageServiceContext, MappedDocument } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getTextChange, hashDocument, sleep } from '../utils/common';
import * as dedupe from '../utils/dedupe';
import { documentFeatureWorker, getSourceRange } from '../utils/featureWorkers';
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

/** What the diagnostics requests of a language service keep for the ones after them. */
export function createState() {
	const lastResponses = createUriMap<
		{
			semantic: Cache;
			syntactic: Cache;
		}
	>(true);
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

export function register(
	context: LanguageServiceContext,
	{ lastResponses, cacheMaps }: ReturnType<typeof createState>,
) {
	return async (
		uri: URI,
		response?: (result: vscode.Diagnostic[]) => void,
		token = NoneCancellationToken,
	) => {
		const document = context.getEmbeddedDocument(uri)?.document;
		if (!document) {
			return [];
		}

		// This request goes on from what the one before it has, and the next one from this. One that is still busy with an earlier
		// text keeps its own.
		const before = lastResponses.get(uri);
		const lastResponse = { semantic: copyCache(before?.semantic), syntactic: copyCache(before?.syntactic) };
		lastResponses.set(uri, lastResponse);

		let updateCacheRangeFailed = false;
		let errorsUpdated = false;
		let lastCheckCancelAt = 0;

		for (const cache of Object.values(lastResponse)) {
			const oldDocument = cache.document;

			cache.document = document;

			if (!updateCacheRangeFailed && oldDocument && oldDocument !== document) {
				const change = getTextChange(oldDocument.getText(), document.getText());
				const changeRange = {
					range: {
						start: oldDocument.positionAt(change.start),
						end: oldDocument.positionAt(change.oldEnd),
					},
					newEnd: document.positionAt(change.newEnd),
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
			return Object.values(lastResponse).flatMap(({ errors }) => errors);
		}

		async function worker(
			kind: 'syntactic' | 'semantic',
			cacheMap: CacheMap,
			cache: Cache,
		) {
			const interFileDependencies = kind === 'semantic';
			const result = await documentFeatureWorker(
				context,
				capabilities => capabilities.diagnosticProvider?.interFileDependencies === interFileDependencies,
				uri,
				docs => docs.map.segments.length > 0,
				async (plugin, document, docs) => {
					if (Date.now() - lastCheckCancelAt >= 10) {
						await sleep(10); // waiting LSP event polling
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

					leadToVersion(docs);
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
				(errors, docs) => {
					return errors
						.map(error => transformDiagnostic(context, error, docs))
						.filter(error => !!error);
				},
				arr => dedupe.withDiagnostics(arr.flat()),
			);
			if (result) {
				cache.errors = result;
				cache.document = document;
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
	docs: MappedDocument | undefined,
) {
	// clone it to avoid modify cache
	let _error: vscode.Diagnostic = { ...error };

	if (docs) {
		const range = getSourceRange(docs, error.range);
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
				const range = getSourceRange(embedded, info.location.range);
				if (range) {
					relatedInfos.push({
						location: {
							uri: embedded.source.uri,
							range,
						},
						message: info.message,
					});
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
