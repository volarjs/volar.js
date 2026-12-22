import * as vscode from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { type LanguageServerState } from '../types';

export function register(server: LanguageServerState) {
	const syncedDocumentParsedUriToUri = new Map<string, string>();
	const documents = new vscode.TextDocuments(TextDocument);

	documents.listen(server.connection);
	documents.onDidOpen(({ document }) => {
		const parsedUri = URI.parse(document.uri);
		syncedDocumentParsedUriToUri.set(parsedUri.toString(), document.uri);
	});
	documents.onDidClose(({ document }) => {
		const parsedUri = URI.parse(document.uri);
		syncedDocumentParsedUriToUri.delete(parsedUri.toString());
	});

	server.onInitialize(serverCapabilities => {
		serverCapabilities.textDocumentSync = vscode.TextDocumentSyncKind.Incremental;
	});

	return {
		all: documents.all.bind(documents),
		onDidChangeContent: documents.onDidChangeContent.bind(documents),
		onDidOpen: documents.onDidOpen.bind(documents),
		onDidClose: documents.onDidClose.bind(documents),
		onDidSave: documents.onDidSave.bind(documents),
		get(uri: URI) {
			return documents.get(getSyncedDocumentKey(uri) ?? uri.toString());
		},
	};

	function getSyncedDocumentKey(uri: URI) {
		const originalUri = syncedDocumentParsedUriToUri.get(uri.toString());
		if (originalUri) {
			return originalUri;
		}
	}
}
