import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { MarkupContent } from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';

const workspace = path.join(__dirname, 'fixtures/languages');
let server: LanguageServerHandle;
let simpleServer: LanguageServerHandle;

async function startServer(initializationOptions: {}) {
	const server = startLanguageServer(path.join(__dirname, 'fixtures/languagesServer.js'), __dirname);
	await server.initialize(URI.file(workspace).toString(), initializationOptions);
	return server;
}

beforeAll(async () => {
	server = await startServer({});
	simpleServer = await startServer({ simple: true });
});

afterAll(async () => {
	await server.shutdown();
	await simpleServer.shutdown();
});

async function getLanguageId(uri: string, from = server) {
	const hover = await from.sendHoverRequest(uri, { line: 0, character: 0 });
	return (hover?.contents as MarkupContent).value;
}

test('a closed file has the language that the plugins list, and an open one the language of the editor', async () => {
	const uris = ['a.ts', 'a.page.ts', 'a.txt'].map(name => URI.file(path.join(workspace, name)).toString());
	expect(await Promise.all(uris.map(uri => getLanguageId(uri)))).toEqual(['typescript', 'page', 'plaintext']);

	await server.openTextDocument(path.join(workspace, 'a.page.ts'), 'typescript');
	expect(await getLanguageId(uris[1])).toBe('typescript');
});

test('a plugin gets the same file name of a document from a server with or without a TypeScript project', async () => {
	const folder = URI.file(workspace).fsPath.replace(/\\/g, '/');
	const names = [
		[URI.file(path.join(workspace, 'a.named')).toString(), 'named', `${folder}/a.named`],
		['untitled:Untitled-1', 'named', '/untitled%3A%2F%2FUntitled-1'],
		['untitled:/a/New.named', 'plaintext', '/untitled%3A%2F%2F/a/New.named'],
		['untitled:/a/Associated.named', 'plaintext', '/untitled%3A%2F%2F/a/Associated.named+'],
		['git:/a/b.named?%7B%22ref%22%3A%22~%22%7D', 'plaintext', '/git%3A%2F%2F/a/b.named'],
	];
	for (const from of [server, simpleServer]) {
		await from.openInMemoryDocument('untitled:/a/Associated.named.more', 'plaintext', '');
		for (const [uri, languageId, name] of names) {
			await from.openInMemoryDocument(uri, languageId, 'text');
			expect(await getLanguageId(uri, from)).toBe(name);
		}
	}
});
