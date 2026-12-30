import { encodeEmbeddedDocumentUri } from '@volar/language-service';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { URI } from 'vscode-uri';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';
import * as protocol from '../node';

// An editor sends an edit right behind a request, if the user goes on typing. It places the answer in the text of the request.
const text = 'first second\nthird first\nfourth fifth\n';
const position = { line: 0, character: 'first sec'.length };
const range = { start: position, end: { line: 0, character: 'first second'.length } };
const options = { tabSize: 2, insertSpaces: true };

/** Every request that is about places of a document, or that is answered with some. */
const requests: Record<string, (textDocument: { uri: string }) => [method: string, params: object]> = {
	'auto insertion': textDocument => [protocol.AutoInsertRequest.type.method, {
		textDocument,
		selection: position,
		change: { rangeOffset: position.character - 1, rangeLength: 0, text: '.' },
	}],
	'call hierarchy': textDocument => [protocol.CallHierarchyPrepareRequest.method, { textDocument, position }],
	'code actions': textDocument => [protocol.CodeActionRequest.method, {
		textDocument,
		range,
		context: { diagnostics: [] },
	}],
	'code lenses': textDocument => [protocol.CodeLensRequest.method, { textDocument }],
	'color presentations': textDocument => [protocol.ColorPresentationRequest.method, {
		textDocument,
		range,
		color: { red: 0, green: 0, blue: 0, alpha: 1 },
	}],
	colors: textDocument => [protocol.DocumentColorRequest.method, { textDocument }],
	completion: textDocument => [protocol.CompletionRequest.method, { textDocument, position }],
	declaration: textDocument => [protocol.DeclarationRequest.method, { textDocument, position }],
	definition: textDocument => [protocol.DefinitionRequest.method, { textDocument, position }],
	diagnostics: textDocument => [protocol.DocumentDiagnosticRequest.method, { textDocument }],
	drop: textDocument => [protocol.DocumentDropRequest.type.method, { textDocument, position, dataTransfer: [] }],
	'file references': textDocument => [protocol.FindFileReferenceRequest.type.method, { textDocument }],
	'folding ranges': textDocument => [protocol.FoldingRangeRequest.method, { textDocument }],
	formatting: textDocument => [protocol.DocumentFormattingRequest.method, { textDocument, options }],
	'formatting of a range': textDocument => [protocol.DocumentRangeFormattingRequest.method, {
		textDocument,
		range,
		options,
	}],
	'formatting on type': textDocument => [protocol.DocumentOnTypeFormattingRequest.method, {
		textDocument,
		position,
		ch: '.',
		options,
	}],
	highlights: textDocument => [protocol.DocumentHighlightRequest.method, { textDocument, position }],
	hover: textDocument => [protocol.HoverRequest.method, { textDocument, position }],
	implementation: textDocument => [protocol.ImplementationRequest.method, { textDocument, position }],
	'inlay hints': textDocument => [protocol.InlayHintRequest.method, { textDocument, range }],
	'inline values': textDocument => [protocol.InlineValueRequest.method, {
		textDocument,
		range,
		context: { frameId: 0, stoppedLocation: range },
	}],
	'linked editing': textDocument => [protocol.LinkedEditingRangeRequest.method, { textDocument, position }],
	links: textDocument => [protocol.DocumentLinkRequest.method, { textDocument }],
	moniker: textDocument => [protocol.MonikerRequest.method, { textDocument, position }],
	references: textDocument => [protocol.ReferencesRequest.method, {
		textDocument,
		position,
		context: { includeDeclaration: true },
	}],
	'rename edits': textDocument => [protocol.RenameRequest.method, { textDocument, position, newName: 'new' }],
	'rename range': textDocument => [protocol.PrepareRenameRequest.method, { textDocument, position }],
	'selection ranges': textDocument => [protocol.SelectionRangeRequest.method, { textDocument, positions: [position] }],
	'semantic tokens': textDocument => [protocol.SemanticTokensRequest.method, { textDocument }],
	'semantic tokens of a range': textDocument => [protocol.SemanticTokensRangeRequest.method, { textDocument, range }],
	'signature help': textDocument => [protocol.SignatureHelpRequest.method, { textDocument, position }],
	symbols: textDocument => [protocol.DocumentSymbolRequest.method, { textDocument }],
	'type definition': textDocument => [protocol.TypeDefinitionRequest.method, { textDocument, position }],
	'type hierarchy': textDocument => [protocol.TypeHierarchyPrepareRequest.method, { textDocument, position }],
};
const insert = (position: protocol.Position, newText: string) => ({
	range: { start: position, end: position },
	newText,
});
const edits = {
	'before the place': insert({ line: 0, character: 0 }, 'new\nwords '),
	'at the place': insert(position, 'x'),
	'behind the place': insert({ line: 0, character: text.indexOf('\n') }, ' sixth\nseventh'),
};
const replaceAll = (newText: string) => ({
	range: { start: { line: 0, character: 0 }, end: { line: 9, character: 0 } },
	newText,
});
let server: LanguageServerHandle;

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/wordServer.js'), __dirname);
	const link = { linkSupport: true };
	await server.initialize('file:///', {}, {
		textDocument: {
			completion: { completionItem: { insertReplaceSupport: true, snippetSupport: true } },
			declaration: link,
			definition: link,
			implementation: link,
			typeDefinition: link,
		},
	});
});

afterAll(async () => {
	await server.shutdown();
});

/** The answer without what is another number each time. */
async function ask(...request: ReturnType<typeof requests[string]>) {
	const answer = await server.connection.sendRequest(...request);
	return JSON.parse(JSON.stringify(
		answer,
		(key, value) => key === 'resultId' || key === 'version' ? undefined : value,
	));
}

// The words of the file are the words of the file itself in one language, and of code that is generated from it in the other.
describe.each(['plain', 'reversed'])('%s', languageId => {
	test.each(Object.keys(requests))('%s', async name => {
		const { uri } = await server.openUntitledDocument(languageId, text);
		const expected = await ask(...requests[name]({ uri }));
		expect(JSON.stringify(expected)).toMatch(/second|\d/);

		const answers: Record<string, unknown> = {};
		for (const [place, edit] of Object.entries(edits)) {
			await server.connection.sendNotification('test/waitForEdits', 1);
			const answer = ask(...requests[name]({ uri }));
			await server.updateTextDocument(uri, [edit]);
			answers[place] = await answer;
			await server.updateTextDocument(uri, [replaceAll(text)]);
		}
		expect(answers).toEqual({
			'before the place': expected,
			'at the place': expected,
			'behind the place': expected,
		});
		await server.closeTextDocument(uri);
	});

	test('requests for two earlier texts, and one for the last', async () => {
		const { uri } = await server.openUntitledDocument(languageId, 'one');
		const askAll = () =>
			Promise.all(['hover', 'completion', 'definition', 'diagnostics'].map(name => ask(...requests[name]({ uri }))));
		const texts = ['first second', 'new first second third', 'new\nfirst second third'];
		const expected = [];
		for (const text of texts) {
			await server.updateTextDocument(uri, [replaceAll(text)]);
			expected.push(await askAll());
		}
		await server.connection.sendNotification('test/waitForEdits', texts.length);
		const answers = [];
		for (const text of texts) {
			await server.updateTextDocument(uri, [replaceAll(text)]);
			answers.push(askAll());
		}
		expect(await Promise.all(answers)).toEqual(expected);
		expect(await askAll()).toEqual(expected[2]);
		await server.closeTextDocument(uri);
	});
});

test('a request about the generated code', async () => {
	const { uri } = await server.openUntitledDocument('reversed', text);
	const generatedUri = encodeEmbeddedDocumentUri(URI.parse(uri), 'reversed').toString();
	const expected = await ask(...requests.hover({ uri: generatedUri }));
	expect(expected).toMatchObject({ contents: { value: 'fifth' } });
	await server.connection.sendNotification('test/waitForEdits', 1);
	const answer = ask(...requests.hover({ uri: generatedUri }));
	await server.updateTextDocument(uri, [replaceAll(text + 'sixth')]);
	expect(await answer).toEqual(expected);
});

test('the requests that a client sends together after an edit share what is generated', async () => {
	const { uri } = await server.openUntitledDocument('reversed', text);
	const names = [
		'inlay hints',
		'semantic tokens',
		'links',
		'folding ranges',
		'code lenses',
		'diagnostics',
		'completion',
	];
	const askAll = () => Promise.all(names.map(name => ask(...requests[name]({ uri }))));
	await server.updateTextDocument(uri, [edits['before the place']]);
	const count = await server.connection.sendRequest<number>('test/countGenerated');
	await server.connection.sendNotification('test/waitForEdits', 1);
	const answers = askAll();
	await server.updateTextDocument(uri, [edits['behind the place']]);
	await answers;
	expect(await server.connection.sendRequest('test/countGenerated')).toBe(count + 1);
	await askAll();
	expect(await server.connection.sendRequest('test/countGenerated')).toBe(count + 2);
});

test('nothing is generated for a request that is cancelled before the edit', async () => {
	const { uri } = await server.openUntitledDocument('reversed', text);
	await server.connection.sendNotification('test/waitForEdits', 1);
	const cancellation = new protocol.CancellationTokenSource();
	const answer = server.connection.sendRequest(...requests.hover({ uri }), cancellation.token);
	// a round trip, so that the server is waiting for the language service
	const count = await server.connection.sendRequest('test/countGenerated');
	cancellation.cancel();
	await server.updateTextDocument(uri, [edits['behind the place']]);
	expect(await answer).toBeNull();
	expect(await server.connection.sendRequest('test/countGenerated')).toBe(count);
});
