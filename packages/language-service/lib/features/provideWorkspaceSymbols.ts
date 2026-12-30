import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { forEachMappedScript, getSourceRange, workspaceFeatureWorker } from '../utils/featureWorkers';
import { transformWorkspaceSymbol } from '../utils/transform';

export interface WorkspaceSymbolData {
	original: Pick<vscode.WorkspaceSymbol, 'data'>;
	pluginIndex: number;
}

export function register(createContext: () => LanguageServiceContext) {
	return async (query: string, token = NoneCancellationToken) => {
		const symbols: vscode.WorkspaceSymbol[] = [];

		await workspaceFeatureWorker(
			createContext,
			token,
			plugin => plugin.provideWorkspaceSymbols?.(query, token),
			(embeddedSymbols, context, plugin) => {
				const pluginIndex = context.plugins.indexOf(plugin);
				for (const embeddedSymbol of embeddedSymbols) {
					const symbol = transformWorkspaceSymbol(embeddedSymbol, loc => {
						const uri = URI.parse(loc.uri);
						const embedded = context.getEmbeddedDocument(uri);

						if (embedded) {
							for (const docs of forEachMappedScript(context, embedded)) {
								const range = getSourceRange(docs, loc.range);
								if (range) {
									return { uri: docs[0].uri, range };
								}
							}
						}
						// a code that the file does not have any more has no place
						else if (!context.decodeEmbeddedDocumentUri(uri)) {
							return loc;
						}
					});
					if (!symbol) {
						continue;
					}
					const { data, ...rest } = symbol;
					symbols.push(
						plugin[1].resolveWorkspaceSymbol
							? { ...rest, data: { original: { data }, pluginIndex } satisfies WorkspaceSymbolData }
							: rest,
					);
				}
			},
		);

		return symbols;
	};
}
