import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { getGeneratedPositions, getSourceRange, languageFeatureWorker } from '../utils/featureWorkers';

export function register(context: LanguageServiceContext) {
	return (uri: URI, position: vscode.Position, token = NoneCancellationToken) => {
		return languageFeatureWorker(
			context,
			capabilities => capabilities.documentHighlightProvider,
			uri,
			() => position,
			docs => getGeneratedPositions(docs, position, SpanMapFeature.DocumentHighlights),
			(plugin, document, position) => {
				if (token.isCancellationRequested) {
					return;
				}
				return plugin[1].provideDocumentHighlights?.(document, position, token);
			},
			(data, docs) =>
				data
					.map(highlight => {
						if (!docs) {
							return highlight;
						}
						const range = getSourceRange(docs, highlight.range, SpanMapFeature.DocumentHighlights);
						if (range) {
							return {
								...highlight,
								range,
							};
						}
					})
					.filter(highlight => !!highlight),
			arr => dedupe.withDocumentHighlights(arr.flat()),
		);
	};
}
