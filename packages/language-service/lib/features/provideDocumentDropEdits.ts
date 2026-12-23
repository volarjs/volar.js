import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { type URI } from 'vscode-uri';
import type { DataTransferItem, LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getGeneratedPositions, languageFeatureWorker } from '../utils/featureWorkers';
import { transformWorkspaceEdit } from '../utils/transform';

export function register(context: LanguageServiceContext) {
	return (
		uri: URI,
		position: vscode.Position,
		dataTransfer: Map<string, DataTransferItem>,
		token = NoneCancellationToken,
	) => {
		return languageFeatureWorker(
			context,
			capabilities => capabilities.documentDropEditsProvider,
			uri,
			() => position,
			function*(docs) {
				for (const mappedPosition of getGeneratedPositions(docs, position, SpanMapFeature.All)) {
					yield mappedPosition;
				}
			},
			(plugin, document, arg) => {
				if (token.isCancellationRequested) {
					return;
				}
				return plugin[1].provideDocumentDropEdits?.(document, arg, dataTransfer, token);
			},
			edit => {
				if (edit.additionalEdit) {
					const additionalEdit = transformWorkspaceEdit(
						edit.additionalEdit,
						context,
						undefined,
					);
					if (!additionalEdit) {
						return;
					}
					edit.additionalEdit = additionalEdit;
				}
				return edit;
			},
		);
	};
}
