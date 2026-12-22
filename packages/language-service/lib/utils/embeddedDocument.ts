import { getMapper, type SourceScript, type VirtualCode } from '@volar/language-core';
import type { URI } from 'vscode-uri';
import type { EmbeddedDocument, LanguageServiceContext } from '../types';

/** By the document that a service plugin is given. */
const embeddedDocuments = new WeakMap<object, EmbeddedDocument>();

export function getEmbeddedDocumentOf(document: object) {
	return embeddedDocuments.get(document);
}

/** The document of `code`, which was generated from `script`. */
export function toEmbeddedDocument(
	{ documents, encodeEmbeddedDocumentUri }: LanguageServiceContext,
	script: SourceScript<URI>,
	code: VirtualCode,
): EmbeddedDocument {
	const document = documents.get(encodeEmbeddedDocumentUri(script.id, code.id), code.languageId, code.snapshot);
	let embedded = embeddedDocuments.get(document);
	if (embedded?.script !== script || embedded.code !== code) {
		embedded = {
			script,
			code,
			source: documents.get(script.id, script.languageId, script.snapshot),
			document,
			get map() {
				return getMapper(script, code);
			},
		};
		embeddedDocuments.set(document, embedded);
	}
	return embedded;
}
