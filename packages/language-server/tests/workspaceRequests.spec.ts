import * as path from 'path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';
import {
	LSPErrorCodes,
	WorkspaceDiagnosticRequest,
	type WorkspaceSymbol,
	WorkspaceSymbolRequest,
	WorkspaceSymbolResolveRequest,
} from '../node';

let server: LanguageServerHandle;

beforeEach(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/workspaceServer.js'), __dirname);
	await server.initialize('file:///', {}, { workspace: { diagnostics: {} } });
});

afterEach(async () => {
	await server.shutdown();
});

const rangeOfLine = (line: number, length: number) => ({
	start: { line, character: 0 },
	end: { line, character: length },
});

const getSymbols = (query: string) =>
	server.connection.sendRequest(WorkspaceSymbolRequest.type, { query }) as Promise<WorkspaceSymbol[]>;

test('a symbol is resolved by the plugin of the project that found it', async () => {
	const { uri } = await server.openUntitledDocument('plaintext', 'first\nsecond');
	const symbols = await getSymbols('second');
	expect(symbols.map(({ name, location }) => ({ name, location }))).toEqual(
		[1, 2].map(() => ({ name: 'second', location: { uri, range: rangeOfLine(1, 6) } })),
	);
	const resolved = await Promise.all(
		symbols.map(symbol => server.connection.sendRequest(WorkspaceSymbolResolveRequest.type, symbol)),
	);
	expect(resolved.map(({ containerName }) => containerName)).toEqual([
		'data of project 1, resolved by project 1',
		'data of project 2, resolved by project 2',
	]);
});

test('a file that several projects have gets one report', async () => {
	const { uri } = await server.openUntitledDocument('plaintext', 'first\nsecond');
	const { items } = await server.connection.sendRequest(WorkspaceDiagnosticRequest.type, { previousResultIds: [] });
	expect(items).toEqual([{
		kind: 'full',
		uri,
		version: null,
		items: [
			{ range: rangeOfLine(0, 5), message: 'first' },
			{ range: rangeOfLine(0, 5), message: 'first in project 1' },
			{ range: rangeOfLine(1, 6), message: 'second' },
			{ range: rangeOfLine(1, 6), message: 'second in project 1' },
			{ range: rangeOfLine(0, 5), message: 'first in project 2' },
			{ range: rangeOfLine(1, 6), message: 'second in project 2' },
		],
	}]);
});

test('a plugin that cannot answer because of an edit ends the request with that', async () => {
	await server.openUntitledDocument('plaintext', 'edited');
	await expect(getSymbols('edited')).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
	const [symbol] = await getSymbols('edit');
	await expect(server.connection.sendRequest(WorkspaceSymbolResolveRequest.type, symbol)).rejects
		.toMatchObject({ code: LSPErrorCodes.ContentModified });
});
