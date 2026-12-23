import { findOverlapCodeRange, SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { type URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getSourceEditRange, getSourcePosition, languageFeatureWorker } from '../utils/featureWorkers';
import { transformTextEdits } from '../utils/transform';

export interface InlayHintData {
	uri: string;
	original: Pick<vscode.CodeAction, 'data' | 'edit'>;
	pluginIndex: number;
}

export function register(context: LanguageServiceContext) {
	return (uri: URI, range: vscode.Range, token = NoneCancellationToken) => {
		const sourceScript = context.getScript(uri);
		if (!sourceScript) {
			return;
		}

		return languageFeatureWorker(
			context,
			capabilities => capabilities.inlayHintProvider,
			uri,
			() => range,
			function*(docs) {
				const mapped = findOverlapCodeRange(
					docs.source.offsetAt(range.start),
					docs.source.offsetAt(range.end),
					docs.map,
					SpanMapFeature.InlayHints,
				);
				if (mapped) {
					yield {
						start: docs.document.positionAt(mapped.start),
						end: docs.document.positionAt(mapped.end),
					};
				}
			},
			async (plugin, document, arg) => {
				if (token.isCancellationRequested) {
					return;
				}
				const hints = await plugin[1].provideInlayHints?.(document, arg, token);
				hints?.forEach(link => {
					if (plugin[0].capabilities.inlayHintProvider?.resolveProvider) {
						link.data = {
							uri: uri.toString(),
							original: {
								data: link.data,
							},
							pluginIndex: context.plugins.indexOf(plugin),
						} satisfies InlayHintData;
					}
					else {
						delete link.data;
					}
				});

				return hints;
			},
			(inlayHints, docs) => {
				if (!docs) {
					return inlayHints;
				}
				return inlayHints
					.map((_inlayHint): vscode.InlayHint | undefined => {
						const position = getSourcePosition(docs, _inlayHint.position, SpanMapFeature.InlayHints);
						if (position) {
							return {
								..._inlayHint,
								position,
								textEdits: _inlayHint.textEdits
									&& transformTextEdits(
										_inlayHint.textEdits,
										range => getSourceEditRange(docs, range),
										docs.document,
									),
							};
						}
					})
					.filter(hint => !!hint);
			},
			arr => arr.flat(),
		);
	};
}
