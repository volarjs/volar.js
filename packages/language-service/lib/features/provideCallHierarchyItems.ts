import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { getGeneratedPositions, getSourceRange, languageFeatureWorker } from '../utils/featureWorkers';

export interface PluginCallHierarchyData {
	uri: string;
	original: Pick<vscode.CallHierarchyItem, 'data'>;
	pluginIndex: number;
	embeddedDocumentUri: string | undefined;
}

export function register(context: LanguageServiceContext) {
	return {
		getCallHierarchyItems(
			uri: URI,
			position: vscode.Position,
			token = NoneCancellationToken,
		) {
			return languageFeatureWorker(
				context,
				capabilities => capabilities.callHierarchyProvider,
				uri,
				() => position,
				docs => getGeneratedPositions(docs, position, SpanMapFeature.CallHierarchy),
				async (plugin, document, position, map) => {
					if (token.isCancellationRequested) {
						return;
					}
					const items = await plugin[1].provideCallHierarchyItems?.(document, position, token);
					items?.forEach(item => {
						item.data = {
							uri: uri.toString(),
							original: {
								data: item.data,
							},
							pluginIndex: context.plugins.indexOf(plugin),
							embeddedDocumentUri: map?.document.uri,
						} satisfies PluginCallHierarchyData;
					});
					return items;
				},
				(data, map) => {
					if (!map) {
						return data;
					}
					return data
						.map(item => transformHierarchyItem(item, [])?.[0])
						.filter(item => !!item);
				},
				arr => dedupe.withLocations(arr.flat()),
			);
		},

		getTypeHierarchyItems(
			uri: URI,
			position: vscode.Position,
			token = NoneCancellationToken,
		) {
			return languageFeatureWorker(
				context,
				capabilities => capabilities.typeHierarchyProvider,
				uri,
				() => position,
				docs => getGeneratedPositions(docs, position, SpanMapFeature.CallHierarchy),
				async (plugin, document, position, map) => {
					if (token.isCancellationRequested) {
						return;
					}
					const items = await plugin[1].provideTypeHierarchyItems?.(document, position, token);
					items?.forEach(item => {
						item.data = {
							uri: uri.toString(),
							original: {
								data: item.data,
							},
							pluginIndex: context.plugins.indexOf(plugin),
							embeddedDocumentUri: map?.document.uri,
						} satisfies PluginCallHierarchyData;
					});
					return items;
				},
				(data, map) => {
					if (!map) {
						return data;
					}
					return data
						.map(item => transformHierarchyItem(item, [])?.[0])
						.filter(item => !!item);
				},
				arr => dedupe.withLocations(arr.flat()),
			);
		},

		async getCallHierarchyIncomingCalls(item: vscode.CallHierarchyItem, token: vscode.CancellationToken) {
			const data: PluginCallHierarchyData | undefined = item.data;
			let incomingItems: vscode.CallHierarchyIncomingCall[] = [];

			if (data) {
				const plugin = context.plugins[data.pluginIndex];

				if (!plugin[1].provideCallHierarchyIncomingCalls) {
					return incomingItems;
				}

				Object.assign(item, data.original);

				if (data.embeddedDocumentUri) {
					const isEmbeddedContent = !!context.decodeEmbeddedDocumentUri(URI.parse(data.embeddedDocumentUri));

					if (isEmbeddedContent) {
						const _calls = await plugin[1].provideCallHierarchyIncomingCalls(item, token);

						for (const _call of _calls) {
							const calls = transformHierarchyItem(_call.from, _call.fromRanges);

							if (!calls) {
								continue;
							}

							incomingItems.push({
								from: calls[0],
								fromRanges: calls[1],
							});
						}
					}
				}
				else {
					const _calls = await plugin[1].provideCallHierarchyIncomingCalls(item, token);

					for (const _call of _calls) {
						const calls = transformHierarchyItem(_call.from, _call.fromRanges);

						if (!calls) {
							continue;
						}

						incomingItems.push({
							from: calls[0],
							fromRanges: calls[1],
						});
					}
				}
			}

			return dedupe.withCallHierarchyIncomingCalls(incomingItems);
		},

		async getCallHierarchyOutgoingCalls(item: vscode.CallHierarchyItem, token: vscode.CancellationToken) {
			const data: PluginCallHierarchyData | undefined = item.data;
			let items: vscode.CallHierarchyOutgoingCall[] = [];

			if (data) {
				const plugin = context.plugins[data.pluginIndex];

				if (!plugin[1].provideCallHierarchyOutgoingCalls) {
					return items;
				}

				Object.assign(item, data.original);

				if (data.embeddedDocumentUri) {
					const isEmbeddedContent = !!context.decodeEmbeddedDocumentUri(URI.parse(data.embeddedDocumentUri));

					if (isEmbeddedContent) {
						const _calls = await plugin[1].provideCallHierarchyOutgoingCalls(item, token);

						for (const call of _calls) {
							const calls = transformHierarchyItem(call.to, call.fromRanges);

							if (!calls) {
								continue;
							}

							items.push({
								to: calls[0],
								fromRanges: calls[1],
							});
						}
					}
				}
				else {
					const _calls = await plugin[1].provideCallHierarchyOutgoingCalls(item, token);

					for (const call of _calls) {
						const calls = transformHierarchyItem(call.to, call.fromRanges);

						if (!calls) {
							continue;
						}

						items.push({
							to: calls[0],
							fromRanges: calls[1],
						});
					}
				}
			}

			return dedupe.withCallHierarchyOutgoingCalls(items);
		},

		async getTypeHierarchySupertypes(item: vscode.CallHierarchyItem, token: vscode.CancellationToken) {
			const data: PluginCallHierarchyData | undefined = item.data;

			if (data) {
				const plugin = context.plugins[data.pluginIndex];

				if (!plugin[1].provideTypeHierarchySupertypes) {
					return [];
				}

				Object.assign(item, data.original);

				if (data.embeddedDocumentUri) {
					const isEmbeddedContent = !!context.decodeEmbeddedDocumentUri(URI.parse(data.embeddedDocumentUri));

					if (isEmbeddedContent) {
						const items = await plugin[1].provideTypeHierarchySupertypes(item, token);

						return items
							.map(item => transformHierarchyItem(item, [])?.[0])
							.filter(item => !!item);
					}
				}
				else {
					const items = await plugin[1].provideTypeHierarchySupertypes(item, token);

					return items
						.map(item => transformHierarchyItem(item, [])?.[0])
						.filter(item => !!item);
				}
			}
		},

		async getTypeHierarchySubtypes(item: vscode.CallHierarchyItem, token: vscode.CancellationToken) {
			const data: PluginCallHierarchyData | undefined = item.data;

			if (data) {
				const plugin = context.plugins[data.pluginIndex];

				if (!plugin[1].provideTypeHierarchySubtypes) {
					return [];
				}

				Object.assign(item, data.original);

				if (data.embeddedDocumentUri) {
					const isEmbeddedContent = !!context.decodeEmbeddedDocumentUri(URI.parse(data.embeddedDocumentUri));

					if (isEmbeddedContent) {
						const items = await plugin[1].provideTypeHierarchySubtypes(item, token);

						return items
							.map(item => transformHierarchyItem(item, [])?.[0])
							.filter(item => !!item);
					}
				}
				else {
					const items = await plugin[1].provideTypeHierarchySubtypes(item, token);

					return items
						.map(item => transformHierarchyItem(item, [])?.[0])
						.filter(item => !!item);
				}
			}
		},
	};

	function transformHierarchyItem<T extends vscode.CallHierarchyItem | vscode.TypeHierarchyItem>(
		tsItem: T,
		tsRanges: vscode.Range[],
	): [T, vscode.Range[]] | undefined {
		const embedded = context.getEmbeddedDocument(URI.parse(tsItem.uri));
		if (!embedded) {
			return [tsItem, tsRanges];
		}

		let range = getSourceRange(embedded, tsItem.range);
		if (!range) {
			// TODO: <script> range
			range = {
				start: embedded.source.positionAt(0),
				end: embedded.source.positionAt(embedded.source.getText().length),
			};
		}

		const selectionRange = getSourceRange(embedded, tsItem.selectionRange);
		if (!selectionRange) {
			return;
		}

		const vueRanges = tsRanges.map(tsRange => getSourceRange(embedded, tsRange)).filter(range => !!range);
		const vueItem: T = {
			...tsItem,
			name: tsItem.name === embedded.document.uri.substring(embedded.document.uri.lastIndexOf('/') + 1)
				? embedded.source.uri.substring(embedded.source.uri.lastIndexOf('/') + 1)
				: tsItem.name,
			uri: embedded.source.uri,
			// TS Bug: `range: range` not works
			range: {
				start: range.start,
				end: range.end,
			},
			selectionRange: {
				start: selectionRange.start,
				end: selectionRange.end,
			},
		};

		return [vueItem, vueRanges];
	}
}
