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
import {
	askPlugin,
	getDocuments,
	getGeneratedPositions,
	getPlugins,
	getSourceEditRange,
} from '../utils/featureWorkers';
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
			list: vscode.CompletionList | undefined;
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
	): Promise<vscode.CompletionList> => {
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
					cacheData.list = await getSourceList(cacheData.plugin, docs, mapped);
				}
			}
		}
		else {
			const plugins = getPlugins(context, ({ completionProvider }) =>
				completionContext?.triggerCharacter
					? completionProvider?.triggerCharacters?.includes(completionContext.triggerCharacter)
					: completionProvider);

			// The items of all plugins at one place: the first that has any, from the innermost document on.
			for (const docs of documents) {
				for (const mapped of getGeneratedPositions(docs, position, SpanMapFeature.Completion)) {
					if (currentResult.results.length) {
						break;
					}
					for (const plugin of plugins) {
						if (token.isCancellationRequested) {
							break;
						}
						const list = await getSourceList(plugin, docs, mapped);
						if (list?.items.length) {
							currentResult.results.push({ embeddedDocumentUri: docs.document.uri, plugin, list });
						}
					}
				}
			}
		}

		if (!token.isCancellationRequested && (!state.lastResult || currentResult.order > state.lastResult.order)) {
			state.lastResult = currentResult;
		}

		const lists = currentResult.results.map(({ list }) => list);
		return {
			isIncomplete: lists.some(list => list?.isIncomplete),
			items: lists.flatMap(list => list?.items ?? []),
		};

		/** The items of `plugin` at a place of `docs`, for the source, with what it takes to resolve them. */
		async function getSourceList(
			plugin: [LanguageServicePlugin, LanguageServicePluginInstance],
			docs: MappedDocument,
			position: vscode.Position,
		) {
			const { document } = docs;
			const pluginIndex = context.plugins.indexOf(plugin);
			const list = await askPlugin(
				docs,
				() => plugin[1].provideCompletionItems?.(document, position, completionContext, token),
				`Language service plugin "${
					plugin[0].name
				}" (${pluginIndex}) failed to provide completion for ${document.uri}.`,
			);
			if (!list) {
				return;
			}
			const getOtherRange = (range: vscode.Range) => getSourceEditRange(docs, range);
			const items = getItemsWithDefaults(list, getOtherRange);
			for (const item of items) {
				if (plugin[0].capabilities.completionProvider?.resolveProvider) {
					item.data = {
						uri: uri.toString(),
						original: {
							additionalTextEdits: item.additionalTextEdits,
							textEdit: item.textEdit,
							data: item.data,
						},
						pluginIndex,
						embeddedDocumentUri: document.uri,
					} satisfies ServiceCompletionData;
				}
				else {
					delete item.data;
				}
			}
			return transformCompletionList({ isIncomplete: list.isIncomplete, items }, getOtherRange, document, context);
		}
	};
}

/**
 * The items with the `itemDefaults` of their list, which are not for those of another plugin in the same answer. A default range
 * without a place in the source is left out.
 */
function getItemsWithDefaults(
	{ items, itemDefaults }: vscode.CompletionList,
	getOtherRange: (range: vscode.Range) => vscode.Range | undefined,
): vscode.CompletionItem[] {
	if (!itemDefaults) {
		return items;
	}
	const { commitCharacters, insertTextFormat, insertTextMode, data } = itemDefaults;
	const editRange = itemDefaults.editRange && ('insert' in itemDefaults.editRange
		? itemDefaults.editRange
		: { range: itemDefaults.editRange });
	const hasPlace = editRange && Object.values(editRange).every(getOtherRange);
	return items.map(item => ({
		...item,
		commitCharacters: item.commitCharacters ?? commitCharacters,
		insertTextFormat: item.insertTextFormat ?? insertTextFormat,
		insertTextMode: item.insertTextMode ?? insertTextMode,
		data: item.data ?? data,
		textEdit: item.textEdit ?? (hasPlace ? { ...editRange, newText: item.textEditText ?? item.label } : undefined),
	}));
}
