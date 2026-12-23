import { type LanguagePlugin, SpanMapFeature, SpanMapKind, type SpanMapSegment } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { createLanguageService, type LanguageServicePlugin, type LanguageServicePluginInstance } from '../index';
import { NoneCancellationToken } from '../lib/utils/cancellation';
import { createHost } from './host';

// `first` and `second` are the text of the source, and take part in the requests that a test makes and in no other
// feature. `third` is written in another way, as a name in another case is.
const source = 'first second third';
const generated = '/**/ first + second + Third';

const uri = URI.parse('file:///a.test');

function rangeOf(text: string, from: string, to = from): vscode.Range {
	return {
		start: { line: 0, character: text.indexOf(from) },
		end: { line: 0, character: text.indexOf(to) + to.length },
	};
}

function edit(from: string, to = from): vscode.TextEdit {
	return { range: rangeOf(generated, from, to), newText: 'new' };
}

function sourceEdit(name: string): vscode.TextEdit {
	return { range: rangeOf(source, name), newText: 'new' };
}

const exact = edit('first');
const generatedText = edit('/**/');
const severalSegments = edit('first', 'second');
const atom = edit('Third');

function createService(
	features: SpanMapFeature,
	capabilities: LanguageServicePlugin['capabilities'],
	create: (generatedUri: string) => LanguageServicePluginInstance,
) {
	const segment = (virtual: string, original: string, kind: SpanMapKind, features: SpanMapFeature): SpanMapSegment => ({
		virtualStart: generated.indexOf(virtual),
		virtualEnd: generated.indexOf(virtual) + virtual.length,
		originalStart: source.indexOf(original),
		originalEnd: source.indexOf(original) + original.length,
		kind,
		features,
	});
	const languagePlugin: LanguagePlugin = {
		createVirtualCode: () => ({
			embeddedCodes: [{
				id: 'code',
				languageId: 'generated',
				text: generated,
				mappings: [
					segment('first', 'first', SpanMapKind.Verbatim, features),
					segment('second', 'second', SpanMapKind.Verbatim, features & SpanMapFeature.LinkedEditing),
					segment('Third', 'third', SpanMapKind.Atom, SpanMapFeature.All),
				],
			}],
		}),
	};
	const host = createHost(languagePlugin);
	host.set(uri, source);
	const service = createLanguageService(host, [{
		capabilities,
		create: context => create(context.encodeEmbeddedDocumentUri(uri, 'code').toString()),
	}], { workspaceFolders: [] });
	// the plugin is about the generated code only
	service.context.disabledEmbeddedDocumentUris.add(uri.toString());
	return service;
}

describe('an edit goes to the source through a segment with the same text, whatever its features are', () => {
	it('of a code action, which is left out if an edit of it does not', async () => {
		const service = createService(SpanMapFeature.CodeActions, { codeActionProvider: {} }, uri => ({
			provideCodeActions: () =>
				Object.entries({ exact, generatedText, severalSegments, atom }).map(([title, edit]) => ({
					title,
					edit: { changes: { [uri]: [exact, edit] } },
				})),
		}));
		const actions = await service.getCodeActions(uri, rangeOf(source, 'first'), { diagnostics: [] });
		expect(actions).toEqual([{
			title: 'exact',
			edit: { changes: { [uri.toString()]: [sourceEdit('first'), sourceEdit('first')] } },
		}]);
	});

	it('of a rename, without the places that do not', async () => {
		const service = createService(SpanMapFeature.Rename, { renameProvider: { prepareProvider: true } }, uri => ({
			provideRenameEdits: () => ({ changes: { [uri]: [exact, edit('second'), generatedText, severalSegments, atom] } }),
			provideRenameRange: (_document, position) =>
				rangeOf(generated, position.character < generated.indexOf('Third') ? 'first' : 'Third'),
		}));
		const edits = await service.getRenameEdits(uri, rangeOf(source, 'first').start, 'new');
		expect(edits).toEqual({ changes: { [uri.toString()]: [sourceEdit('first'), sourceEdit('second')] } });
		// a rename that could not write its own place does not start there
		expect(await service.getRenameRange(uri, rangeOf(source, 'first').start)).toEqual(rangeOf(source, 'first'));
		expect(await service.getRenameRange(uri, rangeOf(source, 'third').start)).toBeUndefined();
	});

	it('of a completion item, which is left out if an edit of it does not', async () => {
		const service = createService(SpanMapFeature.Completion, { completionProvider: {} }, () => ({
			provideCompletionItems: () => ({
				isIncomplete: false,
				items: [
					{ label: 'no edit' },
					{ label: 'exact', textEdit: exact, additionalTextEdits: [edit('second')] },
					...Object.entries({ generatedText, severalSegments, atom }).flatMap(([label, edit]) => [
						{ label, textEdit: edit },
						{ label, textEdit: exact, additionalTextEdits: [exact, edit] },
					]),
				],
			}),
		}));
		const { items } = await service.getCompletionItems(uri, rangeOf(source, 'first').end);
		expect(items).toEqual([
			{ label: 'no edit' },
			{ label: 'exact', textEdit: sourceEdit('first'), additionalTextEdits: [sourceEdit('second')] },
		]);
	});

	it('of a completion item that is resolved, which adds nothing if an edit does not', async () => {
		for (const [other, additionalTextEdits] of [[edit('second'), [sourceEdit('second')]], [atom, undefined]] as const) {
			const service = createService(
				SpanMapFeature.Completion,
				{ completionProvider: { resolveProvider: true } },
				() => ({
					provideCompletionItems: () => ({ isIncomplete: false, items: [{ label: 'item', textEdit: exact }] }),
					resolveCompletionItem: item => ({ ...item, additionalTextEdits: [other] }),
				}),
			);
			const { items } = await service.getCompletionItems(uri, rangeOf(source, 'first').end);
			expect(await service.resolveCompletionItem(items[0])).toEqual({
				label: 'item',
				textEdit: sourceEdit('first'),
				additionalTextEdits,
			});
		}
	});

	it('of an inlay hint, which inserts nothing if an edit does not', async () => {
		for (
			const [other, textEdits] of [[edit('second'), [sourceEdit('first'), sourceEdit('second')]], [atom, undefined]]
		) {
			const service = createService(SpanMapFeature.InlayHints, { inlayHintProvider: {} }, () => ({
				provideInlayHints: () => [{
					label: 'hint',
					position: rangeOf(generated, 'first').end,
					textEdits: [exact, other as vscode.TextEdit],
				}],
			}));
			expect(await service.getInlayHints(uri, rangeOf(source, source), NoneCancellationToken)).toEqual([
				{ label: 'hint', position: rangeOf(source, 'first').end, textEdits },
			]);
		}
	});

	it('of a color, which is not offered in a form whose edit does not', async () => {
		const service = createService(SpanMapFeature.DocumentSymbols, { colorProvider: true }, () => ({
			provideColorPresentations: () =>
				Object.entries({ exact, generatedText, severalSegments, atom })
					.map(([label, textEdit]) => ({ label, textEdit: structuredClone(textEdit) })),
		}));
		const color = { red: 0, green: 0, blue: 0, alpha: 1 };
		const presentations = await service.getColorPresentations(uri, color, rangeOf(source, 'first'));
		expect(presentations).toEqual([{ label: 'exact', textEdit: sourceEdit('first') }]);
	});

	it('of what is dropped, which is left out if an edit of it does not', async () => {
		for (const other of [exact, atom]) {
			const service = createService(SpanMapFeature.Hover, { documentDropEditsProvider: true }, uri => ({
				provideDocumentDropEdits: () => ({
					insertText: 'new',
					insertTextFormat: 1,
					additionalEdit: { changes: { [uri]: [exact, other] } },
				}),
			}));
			const edit = await service.getDocumentDropEdits(uri, rangeOf(source, 'first').start, new Map());
			expect(edit?.additionalEdit).toEqual(
				other === exact ? { changes: { [uri.toString()]: [sourceEdit('first'), sourceEdit('first')] } } : undefined,
			);
			expect(!!edit).toBe(other === exact);
		}
	});

	it('of names that are edited together, without one that is written in another way', async () => {
		const service = createService(SpanMapFeature.LinkedEditing, { linkedEditingRangeProvider: true }, () => ({
			provideLinkedEditingRanges: () => ({
				ranges: ['first', 'second', 'Third'].map(name => rangeOf(generated, name)),
			}),
		}));
		const linked = await service.getLinkedEditingRanges(uri, rangeOf(source, 'first').start);
		expect(linked?.ranges).toEqual([rangeOf(source, 'first'), rangeOf(source, 'second')]);
	});
});
