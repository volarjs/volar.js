import type { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import {
	type DocumentsAndMap,
	getGeneratedPositions,
	getSourceRange,
	getSourceRanges,
	languageFeatureWorker,
} from '../utils/featureWorkers';

export function register(
	context: LanguageServiceContext,
	apiName: 'provideDeclaration' | 'provideDefinition' | 'provideTypeDefinition' | 'provideImplementation',
	feature: SpanMapFeature,
) {
	return (uri: URI, position: vscode.Position, token = NoneCancellationToken) => {
		return languageFeatureWorker(
			context,
			uri,
			() => position,
			docs => getGeneratedPositions(docs, position, feature),
			(plugin, document, position) => {
				if (token.isCancellationRequested) {
					return;
				}
				return plugin[1][apiName]?.(document, position, token);
			},
			(data, map) =>
				data.map(link => {
					if (link.originSelectionRange && map) {
						const originSelectionRange = toSourcePositionPreferSurroundedPosition(
							map,
							link.originSelectionRange,
							position,
						);

						if (!originSelectionRange) {
							return;
						}

						link.originSelectionRange = originSelectionRange;
					}

					const decoded = context.decodeEmbeddedDocumentUri(URI.parse(link.targetUri));
					const sourceScript = decoded && context.language.scripts.get(decoded[0]);
					const targetVirtualFile = decoded && sourceScript?.generated?.embeddedCodes.get(decoded[1]);

					if (sourceScript && targetVirtualFile) {
						const embeddedDocument = context.documents.get(
							context.encodeEmbeddedDocumentUri(sourceScript.id, targetVirtualFile.id),
							targetVirtualFile.languageId,
							targetVirtualFile.snapshot,
						);
						const map = context.language.maps.get(targetVirtualFile);
						const sourceDocument = context.documents.get(
							sourceScript.id,
							sourceScript.languageId,
							sourceScript.snapshot,
						);
						const docs: DocumentsAndMap = [sourceDocument, embeddedDocument, map];

						const targetSelectionRange = getSourceRange(docs, link.targetSelectionRange);
						if (targetSelectionRange) {
							link.targetUri = sourceDocument.uri;
							// loose range mapping to for template slots, slot properties
							link.targetRange = getSourceRange(docs, link.targetRange) ?? targetSelectionRange;
							link.targetSelectionRange = targetSelectionRange;
						}
						else if (apiName === 'provideDefinition') {
							if (sourceScript.id.toString() !== uri.toString()) {
								return {
									...link,
									targetUri: sourceScript.id.toString(),
									targetRange: {
										start: { line: 0, character: 0 },
										end: { line: 0, character: 0 },
									},
									targetSelectionRange: {
										start: { line: 0, character: 0 },
										end: { line: 0, character: 0 },
									},
								};
							}
							return;
						}
					}

					return link;
				}).filter(link => !!link),
			arr => dedupe.withLocationLinks(arr.flat()),
		);
	};
}

function toSourcePositionPreferSurroundedPosition(
	docs: DocumentsAndMap,
	mappedRange: vscode.Range,
	position: vscode.Position,
) {
	let result: vscode.Range | undefined;

	for (const range of getSourceRanges(docs, mappedRange)) {
		if (!result) {
			result = range;
		}
		if (
			(range.start.line < position.line
				|| (range.start.line === position.line && range.start.character <= position.character))
			&& (range.end.line > position.line
				|| (range.end.line === position.line && range.end.character >= position.character))
		) {
			return range;
		}
	}

	return result;
}
