import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { URI } from 'vscode-uri';
import type {
	LanguageServiceContext,
	LanguageServicePlugin,
	LanguageServicePluginInstance,
	MappedDocument,
} from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getDocuments, getGeneratedPositions, getPlugins, getSourceEditRange } from '../utils/featureWorkers';
import { transformCompletionList } from '../utils/transform';

export interface ServiceCompletionData {
	uri: string;
	original: Pick<vscode.CompletionItem, 'additionalTextEdits' | 'textEdit' | 'data'>;
	pluginIndex: number;
	embeddedDocumentUri: string;
}

interface State {
	// The result of the most recently started request that finished without
	// being cancelled: what a TriggerForIncompleteCompletions request refreshes.
	// Only a finished request writes it; a request reads and fills its own result.
	lastResult?: {
		uri: URI;
		order: number;
		results: {
			embeddedDocumentUri: string;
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
		const documents = getDocuments(context, uri);
		if (!documents.length) {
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

				const docs = documents.find(({ document }) => document.uri === cacheData.embeddedDocumentUri);
				if (!docs) {
					continue;
				}

				for (const mapped of getGeneratedPositions(docs, position, SpanMapFeature.Completion)) {
					const list = await cacheData.plugin[1].provideCompletionItems?.(
						docs.document,
						mapped,
						completionContext,
						token,
					);
					cacheData.list = list && toSourceList(list, cacheData.plugin, docs);
				}
			}
		}
		else {
			let mainCompletionUri: string | undefined;

			const sortedPlugins = getPlugins(context, ({ completionProvider }) =>
				completionContext?.triggerCharacter
					? completionProvider?.triggerCharacters?.includes(completionContext.triggerCharacter)
					: completionProvider)
				.sort((a, b) => sortServices(a[1], b[1]));

			const worker = async (docs: MappedDocument, position: vscode.Position) => {
				const { document } = docs;
				for (const plugin of sortedPlugins) {
					if (token.isCancellationRequested) {
						break;
					}

					if (!plugin[1].provideCompletionItems) {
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

					const completionList = await plugin[1].provideCompletionItems(document, position, completionContext, token);

					if (!completionList || !completionList.items.length) {
						continue;
					}

					if (!isAdditional) {
						mainCompletionUri = document.uri;
					}

					currentResult.results.push({
						embeddedDocumentUri: document.uri,
						plugin,
						list: toSourceList(completionList, plugin, docs),
					});
				}
			};

			for (const docs of documents) {
				for (const mappedPosition of getGeneratedPositions(docs, position, SpanMapFeature.Completion)) {
					await worker(docs, mappedPosition);
				}
			}
		}

		if (!token.isCancellationRequested && (!state.lastResult || currentResult.order > state.lastResult.order)) {
			state.lastResult = currentResult;
		}

		return combineCompletionList(currentResult.results.map(cacheData => cacheData.list));

		/** The items of `plugin` for the source of `docs`, with what it takes to resolve them. */
		function toSourceList(
			list: vscode.CompletionList,
			plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
			docs: MappedDocument,
		) {
			for (const item of list.items) {
				if (plugin[0].capabilities.completionProvider?.resolveProvider) {
					item.data = {
						uri: uri.toString(),
						original: {
							additionalTextEdits: item.additionalTextEdits,
							textEdit: item.textEdit,
							data: item.data,
						},
						pluginIndex: context.plugins.indexOf(plugin),
						embeddedDocumentUri: docs.document.uri,
					} satisfies ServiceCompletionData;
				}
				else {
					delete item.data;
				}
			}
			return transformCompletionList(list, range => getSourceEditRange(docs, range), docs.document, context);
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
