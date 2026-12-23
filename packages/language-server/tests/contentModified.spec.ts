import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';
import { DocumentDiagnosticRequest, DocumentFormattingRequest, LSPErrorCodes } from '../node';

let server: LanguageServerHandle;

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/editedServer.js'), __dirname);
	await server.initialize('file:///', {});
});

afterAll(async () => {
	await server.shutdown();
});

test('a plugin that cannot answer because of an edit makes the client ask again', async () => {
	const { uri } = await server.openUntitledDocument('plaintext', 'text');
	const textDocument = { uri };
	await expect(server.sendHoverRequest(uri, { line: 0, character: 0 })).rejects
		.toMatchObject({ code: LSPErrorCodes.ContentModified });
	await expect(
		server.connection.sendRequest(DocumentFormattingRequest.type, {
			textDocument,
			options: { tabSize: 4, insertSpaces: true },
		}),
	).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
	await expect(server.connection.sendRequest(DocumentDiagnosticRequest.type, { textDocument })).rejects
		.toMatchObject({ code: LSPErrorCodes.ServerCancelled, data: { retriggerRequest: true } });
});
