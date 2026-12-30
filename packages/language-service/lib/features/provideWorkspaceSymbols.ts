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
					const symbol = toSourceSymbol(embeddedSymbol, context);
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

/** `symbol` at its place in the source file; none if it has no range there, or is in a code that the file does not have any more. */
export function toSourceSymbol(symbol: vscode.WorkspaceSymbol, context: LanguageServiceContext) {
	const uri = URI.parse(symbol.location.uri);
	const embedded = context.getEmbeddedDocument(uri);
	if (!embedded) {
		return context.decodeEmbeddedDocumentUri(uri) ? undefined : symbol;
	}
	if (!('range' in symbol.location)) {
		return { ...symbol, location: { uri: embedded.source.uri } };
	}
	return transformWorkspaceSymbol(symbol, location => {
		for (const docs of forEachMappedScript(context, embedded)) {
			const range = getSourceRange(docs, location.range);
			if (range) {
				return { uri: docs[0].uri, range };
			}
		}
	});
}
