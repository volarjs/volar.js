import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';
import { DocumentDiagnosticRequest, LogMessageNotification, LSPErrorCodes, MessageType } from '../node';

let server: LanguageServerHandle;
const errors: string[] = [];

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/throwingPluginServer.js'), __dirname);
	server.connection.onNotification(LogMessageNotification.type, ({ type, message }) => {
		if (type === MessageType.Error) {
			errors.push(message);
		}
	});
	await server.initialize('file:///', {});
});

afterAll(async () => {
	await server.shutdown();
});

test('an error inside of a request or a diagnostics pass fails only that', async () => {
	const start = { line: 0, character: 0 };
	const requested = await server.openUntitledDocument('invalid', 'text');
	const onlyOpened = await server.openUntitledDocument('invalid', 'text');
	await expect(server.sendHoverRequest(requested.uri, start)).rejects.toThrow('no virtual code');
	// the diagnostics of an open document are pushed without a request
	await expect.poll(() => errors.find(error => error.includes(onlyOpened.uri)), { timeout: 4000 })
		.toContain('no virtual code');
	expect(server.process.exitCode).toBeNull();
	const valid = await server.openUntitledDocument('valid', 'text');
	expect(await server.sendHoverRequest(valid.uri, start)).toMatchObject({ contents: { value: 'hover' } });
});

test('a plugin that cannot answer because of an edit makes the client ask again', async () => {
	const { uri } = await server.openUntitledDocument('edited', 'text');
	await expect(server.sendHoverRequest(uri, { line: 0, character: 0 })).rejects
		.toMatchObject({ code: LSPErrorCodes.ContentModified });
	await expect(server.connection.sendRequest(DocumentDiagnosticRequest.type, { textDocument: { uri } })).rejects
		.toMatchObject({ code: LSPErrorCodes.ServerCancelled, data: { retriggerRequest: true } });
});
