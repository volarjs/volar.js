import type * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { ClientCapabilities } from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import {
	createLanguageService,
	createSourceScript,
	type LanguageServiceContext,
	type LanguageServicePlugin,
} from '../index';

const uri = URI.parse('file:///a.test');
const position = { line: 0, character: 0 };
const range = { start: position, end: position };
const snapshot: ts.IScriptSnapshot = {
	getText: (start, end) => ' '.slice(start, end),
	getLength: () => 1,
	getChangeRange: () => undefined,
};

function createService(clientCapabilities?: ClientCapabilities) {
	let context!: LanguageServiceContext;
	const servicePlugin: LanguageServicePlugin = {
		capabilities: { codeLensProvider: { resolveProvider: true }, referencesProvider: true },
		create(_context) {
			context = _context;
			return {
				provideReferencesCodeLensRanges: () => [range],
				provideReferences: document => [{ uri: document.uri, range }],
			};
		},
	};
	const service = createLanguageService(
		uri => createSourceScript([], { id: uri, fileName: uri.path, snapshot }),
		[servicePlugin],
		{ workspaceFolders: [], clientCapabilities },
		{},
	);
	return { service, context };
}

const withCommands = (...commands: string[]): ClientCapabilities => ({ experimental: { commands: { commands } } });

describe(`Commands of the editor`, () => {
	it(`sends the rename command to an editor that has it`, () => {
		const { context } = createService(withCommands('editor.action.rename'));
		expect(context.commands.rename.create(uri.toString(), position)).toEqual({
			title: '',
			command: 'editor.action.rename',
			arguments: [uri.toString(), position],
		});
	});

	it(`sends no rename command to an editor that does not say that it has it`, () => {
		for (
			const capabilities of [undefined, {}, { experimental: {} }, withCommands('editor.action.showReferences')]
		) {
			const { context } = createService(capabilities);
			expect(context.commands.rename.create(uri.toString(), position)).toBeUndefined();
		}
	});

	it(`shows the number of references in every editor, and opens them where the editor can`, async () => {
		for (
			const [capabilities, command] of [
				[undefined, { title: '1 reference', command: '' }],
				[withCommands('editor.action.showReferences'), {
					title: '1 reference',
					command: 'editor.action.showReferences',
					arguments: [uri.toString(), position, [{ uri: uri.toString(), range }]],
				}],
			] as const
		) {
			const { service } = createService(capabilities);
			const [codeLens] = await service.getCodeLenses(uri);
			expect((await service.resolveCodeLens(codeLens)).command).toEqual(command);
		}
	});
});
