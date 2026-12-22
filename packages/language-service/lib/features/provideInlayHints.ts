import { findOverlapCodeRange, SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { type URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getSourcePosition, getSourceRange, languageFeatureWorker } from '../utils/featureWorkers';
import { transformTextEdit } from '../utils/transform';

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
						const edits = _inlayHint.textEdits
							?.map(textEdit => transformTextEdit(textEdit, range => getSourceRange(docs, range), docs.document))
							.filter(textEdit => !!textEdit);

						const position = getSourcePosition(docs, _inlayHint.position, SpanMapFeature.InlayHints);
						if (position) {
							return {
								..._inlayHint,
								position,
								textEdits: edits,
							};
						}
					})
					.filter(hint => !!hint);
			},
			arr => arr.flat(),
		);
	};
}
