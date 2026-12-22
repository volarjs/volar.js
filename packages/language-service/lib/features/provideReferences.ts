import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { getGeneratedPositions, getSourceRange, languageFeatureWorker } from '../utils/featureWorkers';

export function register(context: LanguageServiceContext) {
	return (
		uri: URI,
		position: vscode.Position,
		referenceContext: vscode.ReferenceContext,
		token = NoneCancellationToken,
	) => {
		return languageFeatureWorker(
			context,
			capabilities => capabilities.referencesProvider,
			uri,
			() => position,
			docs => getGeneratedPositions(docs, position, SpanMapFeature.References),
			(plugin, document, position) => {
				if (token.isCancellationRequested) {
					return;
				}
				return plugin[1].provideReferences?.(document, position, referenceContext, token);
			},
			data => {
				const results: vscode.Location[] = [];

				for (const reference of data) {
					const embedded = context.getEmbeddedDocument(URI.parse(reference.uri));

					if (embedded) {
						const range = getSourceRange(embedded, reference.range, SpanMapFeature.References);
						if (range) {
							results.push({
								uri: embedded.source.uri,
								range,
							});
						}
					}
					else {
						results.push(reference);
					}
				}

				return results;
			},
			arr => dedupe.withLocations(arr.flat()),
		);
	};
}
