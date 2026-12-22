import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getPlugins, getSourceRange } from '../utils/featureWorkers';
import { transformWorkspaceSymbol } from '../utils/transform';

export interface WorkspaceSymbolData {
	original: Pick<vscode.WorkspaceSymbol, 'data'>;
	pluginIndex: number;
}

export function register(context: LanguageServiceContext) {
	return async (query: string, token = NoneCancellationToken) => {
		const symbolsList: vscode.WorkspaceSymbol[][] = [];

		for (const plugin of getPlugins(context, capabilities => capabilities.workspaceSymbolProvider)) {
			if (token.isCancellationRequested) {
				break;
			}
			if (!plugin[1].provideWorkspaceSymbols) {
				continue;
			}
			const embeddedSymbols = await plugin[1].provideWorkspaceSymbols(query, token);
			if (!embeddedSymbols) {
				continue;
			}
			const symbols = embeddedSymbols
				.map(symbol =>
					transformWorkspaceSymbol(symbol, loc => {
						const embedded = context.getEmbeddedDocument(URI.parse(loc.uri));

						if (embedded) {
							const range = getSourceRange(embedded, loc.range);
							if (range) {
								return { uri: embedded.source.uri, range };
							}
						}
						else {
							return loc;
						}
					})
				)
				.filter(symbol => !!symbol);

			symbols?.forEach(symbol => {
				if (plugin[0].capabilities.workspaceSymbolProvider?.resolveProvider) {
					symbol.data = {
						original: {
							data: symbol.data,
						},
						pluginIndex: context.plugins.indexOf(plugin),
					} satisfies WorkspaceSymbolData;
				}
				else {
					delete symbol.data;
				}
			});

			symbolsList.push(symbols);
		}

		return symbolsList.flat();
	};
}
