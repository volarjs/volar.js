import {
	createMapper,
	type LanguagePlugin,
	type Mapper,
	SpanMap,
	SpanMapKind,
	type VirtualCode,
} from '@volar/language-core';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import type { EmbeddedDocument, MappedDocument, SourceScript } from './types';
import { encodeEmbeddedDocumentUri } from './utils/embeddedDocumentUri';
import { getFileName } from './utils/fileName';

let lastVersion = 0;

/** By the document that a service plugin is given: the version that was made last with it, if a text stayed the same. */
const embeddedDocuments = new WeakMap<object, EmbeddedDocument>();

export function getEmbeddedDocumentOf(document: object) {
	return embeddedDocuments.get(document);
}

/**
 * Makes a version of a document, with the code that `languagePlugin` generates from it.
 *
 * `old` is an earlier version of the same document. It is returned itself if nothing changed. Else its code is given to the
 * plugin, and a text that did not change keeps its `TextDocument`, by which the service plugins find what they made of it.
 */
export function createSourceScript(
	uri: URI,
	languageId: string,
	text: string,
	languagePlugin: LanguagePlugin | undefined,
	old?: SourceScript,
): SourceScript {
	const document = keepDocument(old?.document, languageId, text) ?? createDocument(uri.toString(), languageId, text);
	if (old?.document === document && old.generated?.languagePlugin === languagePlugin) {
		return old;
	}
	const oldVersion = old?.generated?.languagePlugin === languagePlugin ? old : undefined;
	const generated = languagePlugin && {
		languagePlugin,
		root: languagePlugin.createVirtualCode(getFileName(uri), text, oldVersion?.generated?.root),
	};
	if (generated && ('languageId' in generated.root || 'mappings' in generated.root)) {
		throw new Error(
			`createVirtualCode returned an object with "languageId" or "mappings" for ${document.uri}. It is not a virtual code: the file `
				+ 'is a document without it. Leave them out if they are those of the file, else put the code into "embeddedCodes".',
		);
	}
	return createScript(uri, document, generated, oldVersion?.documents);
}

/**
 * `script`, whose documents all lead to it. A document leads to the version that was made last with it: if that is another one by
 * now, these are new documents for the same code.
 */
export function toScriptWithOwnDocuments(script: SourceScript): SourceScript {
	if ([...script.documents.values()].every(embedded => embeddedDocuments.get(embedded.document) === embedded)) {
		return script;
	}
	const { uri, document: { languageId }, generated } = script;
	return createScript(uri, createDocument(uri.toString(), languageId, script.document.getText()), generated, undefined);
}

function createScript(
	uri: URI,
	document: TextDocument,
	generated: SourceScript['generated'],
	oldDocuments: SourceScript['documents'] | undefined,
) {
	const documents = new Map<string | undefined, EmbeddedDocument>();
	const script: SourceScript = { uri, document, generated, documents };
	if (generated) {
		addEmbeddedDocuments(script, generated.root.embeddedCodes, documents, oldDocuments);
	}
	addDocument(documents, { script, code: undefined, ...mapToItself(document) });
	return script;
}

/** A document that is its own source. */
export function mapToItself(document: TextDocument): MappedDocument {
	const end = document.getText().length;
	const map = new SpanMap([{
		virtualStart: 0,
		virtualEnd: end,
		originalStart: 0,
		originalEnd: end,
		kind: SpanMapKind.Verbatim,
	}]);
	return { source: document, document, map };
}

/** The document of a code with another text, which a request makes of it. It leads to the same code and script. */
export function toDocumentWithText(embedded: EmbeddedDocument, text: string): TextDocument {
	if (text === embedded.document.getText()) {
		return embedded.document;
	}
	const document = createDocument(embedded.document.uri, embedded.document.languageId, text);
	embeddedDocuments.set(document, { ...embedded, document });
	return document;
}

function addEmbeddedDocuments(
	script: SourceScript,
	codes: readonly VirtualCode[],
	documents: Map<string | undefined, EmbeddedDocument>,
	oldDocuments: SourceScript['documents'] | undefined,
) {
	for (const code of codes) {
		addEmbeddedDocuments(script, code.embeddedCodes ?? [], documents, oldDocuments);
		if (documents.has(code.id)) {
			throw new Error(`Two virtual codes of ${script.document.uri} have the ID "${code.id}".`);
		}
		const oldDocument = oldDocuments?.get(code.id)?.document;
		const document = keepDocument(oldDocument, code.languageId, code.text) ?? createDocument(
			oldDocument?.uri ?? encodeEmbeddedDocumentUri(script.uri, code.id).toString(),
			code.languageId,
			code.text,
		);
		let map: Mapper | undefined;
		addDocument(documents, {
			script,
			code,
			source: script.document,
			document,
			get map() {
				return map ??= createMapper(code, script.document.getText(), script.document.uri);
			},
		});
	}
}

function addDocument(documents: Map<string | undefined, EmbeddedDocument>, embedded: EmbeddedDocument) {
	documents.set(embedded.code?.id, embedded);
	embeddedDocuments.set(embedded.document, embedded);
}

function keepDocument(old: TextDocument | undefined, languageId: string, text: string) {
	return old?.languageId === languageId && old.getText() === text ? old : undefined;
}

/** A document has a version that no other has: one that is closed and opened again is not taken for what it was before. */
function createDocument(uri: string, languageId: string, text: string) {
	return TextDocument.create(uri, languageId, ++lastVersion, text);
}
