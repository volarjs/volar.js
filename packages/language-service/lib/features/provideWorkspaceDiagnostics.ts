import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { type DocumentsAndMap } from '../utils/featureWorkers';
import { transformDiagnostic } from './provideDiagnostics';

export function register(context: LanguageServiceContext) {
	return async (token = NoneCancellationToken) => {
		const allItems: vscode.WorkspaceDocumentDiagnosticReport[] = [];

		for (const plugin of context.plugins) {
			if (context.disabledServicePlugins.has(plugin[1])) {
				continue;
			}
			if (token.isCancellationRequested) {
				break;
			}
			if (!plugin[1].provideWorkspaceDiagnostics) {
				continue;
			}
			const report = await plugin[1].provideWorkspaceDiagnostics(token);
			if (!report) {
				continue;
			}
			const items = report
				.map<vscode.WorkspaceDocumentDiagnosticReport>(item => {
					const embedded = context.getEmbeddedDocument(URI.parse(item.uri));

					if (embedded) {
						if (item.kind === 'unchanged') {
							return {
								...item,
								uri: embedded.source.uri,
							};
						}
						else {
							const docs: DocumentsAndMap = [embedded.source, embedded.document, embedded.map];
							return {
								...item,
								items: item.items
									.map(error => transformDiagnostic(context, error, docs))
									.filter(error => !!error),
							};
						}
					}
					else {
						if (item.kind === 'unchanged') {
							return item;
						}
						return {
							...item,
							items: item.items
								.map(error => transformDiagnostic(context, error, undefined))
								.filter(error => !!error),
						};
					}
				});

			allItems.push(...items);
		}

		return allItems;
	};
}
