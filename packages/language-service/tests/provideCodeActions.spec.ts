import { type LanguagePlugin, SpanMapKind, type SpanMapSegment, type VirtualCode } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import { createLanguageService, type LanguageServicePlugin } from '../index';
import { createHost } from './host';

const features = (1 << 20) - 1;

function createLanguagePlugin(regions: [id: string, start: number, end: number][]): LanguagePlugin {
	return {
		createVirtualCode: (_fileName, text): VirtualCode => {
			return {
				id: 'root',
				languageId: 'test',
				text,
				mappings: [],
				embeddedCodes: regions.map(([id, start, end]) => {
					const mappings: SpanMapSegment[] = [{
						virtualStart: 0,
						virtualEnd: end - start,
						originalStart: start,
						originalEnd: end,
						kind: SpanMapKind.Verbatim,
						features,
					}];
					return { id, languageId: 'inner', text: text.slice(start, end), mappings };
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

		const host = createHost(languagePlugin);
		const service = createLanguageService(host, [servicePlugin], { workspaceFolders: [] });
		host.set(uri, text);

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

		const host = createHost(languagePlugin);
		const service = createLanguageService(host, [servicePlugin], { workspaceFolders: [] });
		host.set(uri, text);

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
		const host = createHost();
		const service = createLanguageService(
			host,
			[createServicePlugin(['1', '2']), createServicePlugin(['2', '3'])],
			{ workspaceFolders: [] },
		);
		host.set(uri, ' ');
		const actions = await service.getCodeActions(
			uri,
			{ start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
			{ diagnostics: [] },
		);
		expect(actions?.map(({ title }) => title)).toEqual(['1', '2', '3']);
	});
});
