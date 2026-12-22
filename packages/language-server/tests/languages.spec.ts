import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { MarkupContent } from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';

const workspace = path.join(__dirname, 'fixtures/languages');
let server: LanguageServerHandle;

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/languagesServer.js'), __dirname);
	await server.initialize(URI.file(workspace).toString(), {});
});

afterAll(async () => {
	await server.shutdown();
});

async function getLanguageId(uri: string) {
	const hover = await server.sendHoverRequest(uri, { line: 0, character: 0 });
	return (hover?.contents as MarkupContent).value;
}

test('a closed file has the language that the plugins list, and an open one the language of the editor', async () => {
	const uris = ['a.ts', 'a.page.ts', 'a.txt'].map(name => URI.file(path.join(workspace, name)).toString());
	expect(await Promise.all(uris.map(getLanguageId))).toEqual(['typescript', 'page', 'plaintext']);

	await server.openTextDocument(path.join(workspace, 'a.page.ts'), 'typescript');
	expect(await getLanguageId(uris[1])).toBe('typescript');
});
