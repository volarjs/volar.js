import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getDocuments, getSourceEditRange } from '../utils/featureWorkers';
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

			const docs = getDocuments(context, URI.parse(data.uri))
				.find(({ document }) => document.uri === data.embeddedDocumentUri);
			if (docs) {
				item = await plugin[1].resolveCompletionItem(item, token);
				item = plugin[1].transformCompletionItem?.(item) ?? transformCompletionItem(
					item,
					range => getSourceEditRange(docs, range),
					docs.document,
					context,
				);
			}
		}

		delete item.data;
		return item;
	};
}
