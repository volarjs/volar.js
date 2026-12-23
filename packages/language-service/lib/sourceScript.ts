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

/** Makes a version of a document, with the code that `languagePlugin` generates from it. */
export function createSourceScript(
	uri: URI,
	languageId: string,
	text: string,
	languagePlugin: LanguagePlugin | undefined,
): SourceScript {
	return generateSourceScript(uri, createDocument(uri.toString(), languageId, text), languagePlugin, undefined);
}

/**
 * Makes the version of a document that follows `old`. Returns `old` itself if nothing changed. Else its code is given to the
 * plugin, and a text that did not change keeps its `TextDocument`, by which the service plugins find what they made of it.
 * `old` can still be read, as by a request that is not answered yet.
 */
export function updateSourceScript(
	old: SourceScript,
	languageId: string,
	text: string,
	languagePlugin: LanguagePlugin | undefined,
): SourceScript {
	const { uri } = old;
	const document = keepDocument(old.document, languageId, text) ?? createDocument(uri.toString(), languageId, text);
	const isSamePlugin = old.generated?.languagePlugin === languagePlugin;
	return isSamePlugin && document === old.document
		? old
		: generateSourceScript(uri, document, languagePlugin, isSamePlugin ? old : undefined);
}

/** `old` is an earlier version with code of the same plugin. */
function generateSourceScript(
	uri: URI,
	document: TextDocument,
	languagePlugin: LanguagePlugin | undefined,
	old: SourceScript | undefined,
): SourceScript {
	const documents = new Map<string | undefined, EmbeddedDocument>();
	const script: SourceScript = {
		uri,
		document,
		generated: languagePlugin && {
			languagePlugin,
			root: languagePlugin.createVirtualCode(getFileName(uri), document.getText(), old?.generated?.root),
		},
		documents,
	};
	if (script.generated) {
		const { root } = script.generated;
		if ('languageId' in root || 'mappings' in root) {
			throw new Error(
				`createVirtualCode returned an object with "languageId" or "mappings" for ${document.uri}. It is not a virtual code: the file `
					+ 'is a document without it. Leave them out if they are those of the file, else put the code into "embeddedCodes".',
			);
		}
		addEmbeddedDocuments(script, root.embeddedCodes, documents, old?.documents);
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
