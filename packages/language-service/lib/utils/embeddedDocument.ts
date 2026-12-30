import { getMapper, type SourceScript, type VirtualCode } from '@volar/language-core';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import type { EmbeddedDocument, LanguageServiceContext } from '../types';
import { createUriMap, type UriMap } from './uriMap';

interface ContextDocuments {
	/** Of each version of a script, by its codes. */
	scripts: WeakMap<SourceScript<URI>, Map<VirtualCode, EmbeddedDocument>>;
	/**
	 * The document that was made last for a code, by its URI, as long as something has it. Undefined for a request about an
	 * earlier version: no document leads to that version after the request.
	 */
	last: UriMap<WeakRef<TextDocument>> | undefined;
	/** The version of the next document, by its URI. */
	versions: UriMap<number>;
}

/** By `context.documents`, which the contexts of all requests to a language service have in common. */
const contextDocuments = new WeakMap<LanguageServiceContext['documents'], ContextDocuments>();
/** By the document that a service plugin is given. */
const embeddedDocuments = new WeakMap<object, EmbeddedDocument>();

export function getEmbeddedDocumentOf(document: object) {
	return embeddedDocuments.get(document);
}

/**
 * From now on, the document of `embedded` leads to it, and not to another version with the same text. This is done each time that a
 * plugin is asked about it: another request may have asked for another version while the plugin before it waited.
 */
export function leadToVersion(embedded: EmbeddedDocument | undefined) {
	if (embedded) {
		embeddedDocuments.set(embedded.document, embedded);
	}
}

/** The `documents` for the context of a request about an earlier version of a script. */
export function createDocumentsOfEarlierVersion(context: LanguageServiceContext): LanguageServiceContext['documents'] {
	const documents = { ...context.documents };
	contextDocuments.set(documents, { ...getContextDocuments(context), last: undefined });
	return documents;
}

/**
 * The document of `code`, which was generated from `script`. A text that did not change since an earlier version of the script
 * keeps its document, by which the service plugins find what they made of it.
 */
export function toEmbeddedDocument(
	context: LanguageServiceContext,
	script: SourceScript<URI>,
	code: VirtualCode,
): EmbeddedDocument {
	const { scripts, last: lastDocuments } = getContextDocuments(context);
	let codes = scripts.get(script);
	if (!codes) {
		scripts.set(script, codes = new Map());
	}
	let embedded = codes.get(code);
	if (!lastDocuments) {
		if (!embedded || embeddedDocuments.get(embedded.document) !== embedded) {
			codes.set(code, embedded = createEmbeddedDocument(context, script, code));
		}
		return embedded;
	}
	if (!embedded) {
		const uri = context.encodeEmbeddedDocumentUri(script.id, code.id);
		const last = lastDocuments.get(uri)?.deref();
		embedded = createEmbeddedDocument(
			context,
			script,
			code,
			last?.languageId === code.languageId && last.getText() === code.text ? last : undefined,
		);
		codes.set(code, embedded);
		lastDocuments.set(uri, new WeakRef(embedded.document));
	}
	leadToVersion(embedded);
	return embedded;
}

/** The document of `code` with another text, which a request makes of it. */
export function toEmbeddedDocumentWithText(
	context: LanguageServiceContext,
	script: SourceScript<URI>,
	code: VirtualCode,
	text: string,
): EmbeddedDocument {
	return text === code.text
		? toEmbeddedDocument(context, script, code)
		: createEmbeddedDocument(context, script, code, createDocument(context, script, code, text));
}

function createEmbeddedDocument(
	context: LanguageServiceContext,
	script: SourceScript<URI>,
	code: VirtualCode,
	document = createDocument(context, script, code),
): EmbeddedDocument {
	const embedded: EmbeddedDocument = {
		script,
		code,
		source: context.documents.get(script.id, script.languageId, script.snapshot),
		document,
		get map() {
			return getMapper(script, code);
		},
	};
	leadToVersion(embedded);
	return embedded;
}

function createDocument(
	context: LanguageServiceContext,
	script: SourceScript<URI>,
	code: VirtualCode,
	text = code.text,
) {
	const uri = context.encodeEmbeddedDocumentUri(script.id, code.id);
	const { versions } = getContextDocuments(context);
	const version = versions.get(uri) ?? 0;
	versions.set(uri, version + 1);
	return TextDocument.create(uri.toString(), code.languageId, version, text);
}

function getContextDocuments(context: LanguageServiceContext) {
	let documents = contextDocuments.get(context.documents);
	if (!documents) {
		documents = { scripts: new WeakMap(), last: createUriMap(), versions: createUriMap() };
		contextDocuments.set(context.documents, documents);
	}
	return documents;
}
