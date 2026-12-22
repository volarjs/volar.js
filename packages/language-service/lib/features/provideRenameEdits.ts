import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { getGeneratedPositions, languageFeatureWorker } from '../utils/featureWorkers';
import { pushEditToDocumentChanges, transformWorkspaceEdit } from '../utils/transform';

export function register(context: LanguageServiceContext) {
	return (uri: URI, position: vscode.Position, newName: string, token = NoneCancellationToken) => {
		return languageFeatureWorker(
			context,
			capabilities => capabilities.renameProvider,
			uri,
			() => ({ position, newName }),
			function*(docs) {
				for (const mappedPosition of getGeneratedPositions(docs, position, SpanMapFeature.Rename)) {
					yield {
						position: mappedPosition,
						newName,
					};
				}
			},
			(plugin, document, params) => {
				if (token.isCancellationRequested) {
					return;
				}
				return plugin[1].provideRenameEdits?.(document, params.position, params.newName, token);
			},
			data => {
				return transformWorkspaceEdit(
					data,
					context,
					'rename',
				);
			},
			workspaceEdits => {
				const mainEdit = workspaceEdits[0];
				const otherEdits = workspaceEdits.slice(1);

				mergeWorkspaceEdits(mainEdit, ...otherEdits);

				if (mainEdit.changes) {
					for (const uri in mainEdit.changes) {
						mainEdit.changes[uri] = dedupe.withTextEdits(mainEdit.changes[uri]);
					}
				}

				return workspaceEdits[0];
			},
		);
	};
}

export function mergeWorkspaceEdits(original: vscode.WorkspaceEdit, ...others: vscode.WorkspaceEdit[]) {
	for (const other of others) {
		for (const uri in other.changeAnnotations) {
			if (!original.changeAnnotations) {
				original.changeAnnotations = {};
			}
			original.changeAnnotations[uri] = other.changeAnnotations[uri];
		}
		for (const uri in other.changes) {
			if (!original.changes) {
				original.changes = {};
			}
			if (!original.changes[uri]) {
				original.changes[uri] = [];
			}
			const edits = other.changes[uri];
			original.changes[uri] = original.changes[uri].concat(edits);
		}
		if (other.documentChanges) {
			if (!original.documentChanges) {
				original.documentChanges = [];
			}
			for (const docChange of other.documentChanges) {
				pushEditToDocumentChanges(original.documentChanges, docChange);
			}
		}
	}
}
