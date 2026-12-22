import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getPlugins } from '../utils/featureWorkers';
import { transformDiagnostic } from './provideDiagnostics';

export function register(context: LanguageServiceContext) {
	return async (token = NoneCancellationToken) => {
		const allItems: vscode.WorkspaceDocumentDiagnosticReport[] = [];

		for (const plugin of getPlugins(context, capabilities => capabilities.diagnosticProvider?.workspaceDiagnostics)) {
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
							return {
								...item,
								items: item.items
									.map(error => transformDiagnostic(context, error, embedded))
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
