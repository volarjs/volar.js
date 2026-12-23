import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';
import { PublishDiagnosticsNotification } from '..';

let server: LanguageServerHandle;

const published = new Map<string, string[]>();

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/diagnosticsServer.js'), __dirname);
	server.connection.onNotification(PublishDiagnosticsNotification.type, ({ uri, diagnostics }) => {
		published.set(uri, diagnostics.map(diagnostic => diagnostic.message));
	});
	// a client without `workspace.diagnostics` gets the diagnostics pushed
	await server.initialize('file:///', {});
});

afterAll(async () => {
	await server.shutdown();
});

test('documents opened at once each get their diagnostics', async () => {
	const documents = await Promise.all(['a', 'b', 'c'].map(text => server.openUntitledDocument('plaintext', text)));
	await expect.poll(() => documents.map(({ uri }) => published.get(uri)), { timeout: 4000 })
		.toEqual([['a'], ['b'], ['c']]);
});

test('files that are closed before their turn do not delay the others', async () => {
	const { uri } = await server.openUntitledDocument('plaintext', 'waiting');
	for (let i = 0; i < 20; i++) {
		const closed = await server.openUntitledDocument('plaintext', 'closed');
		await server.closeTextDocument(closed.uri);
	}
	// Each turn takes 250 ms.
	await expect.poll(() => published.get(uri), { timeout: 4000 }).toEqual(['waiting']);
});

test('a file that is closed while its diagnostics are computed has none', async () => {
	const asked = new Promise<void>(resolve => server.connection.onNotification('test/asked', resolve));
	const { uri } = await server.openUntitledDocument('plaintext', 'slow');
	await asked;
	await server.closeTextDocument(uri);
	await new Promise(resolve => setTimeout(resolve, 500));
	expect(published.get(uri)).toEqual([]);
});

test('a document whose diagnostics are due after the shutdown gets none', async () => {
	const server = startLanguageServer(path.join(__dirname, 'fixtures/diagnosticsServer.js'), __dirname);
	try {
		const published: string[] = [];
		server.connection.onNotification(PublishDiagnosticsNotification.type, ({ uri }) => {
			published.push(uri);
		});
		await server.initialize('file:///', {});
		await server.openUntitledDocument('plaintext', 'late');
		await server.shutdown();
		// They are due 250 ms after the change.
		await new Promise(resolve => setTimeout(resolve, 500));
		expect(published).toEqual([]);
	}
	finally {
		server.process.kill();
	}
});
