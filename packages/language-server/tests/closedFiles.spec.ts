import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';

let server: LanguageServerHandle;

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/countingServer.js'), __dirname);
	await server.initialize('file:///', {});
});

afterAll(async () => {
	await server.shutdown();
});

async function open() {
	const { uri } = await server.openUntitledDocument('text', 'text');
	await server.sendHoverRequest(uri, { line: 0, character: 0 });
	return uri;
}

test('keeps the code of open files only', async () => {
	const countCodes = () => server.connection.sendRequest('test/countCodes');
	const uris = [await open(), await open()];
	expect(await countCodes()).toBe(2);

	await server.closeTextDocument(uris[0]);
	expect(await countCodes()).toBe(1);

	await server.connection.sendRequest('test/reload');
	await open();
	expect(await countCodes()).toBe(1);

	await server.closeTextDocument(uris[1]);
	expect(await countCodes()).toBe(1);
});
