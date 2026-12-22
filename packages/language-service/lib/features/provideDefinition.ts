import type { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { getGeneratedPositions, getSourceRange, languageFeatureWorker } from '../utils/featureWorkers';

export function register(
	context: LanguageServiceContext,
	capability: 'declarationProvider' | 'definitionProvider' | 'typeDefinitionProvider' | 'implementationProvider',
	apiName: 'provideDeclaration' | 'provideDefinition' | 'provideTypeDefinition' | 'provideImplementation',
	feature: SpanMapFeature,
) {
	return (uri: URI, position: vscode.Position, token = NoneCancellationToken) => {
		return languageFeatureWorker(
			context,
			capabilities => capabilities[capability],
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
						const originSelectionRange = getSourceRange(map, link.originSelectionRange);
						if (!originSelectionRange) {
							return;
						}

						link.originSelectionRange = originSelectionRange;
					}

					const targetUri = URI.parse(link.targetUri);
					const target = context.getEmbeddedDocument(targetUri);

					if (target) {
						const targetSelectionRange = getSourceRange(target, link.targetSelectionRange);
						if (targetSelectionRange) {
							link.targetUri = target.source.uri;
							// loose range mapping to for template slots, slot properties
							link.targetRange = getSourceRange(target, link.targetRange) ?? targetSelectionRange;
							link.targetSelectionRange = targetSelectionRange;
						}
						else if (target.source.uri !== uri.toString()) {
							// the generated code is about the file as a whole, as is the default export of a component
							return {
								...link,
								targetUri: target.source.uri,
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
						else {
							return;
						}
					}
					else if (context.decodeEmbeddedDocumentUri(targetUri)) {
						// the script or its virtual code is gone
						return;
					}

					return link;
				}).filter(link => !!link),
			arr => dedupe.withLocationLinks(arr.flat()),
		);
	};
}
