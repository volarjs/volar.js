import { describe, expect, it } from 'vitest';
import type { ClientCapabilities } from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { createLanguageService, type LanguageServicePlugin } from '../index';
import { createHost } from './host';

const uri = URI.parse('file:///a.test');
const position = { line: 0, character: 0 };
const range = { start: position, end: position };
const servicePlugin: LanguageServicePlugin = {
	capabilities: { codeLensProvider: { resolveProvider: true }, referencesProvider: true },
	create: () => ({
		provideReferencesCodeLensRanges: () => [range],
		provideReferences: document => [{ uri: document.uri, range }],
	}),
};

async function getReferencesCommand(clientCapabilities?: ClientCapabilities) {
	const host = createHost();
	host.set(uri, ' ');
	const service = createLanguageService(host, [servicePlugin], { workspaceFolders: [], clientCapabilities });
	const [codeLens] = await service.getCodeLenses(uri);
	return (await service.resolveCodeLens(codeLens)).command;
}

describe(`Test resolveCodeLens()`, () => {
	it(`opens the references in an editor that has the command`, async () => {
		expect(
			await getReferencesCommand({ experimental: { commands: { commands: ['editor.action.showReferences'] } } }),
		).toEqual({
			title: '1 reference',
			command: 'editor.action.showReferences',
			arguments: [uri.toString(), position, [{ uri: uri.toString(), range }]],
		});
	});

	it(`only shows their number in any other editor`, async () => {
		for (const capabilities of [undefined, {}, { experimental: { commands: { commands: ['other'] } } }]) {
			expect(await getReferencesCommand(capabilities)).toEqual({ title: '1 reference', command: '' });
		}
	});
});
