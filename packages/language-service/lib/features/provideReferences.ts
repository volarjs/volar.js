import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import {
	type DocumentsAndMap,
	getGeneratedPositions,
	getSourceRange,
	languageFeatureWorker,
} from '../utils/featureWorkers';

export function register(context: LanguageServiceContext) {
	return (
		uri: URI,
		position: vscode.Position,
		referenceContext: vscode.ReferenceContext,
		token = NoneCancellationToken,
	) => {
		return languageFeatureWorker(
			context,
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
					const decoded = context.decodeEmbeddedDocumentUri(URI.parse(reference.uri));
					const sourceScript = decoded && context.language.scripts.get(decoded[0]);
					const virtualCode = decoded && sourceScript?.generated?.embeddedCodes.get(decoded[1]);

					if (sourceScript && virtualCode) {
						const embeddedDocument = context.documents.get(
							context.encodeEmbeddedDocumentUri(sourceScript.id, virtualCode.id),
							virtualCode.languageId,
							virtualCode.snapshot,
						);
						for (const [sourceScript, map] of context.language.maps.forEach(virtualCode)) {
							const sourceDocument = context.documents.get(
								sourceScript.id,
								sourceScript.languageId,
								sourceScript.snapshot,
							);
							const docs: DocumentsAndMap = [sourceDocument, embeddedDocument, map];
							const range = getSourceRange(docs, reference.range, SpanMapFeature.References);
							if (range) {
								results.push({
									uri: sourceDocument.uri,
									range,
								});
							}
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
