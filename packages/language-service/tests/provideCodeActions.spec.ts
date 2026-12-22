import type { CodeMapping, LanguagePlugin, VirtualCode } from '@volar/language-core';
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

function createLanguagePlugin(regions: [id: string, start: number, end: number][]): LanguagePlugin {
	return {
		languages: { test: ['.test'] },
		createVirtualCode: (_id, _languageId, snapshot): VirtualCode => {
			const text = snapshot.getText(0, snapshot.getLength());
			return {
				id: 'root',
				languageId: 'test',
				snapshot,
				mappings: [],
				embeddedCodes: regions.map(([id, start, end]) => {
					const mappings: CodeMapping[] = [{
						sourceOffsets: [start],
						generatedOffsets: [0],
						lengths: [end - start],
						data: features,
					}];
					return { id, languageId: 'inner', snapshot: snapshotOf(text.slice(start, end)), mappings };
				}),
			};
		},
	};
}

describe(`Test provideCodeActions()`, () => {
	it(`keeps same-titled actions that apply to different embedded documents`, async () => {
		const uri = URI.parse('file:///a.test');
		const text = 'b;a;|d;c;';
		// Two embedded documents covering two different regions of one file, like the
		// frontmatter and a script of an Astro file.
		const languagePlugin = createLanguagePlugin([['front', 0, 4], ['script', 5, 9]]);
		const servicePlugin: LanguageServicePlugin = {
			capabilities: { codeActionProvider: { resolveProvider: true } },
			create() {
				return {
					provideCodeActions(document) {
						if (document.languageId !== 'inner') {
							return;
						}
						return [{
							title: 'Organize Imports',
							kind: 'source.organizeImports',
							data: { uri: document.uri, text: document.getText() },
						}];
					},
					resolveCodeAction(codeAction) {
						const { uri, text } = codeAction.data as { uri: string; text: string };
						const sorted = text.split(';').filter(Boolean).sort().map(s => s + ';').join('');
						return {
							...codeAction,
							edit: {
								changes: {
									[uri]: [{
										range: { start: { line: 0, character: 0 }, end: { line: 0, character: text.length } },
										newText: sorted,
									}],
								},
							},
						};
					},
				};
			},
		};

		const script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
		const service = createLanguageService(() => script, [servicePlugin], { workspaceFolders: [] }, {});

		const actions = await service.getCodeActions(uri, {
			start: { line: 0, character: 0 },
			end: { line: 0, character: text.length },
		}, { diagnostics: [], only: ['source.organizeImports'] });

		const edits = [];
		for (const action of actions ?? []) {
			const resolved = await service.resolveCodeAction(action);
			edits.push(...resolved.edit!.changes![uri.toString()]);
		}
		expect(edits.map(edit => [edit.range.start.character, edit.range.end.character, edit.newText]).sort()).toEqual([
			[0, 4, 'a;b;'],
			[5, 9, 'c;d;'],
		]);
	});

	it(`merges actions that make the same edit to the source file`, async () => {
		const uri = URI.parse('file:///a.test');
		const text = 'foo';
		// Two embedded documents generated from the same source text: each offers the same fix,
		// and its edit maps to the same place in the source file.
		const languagePlugin = createLanguagePlugin([['first', 0, 3], ['second', 0, 3]]);
		const servicePlugin: LanguageServicePlugin = {
			capabilities: { codeActionProvider: { resolveProvider: true } },
			create() {
				return {
					provideCodeActions(document) {
						if (document.languageId !== 'inner') {
							return;
						}
						return [{
							title: 'Add import',
							kind: 'quickfix',
							data: { uri: document.uri },
							edit: {
								changes: {
									[document.uri]: [{
										range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
										newText: 'import foo;',
									}],
								},
							},
						}];
					},
					resolveCodeAction(codeAction) {
						return codeAction;
					},
				};
			},
		};

		const script = createSourceScript([languagePlugin], { id: uri, fileName: uri.path, snapshot: snapshotOf(text) });
		const service = createLanguageService(() => script, [servicePlugin], { workspaceFolders: [] }, {});

		const actions = await service.getCodeActions(uri, {
			start: { line: 0, character: 0 },
			end: { line: 0, character: 3 },
		}, { diagnostics: [] });

		expect(actions).toHaveLength(1);
		expect(actions![0].edit).toEqual({
			changes: {
				[uri.toString()]: [{
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
					newText: 'import foo;',
				}],
			},
		});
	});

	it(`keeps the order in which the plugins gave the actions`, async () => {
		const uri = URI.parse('file:///a.test');
		const createServicePlugin = (titles: string[]): LanguageServicePlugin => ({
			capabilities: { codeActionProvider: {} },
			create: () => ({
				provideCodeActions: document =>
					titles.map(title => ({ title, edit: { changes: { [document.uri]: [] } }, kind: 'quickfix' })),
			}),
		});
		const languageService = createLanguageService(
			uri => createSourceScript([], { id: uri, fileName: uri.path, snapshot: snapshotOf(' ') }),
			[createServicePlugin(['1', '2']), createServicePlugin(['2', '3'])],
			{ workspaceFolders: [] },
			{},
		);
		const actions = await languageService.getCodeActions(
			uri,
			{ start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
			{ diagnostics: [] },
		);
		expect(actions?.map(({ title }) => title)).toEqual(['1', '2', '3']);
	});
});
