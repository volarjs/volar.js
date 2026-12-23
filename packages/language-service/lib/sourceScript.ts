import { createMapper, type LanguagePlugin, type Mapper, type VirtualCode } from '@volar/language-core';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import type { EmbeddedDocument, SourceScript } from './types';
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
	if (!languagePlugin) {
		return { uri, document };
	}
	const oldCodes = old?.generated?.languagePlugin === languagePlugin ? old.generated : undefined;
	const root = languagePlugin.createVirtualCode(getFileName(uri), text, oldCodes?.root);
	const embeddedDocuments = new Map<string, EmbeddedDocument>();
	const script: SourceScript = { uri, document, generated: { languagePlugin, root, embeddedDocuments } };
	addEmbeddedDocuments(script, root, embeddedDocuments, oldCodes?.embeddedDocuments);
	return script;
}

/**
 * What `script` would be with another text, which the host does not have: a request tries it out. Its documents are its own, also
 * if their text did not change, so that those of `script` still lead to `script`.
 */
export function withText(script: SourceScript, text: string): SourceScript {
	if (!script.generated || text === script.document.getText()) {
		return script;
	}
	const { languagePlugin, root } = script.generated;
	return createSourceScript(script.uri, script.document.languageId, text, languagePlugin, {
		...script,
		generated: { languagePlugin, root, embeddedDocuments: new Map() },
	});
}

/** The document of a code with another text, which a request makes of it. It leads to the same code and script. */
export function toDocumentWithText(embedded: EmbeddedDocument, text: string): TextDocument {
	if (text === embedded.code.text) {
		return embedded.document;
	}
	const document = createDocument(embedded.document.uri, embedded.document.languageId, text);
	embeddedDocuments.set(document, { ...embedded, document });
	return document;
}

function addEmbeddedDocuments(
	script: SourceScript,
	code: VirtualCode,
	documents: Map<string, EmbeddedDocument>,
	oldDocuments: ReadonlyMap<string, EmbeddedDocument> | undefined,
) {
	for (const embeddedCode of code.embeddedCodes ?? []) {
		addEmbeddedDocuments(script, embeddedCode, documents, oldDocuments);
	}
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
	const embeddedDocument: EmbeddedDocument = {
		script,
		code,
		source: script.document,
		document,
		get map() {
			return map ??= createMapper(code, script.document.getText(), script.document.uri);
		},
	};
	documents.set(code.id, embeddedDocument);
	embeddedDocuments.set(document, embeddedDocument);
}

function keepDocument(old: TextDocument | undefined, languageId: string, text: string) {
	return old?.languageId === languageId && old.getText() === text ? old : undefined;
}

/** A document has a version that no other has: one that is closed and opened again is not taken for what it was before. */
function createDocument(uri: string, languageId: string, text: string) {
	return TextDocument.create(uri, languageId, ++lastVersion, text);
}
