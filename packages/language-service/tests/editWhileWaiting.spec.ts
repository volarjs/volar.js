import {
	type IScriptSnapshot,
	type LanguagePlugin,
	SpanMapFeature,
	SpanMapKind,
	type SpanMapSegment,
	type VirtualCode,
} from '@volar/language-core';
import { expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import { createLanguage, createLanguageService, createUriMap, type LanguageServicePluginInstance } from '../index';

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

/** Two virtual codes with the text of the source, so that one is still to be asked while the other is waited for. */
function generate(snapshot: IScriptSnapshot): VirtualCode {
	const mapping: SpanMapSegment = {
		originalStart: 0,
		originalEnd: snapshot.getLength(),
		virtualStart: 0,
		virtualEnd: snapshot.getLength(),
		kind: SpanMapKind.Verbatim,
		features: SpanMapFeature.All,
	};
	return {
		id: 'root',
		languageId: 'root',
		snapshot,
		mappings: [mapping],
		embeddedCodes: [{ id: 'inner', languageId: 'inner', snapshot, mappings: [mapping] }],
	};
}

const languagePlugin: LanguagePlugin<URI> = {
	getLanguageId: () => 'test',
	createVirtualCode: (_id, _languageId, snapshot) => generate(snapshot),
};
const uri = URI.parse('file:///a.test');

/** A service whose plugin sees the source change to `b` while it answers for the inner code of `aa`. */
function createEditedService(instance: (edit: () => Promise<void>) => LanguageServicePluginInstance) {
	const language = createLanguage<URI>([languagePlugin], createUriMap(), () => {});
	language.scripts.set(uri, snapshotOf('aa'), 'test');
	return createLanguageService(
		language,
		[{
			capabilities: { completionProvider: {}, foldingRangeProvider: true },
			create: () =>
				instance(async () => {
					await Promise.resolve();
					language.scripts.set(uri, snapshotOf('b'), 'test');
				}),
		}],
		{ workspaceFolders: [] },
	);
}

it('answers a completion from the text it was asked for when an edit comes while it waits', async () => {
	const asked: string[] = [];
	const service = createEditedService(edit => ({
		async provideCompletionItems(document) {
			asked.push(`${document.languageId}: ${document.getText()}`);
			await edit();
			return document.languageId === 'root' ? { isIncomplete: false, items: [{ label: 'found' }] } : undefined;
		},
	}));
	const list = await service.getCompletionItems(uri, { line: 0, character: 1 });
	expect(list.items.map(item => item.label)).toEqual(['found']);
	expect(asked).toEqual(['inner: aa', 'root: aa']);
});

it('answers the other requests from the text they were asked for when an edit comes while they wait', async () => {
	const asked: string[] = [];
	const service = createEditedService(edit => ({
		async provideFoldingRanges(document) {
			asked.push(`${document.languageId}: ${document.getText()}`);
			await edit();
			return [];
		},
	}));
	await service.getFoldingRanges(uri);
	expect(asked).toEqual(['inner: aa', 'root: aa']);
});
