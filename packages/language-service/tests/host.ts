import type { LanguagePlugin } from '@volar/language-core';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import type { LanguageServiceHost } from '../index';

/** A host with the documents that a test sets, all of one language, which gives them all to one plugin. */
export function createHost(languagePlugin?: LanguagePlugin, languageId = 'test') {
	const documents = new Map<string, TextDocument>();
	return {
		getDocument: uri => documents.get(uri.toString()),
		getLanguagePlugin: () => languagePlugin,
		/** Opens the document, or changes it in place, as the documents of a language server do. */
		set(uri: URI, text: string) {
			const document = documents.get(uri.toString());
			if (document) {
				TextDocument.update(document, [{ text }], document.version + 1);
			}
			else {
				documents.set(uri.toString(), TextDocument.create(uri.toString(), languageId, 0, text));
			}
		},
	} satisfies LanguageServiceHost & Record<string, unknown>;
}
