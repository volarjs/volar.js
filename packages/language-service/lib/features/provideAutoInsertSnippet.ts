import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { type URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getGeneratedPositions, languageFeatureWorker } from '../utils/featureWorkers';

export function register(context: LanguageServiceContext) {
	return (
		uri: URI,
		selection: vscode.Position,
		change: { rangeOffset: number; rangeLength: number; text: string },
		token = NoneCancellationToken,
	) => {
		return languageFeatureWorker(
			context,
			capabilities => capabilities.autoInsertionProvider,
			uri,
			() => ({ selection, change }),
			function*(docs) {
				for (const mappedPosition of getGeneratedPositions(docs, selection, SpanMapFeature.AutoInsert)) {
					for (const mapped of docs.map.originalToVirtualPositions(change.rangeOffset, SpanMapFeature.All)) {
						yield {
							selection: mappedPosition,
							change: {
								text: change.text,
								rangeOffset: mapped.position,
								rangeLength: change.rangeLength,
							},
						};
						break;
					}
				}
			},
			(plugin, document, args) => {
				if (token.isCancellationRequested) {
					return;
				}
				return plugin[1].provideAutoInsertSnippet?.(document, args.selection, args.change, token);
			},
			snippet => snippet,
		);
	};
}
