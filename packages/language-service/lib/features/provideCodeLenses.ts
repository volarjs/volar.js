import { isCodeLensEnabled, SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { type URI } from 'vscode-uri';
import { leadToVersion } from '../sourceScript';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { documentFeatureWorker, getSourceRange } from '../utils/featureWorkers';

export interface ServiceCodeLensData {
	kind: 'normal';
	uri: string;
	original: Pick<vscode.CodeLens, 'data'>;
	pluginIndex: number;
}

export interface ServiceReferencesCodeLensData {
	kind: 'references';
	sourceFileUri: string;
	workerFileUri: string;
	workerFileRange: vscode.Range;
	pluginIndex: number;
}

export function register(context: LanguageServiceContext) {
	return async (uri: URI, token = NoneCancellationToken) => {
		return await documentFeatureWorker(
			context,
			capabilities => capabilities.codeLensProvider,
			uri,
			docs => docs.map.segments.some(segment => isCodeLensEnabled(segment.features)),
			async (plugin, document, docs) => {
				if (token.isCancellationRequested) {
					return;
				}
				let codeLens = await plugin[1].provideCodeLenses?.(document, token);

				const pluginIndex = context.plugins.indexOf(plugin);

				codeLens?.forEach(codeLens => {
					if (plugin[0].capabilities.codeLensProvider?.resolveProvider) {
						codeLens.data = {
							kind: 'normal',
							uri: uri.toString(),
							original: {
								data: codeLens.data,
							},
							pluginIndex,
						} satisfies ServiceCodeLensData;
					}
					else {
						delete codeLens.data;
					}
				});

				leadToVersion(docs);
				const ranges = await plugin[1].provideReferencesCodeLensRanges?.(document, token);
				const referencesCodeLens = ranges?.map<vscode.CodeLens>(range => ({
					range,
					data: {
						kind: 'references',
						sourceFileUri: uri.toString(),
						workerFileUri: document.uri,
						workerFileRange: range,
						pluginIndex: pluginIndex,
					} satisfies ServiceReferencesCodeLensData,
				}));

				codeLens = [
					...codeLens ?? [],
					...referencesCodeLens ?? [],
				];

				return codeLens;
			},
			(data, docs) => {
				return data
					.map(codeLens => {
						const range = getSourceRange(docs, codeLens.range, SpanMapFeature.CodeLens);
						if (range) {
							return {
								...codeLens,
								range,
							};
						}
					})
					.filter(codeLens => !!codeLens);
			},
			arr => arr.flat(),
		) ?? [];
	};
}
