import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { forEachMappedScript, getSourceRange } from '../utils/featureWorkers';
import { transformCompletionItem } from '../utils/transform';
import type { ServiceCompletionData } from './provideCompletionItems';

export function register(context: LanguageServiceContext) {
	return async (item: vscode.CompletionItem, token = NoneCancellationToken) => {
		const data: ServiceCompletionData | undefined = item.data;
		if (data) {
			const plugin = context.plugins[data.pluginIndex];

			if (!plugin[1].resolveCompletionItem) {
				delete item.data;
				return item;
			}

			item = Object.assign(item, data.original);

			if (data.embeddedDocumentUri) {
				const embedded = context.getEmbeddedDocument(URI.parse(data.embeddedDocumentUri));

				if (embedded) {
					for (const docs of forEachMappedScript(context, embedded)) {
						item = await plugin[1].resolveCompletionItem(item, token);
						item = plugin[1].transformCompletionItem?.(item) ?? transformCompletionItem(
							item,
							embeddedRange => getSourceRange(docs, embeddedRange),
							embedded.document,
							context,
						);
					}
				}
			}
			else {
				item = await plugin[1].resolveCompletionItem(item, token);
			}
		}

		delete item.data;
		return item;
	};
}
