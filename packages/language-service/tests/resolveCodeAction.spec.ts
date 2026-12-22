import type { CodeMapping, LanguagePlugin, SourceScript, VirtualCode } from '@volar/language-core';
import type * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import { createLanguageService, createSourceScript, type LanguageServicePlugin } from '../index';

const features = {
	verification: true,
	completion: true,
	semantic: true,
	navigation: true,
	structure: true,
	format: true,
};

function snapshotOf(text: string): ts.IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

function createVirtualCode(text: string): VirtualCode {
	const snapshot = snapshotOf(text);
	const mappings: CodeMapping[] = [{
		sourceOffsets: [0],
		generatedOffsets: [0],
		lengths: [text.length],
		data: features,
	}];
	return {
		id: 'root',
		languageId: 'test',
		snapshot,
		mappings,
		embeddedCodes: [{
			id: 'inner',
			languageId: 'inner',
			snapshot,
			mappings,
		}],
	};
}

describe(`Test resolveCodeAction()`, () => {
	it(`does not report Volar's internal document counter as the edit's document version`, async () => {
		const uri = URI.parse('file:///a.test');

		const languagePlugin: LanguagePlugin = {
			languages: { test: ['.test'] },
			createVirtualCode: (_id, _languageId, snapshot) => createVirtualCode(snapshot.getText(0, snapshot.getLength())),
		};
		const servicePlugin: LanguageServicePlugin = {
			capabilities: { codeActionProvider: { resolveProvider: true } },
			create(context) {
				return {
					provideCodeActions(document) {
						return [{ title: 'Add import', kind: 'quickfix', data: { uri: document.uri } }];
					},
					resolveCodeAction(codeAction) {
						return {
							...codeAction,
							edit: {
								documentChanges: [{
									textDocument: {
										uri: context.encodeEmbeddedDocumentUri(uri, 'inner').toString(),
										version: null,
									},
									edits: [{
										range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
										newText: 'import x;\n',
									}],
								}],
							},
						};
					},
				};
			},
		};

		let script: SourceScript<URI> | undefined;
		const service = createLanguageService(() => script, [servicePlugin], { workspaceFolders: [] }, {});

		// Every edit to the file makes Volar hand out a fresh internal document, whose
		// version counts up from 0 and has nothing to do with the version the client
		// sent in didOpen/didChange.
		let text = 'a';
		for (let i = 0; i < 3; i++) {
			text += 'a';
			script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
			await service.getCodeActions(uri, {
				start: { line: 0, character: 0 },
				end: { line: 0, character: 1 },
			}, { diagnostics: [] });
		}

		const actions = await service.getCodeActions(uri, {
			start: { line: 0, character: 0 },
			end: { line: 0, character: 1 },
		}, { diagnostics: [] });
		// One unresolved action from each embedded document (`root` and `inner`).
		expect(actions).toHaveLength(2);

		for (const action of actions!) {
			const resolved = await service.resolveCodeAction(action);
			const change = resolved.edit!.documentChanges![0] as { textDocument: { uri: string; version: number | null } };

			expect(change.textDocument.uri).toBe(uri.toString());
			// LSP allows a null version when the server does not know the client's. A
			// number here is compared against the client's own counter, and a client that
			// checks it (Neovim does) rejects the edit as stale.
			expect(change.textDocument.version).toBeNull();
		}
	});
});
