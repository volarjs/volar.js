import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';
import { CodeActionRequest, CodeActionResolveRequest } from '../node';

let server: LanguageServerHandle;

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/codeActionServer.js'), __dirname);
	await server.initialize('file:///', {});
});

afterAll(async () => {
	await server.shutdown();
});

// An editor resolves every action without an edit when one plugin of the server resolves its own.
test('a code action whose plugin resolves none is resolved to itself', async () => {
	const { uri } = await server.openUntitledDocument('plaintext', '');
	const position = { line: 0, character: 0 };
	const actions = await server.connection.sendRequest(CodeActionRequest.type, {
		textDocument: { uri },
		range: { start: position, end: position },
		context: { diagnostics: [] },
	});
	const resolved = [];
	for (const action of actions ?? []) {
		resolved.push(await server.connection.sendRequest(CodeActionResolveRequest.type, action as any));
	}
	expect(resolved).toEqual([
		{ title: 'complete', command: { title: '', command: 'run' } },
		{ title: 'to resolve', command: { title: '', command: 'of the plugin' } },
	]);
});
