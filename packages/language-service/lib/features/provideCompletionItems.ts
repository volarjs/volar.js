import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import type {
	LanguageServiceContext,
	LanguageServicePlugin,
	LanguageServicePluginInstance,
	MappedDocument,
} from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getEmbeddedDocuments, getGeneratedPositions, getPlugins, getSourceRange } from '../utils/featureWorkers';
import { transformCompletionList } from '../utils/transform';

export interface ServiceCompletionData {
	uri: string;
	original: Pick<vscode.CompletionItem, 'additionalTextEdits' | 'textEdit' | 'data'>;
	pluginIndex: number;
	embeddedDocumentUri: string | undefined;
}

interface State {
	// The result of the most recently started request that finished without
	// being cancelled: what a TriggerForIncompleteCompletions request refreshes.
	// Only a finished request writes it; a request reads and fills its own result.
	lastResult?: {
		uri: URI;
		order: number;
		results: {
			embeddedDocumentUri: URI | undefined;
			plugin: [LanguageServicePlugin, LanguageServicePluginInstance];
			list: vscode.CompletionList | undefined | null;
		}[];
	};
	started: number;
}

/** What the completion requests of a language service keep for the ones after them. */
export function createState(): State {
	return { started: 0 };
}

export function register(context: LanguageServiceContext, state: State) {
	return async (
		uri: URI,
		position: vscode.Position,
		completionContext: vscode.CompletionContext = {
			triggerKind: 1 satisfies typeof vscode.CompletionTriggerKind.Invoked,
		},
		token = NoneCancellationToken,
	) => {
		const currentResult: NonNullable<State['lastResult']> = {
			uri,
			order: ++state.started,
			results: [],
		};
		const embedded = context.getEmbeddedDocument(uri);
		const sourceScript = context.getScript(uri);
		const document = embedded?.document ?? sourceScript?.document;
		if (!document) {
			return {
				isIncomplete: false,
				items: [],
			};
		}

		if (
			completionContext?.triggerKind === 3 satisfies typeof vscode.CompletionTriggerKind.TriggerForIncompleteCompletions
			&& state.lastResult?.uri.toString() === uri.toString()
		) {
			currentResult.results = state.lastResult.results.map(cacheData => ({ ...cacheData }));
			for (const cacheData of currentResult.results) {
				if (token.isCancellationRequested) {
					break;
				}
				if (!cacheData.list?.isIncomplete) {
					continue;
				}

				if (cacheData.embeddedDocumentUri) {
					const embedded = context.getEmbeddedDocument(cacheData.embeddedDocumentUri);

					if (!embedded) {
						continue;
					}

					for (const mapped of getGeneratedPositions(embedded, position, SpanMapFeature.Completion)) {
						if (!cacheData.plugin[1].provideCompletionItems) {
							continue;
						}

						cacheData.list = await cacheData.plugin[1].provideCompletionItems(
							embedded.document,
							mapped,
							completionContext,
							token,
						);

						if (!cacheData.list) {
							continue;
						}

						keepDataToResolve(cacheData.list.items, cacheData.plugin, embedded.document.uri);

						cacheData.list = transformCompletionList(
							cacheData.list,
							range => getSourceRange(embedded, range),
							embedded.document,
							context,
						);
					}
				}
				else {
					if (!cacheData.plugin[1].provideCompletionItems) {
						continue;
					}

					cacheData.list = await cacheData.plugin[1].provideCompletionItems(
						document,
						position,
						completionContext,
						token,
					);

					if (!cacheData.list) {
						continue;
					}

					keepDataToResolve(cacheData.list.items, cacheData.plugin, undefined);
				}
			}
		}
		else {
			// monky fix https://github.com/johnsoncodehk/volar/issues/1358
			let isFirstMapping = true;
			let mainCompletionUri: string | undefined;

			const sortedPlugins = getPlugins(context, ({ completionProvider }) =>
				completionContext?.triggerCharacter
					? completionProvider?.triggerCharacters?.includes(completionContext.triggerCharacter)
					: completionProvider)
				.sort((a, b) => sortServices(a[1], b[1]));

			const worker = async (
				document: TextDocument,
				position: vscode.Position,
				docs?: MappedDocument,
			) => {
				for (const plugin of sortedPlugins) {
					if (token.isCancellationRequested) {
						break;
					}

					if (!plugin[1].provideCompletionItems) {
						continue;
					}

					if (plugin[1].isAdditionalCompletion && !isFirstMapping) {
						continue;
					}

					const isAdditional = plugin[1].isAdditionalCompletion;

					if (mainCompletionUri && (!isAdditional || mainCompletionUri !== document.uri)) {
						continue;
					}

					// avoid duplicate items with .vue and .vue.html
					if (plugin[1].isAdditionalCompletion && currentResult.results.some(data => data.plugin === plugin)) {
						continue;
					}

					let completionList = await plugin[1].provideCompletionItems(document, position, completionContext, token);

					if (!completionList || !completionList.items.length) {
						continue;
					}

					if (!isAdditional) {
						mainCompletionUri = document.uri;
					}

					keepDataToResolve(completionList.items, plugin, docs ? document.uri : undefined);

					if (docs) {
						completionList = transformCompletionList(
							completionList,
							range => getSourceRange(docs, range, SpanMapFeature.Completion),
							document,
							context,
						);
					}

					currentResult.results.push({
						embeddedDocumentUri: docs ? URI.parse(document.uri) : undefined,
						plugin,
						list: completionList,
					});
				}

				isFirstMapping = false;
			};

			if (sourceScript?.generated) {
				for (const docs of getEmbeddedDocuments(context, sourceScript)) {
					for (const mappedPosition of getGeneratedPositions(docs, position, SpanMapFeature.Completion)) {
						await worker(docs.document, mappedPosition, docs);
					}
				}
			}
			else {
				await worker(document, position);
			}
		}

		if (!token.isCancellationRequested && (!state.lastResult || currentResult.order > state.lastResult.order)) {
			state.lastResult = currentResult;
		}

		return combineCompletionList(currentResult.results.map(cacheData => cacheData.list));

		function keepDataToResolve(
			items: vscode.CompletionItem[],
			plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
			embeddedDocumentUri: string | undefined,
		) {
			for (const item of items) {
				if (plugin[0].capabilities.completionProvider?.resolveProvider) {
					item.data = {
						uri: uri.toString(),
						original: {
							additionalTextEdits: item.additionalTextEdits,
							textEdit: item.textEdit,
							data: item.data,
						},
						pluginIndex: context.plugins.indexOf(plugin),
						embeddedDocumentUri,
					} satisfies ServiceCompletionData;
				}
				else {
					delete item.data;
				}
			}
		}

		function sortServices(a: LanguageServicePluginInstance, b: LanguageServicePluginInstance) {
			return (b.isAdditionalCompletion ? -1 : 1) - (a.isAdditionalCompletion ? -1 : 1);
		}

		function combineCompletionList(lists: (vscode.CompletionList | undefined | null)[]): vscode.CompletionList {
			return {
				isIncomplete: lists.some(list => list?.isIncomplete),
				itemDefaults: lists.find(list => list?.itemDefaults)?.itemDefaults,
				items: lists.map(list => list?.items ?? []).flat(),
			};
		}
	};
}
