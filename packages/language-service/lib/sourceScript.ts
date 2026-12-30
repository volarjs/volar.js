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

/** By the document that a service plugin is given: the version that a plugin was asked about last with it, if a text stayed the same. */
const embeddedDocuments = new WeakMap<object, EmbeddedDocument>();

export function getEmbeddedDocumentOf(document: object) {
	return embeddedDocuments.get(document);
}

/** From now on, the document of `embedded` leads to it, and not to another version with the same text. */
export function leadToVersion(embedded: MappedDocument | EmbeddedDocument) {
	if ('script' in embedded) {
		embeddedDocuments.set(embedded.document, embedded);
	}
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

/** `embedded` with a document of another text, which a request makes of it. */
export function toDocumentWithText(embedded: EmbeddedDocument, text: string): EmbeddedDocument {
	return text === embedded.document.getText()
		? embedded
		: { ...embedded, document: createDocument(embedded.document.uri, embedded.document.languageId, text) };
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
	leadToVersion(embedded);
}

function keepDocument(old: TextDocument | undefined, languageId: string, text: string) {
	return old?.languageId === languageId && old.getText() === text ? old : undefined;
}

/** A document has a version that no other has: one that is closed and opened again is not taken for what it was before. */
function createDocument(uri: string, languageId: string, text: string) {
	return TextDocument.create(uri, languageId, ++lastVersion, text);
}
