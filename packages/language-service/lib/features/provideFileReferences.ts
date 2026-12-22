import { isReferencesEnabled } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext, NullableProviderResult } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { documentFeatureWorker, forEachMappedScript, getSourceRange } from '../utils/featureWorkers';

export function register(context: LanguageServiceContext) {
	return (uri: URI, token = NoneCancellationToken): NullableProviderResult<vscode.Location[]> => {
		return documentFeatureWorker(
			context,
			uri,
			() => true,
			async (plugin, document) => {
				if (token.isCancellationRequested) {
					return;
				}
				return await plugin[1].provideFileReferences?.(document, token) ?? [];
			},
			data =>
				data
					.map(reference => {
						const embedded = context.getEmbeddedDocument(URI.parse(reference.uri));

						if (!embedded) {
							return reference;
						}

						for (const docs of forEachMappedScript(context, embedded)) {
							const [sourceDocument] = docs;
							const range = getSourceRange(docs, reference.range, isReferencesEnabled);
							if (range) {
								reference.uri = sourceDocument.uri;
								reference.range = range;
								return reference;
							}
						}
					})
					.filter(reference => !!reference),
			arr => dedupe.withLocations(arr.flat()),
		);
	};
}
