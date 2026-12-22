import type { IScriptSnapshot } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { register } from '../lib/features/provideCompletionItems';
import type { LanguageServiceContext, LanguageServicePlugin, LanguageServicePluginInstance } from '../lib/types';

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

// The smallest context the completion feature needs: one plain source
// document with no embedded codes, and whatever plugins the test passes in.
function createContext(plugins: LanguageServicePluginInstance[]): LanguageServiceContext {
	const snapshot = snapshotOf('const a = 1;');
	const plugin: LanguageServicePlugin = { capabilities: { completionProvider: {} }, create: () => ({}) };
	return {
		language: {
			scripts: {
				get: () => ({ id: URI.parse('file:///a.ts'), languageId: 'typescript', snapshot, generated: undefined }),
			},
		},
		documents: {
			get: (uri: URI, languageId: string, snap: IScriptSnapshot) =>
				TextDocument.create(uri.toString(), languageId, 1, snap.getText(0, snap.getLength())),
		},
		plugins: plugins.map(instance => [plugin, instance] as [LanguageServicePlugin, LanguageServicePluginInstance]),
		disabledServicePlugins: new WeakSet(),
		getEmbeddedDocument: () => undefined,
		decodeEmbeddedDocumentUri: () => undefined,
		encodeEmbeddedDocumentUri: (uri: URI) => uri,
	} as unknown as LanguageServiceContext;
}

function listOf(...labels: string[]): vscode.CompletionList {
	return { isIncomplete: false, items: labels.map(label => ({ label })) };
}

describe(`provideCompletionItems`, () => {
	const uri = URI.parse('file:///a.ts');
	const position = { line: 0, character: 5 };

	it(`keeps the results of overlapping requests apart`, async () => {
		let call = 0;
		let releaseFirst!: () => void;
		const firstDone = new Promise<void>(resolve => {
			releaseFirst = resolve;
		});
		const getCompletionItems = register(createContext([{
			async provideCompletionItems() {
				call++;
				if (call === 1) {
					// The first request is still waiting on its plugin when the
					// second request starts and finishes.
					await firstDone;
					return listOf('first');
				}
				return listOf('second');
			},
		}]));

		const first = getCompletionItems(uri, position);
		const second = await getCompletionItems(uri, position);
		releaseFirst();
		const firstList = await first;

		expect(second.items.map(item => item.label)).toEqual(['second']);
		expect(firstList.items.map(item => item.label)).toEqual(['first']);
	});

	it(`still reuses the previous result for incomplete completions`, async () => {
		const calls: number[] = [];
		const getCompletionItems = register(createContext([{
			async provideCompletionItems(_document, _position, context) {
				calls.push(context.triggerKind);
				return { isIncomplete: true, items: [{ label: `kind-${context.triggerKind}` }] };
			},
		}]));

		const invoked = await getCompletionItems(uri, position, { triggerKind: 1 });
		const retriggered = await getCompletionItems(uri, position, { triggerKind: 3 });

		expect(invoked.items.map(item => item.label)).toEqual(['kind-1']);
		expect(retriggered.items.map(item => item.label)).toEqual(['kind-3']);
		expect(calls).toEqual([1, 3]);
	});

	it(`keeps overlapping incomplete refreshes apart`, async () => {
		// A main plugin and an additional plugin, both with incomplete lists, so
		// each refresh asks both again: first the main one, then the additional one.
		const gates = new Map<string, Promise<void>>();
		const releases = new Map<string, () => void>();
		for (const key of ['main:first', 'additional:second']) {
			gates.set(key, new Promise(resolve => releases.set(key, resolve)));
		}
		let refresh = 0;
		const refreshOf = new WeakMap<object, number>();
		const plugin = (name: string): LanguageServicePluginInstance => ({
			isAdditionalCompletion: name === 'additional',
			async provideCompletionItems(_document, _position, context) {
				if (context.triggerKind !== 3) {
					return { isIncomplete: true, items: [{ label: `${name}:invoked` }] };
				}
				const which = refreshOf.get(context) === 1 ? 'first' : 'second';
				await gates.get(`${name}:${which}`);
				return { isIncomplete: true, items: [{ label: `${name}:${which}` }] };
			},
		});
		const getCompletionItems = register(createContext([plugin('main'), plugin('additional')]));
		const refreshContext = () => {
			const context = { triggerKind: 3 as const };
			refreshOf.set(context, ++refresh);
			return context;
		};

		await getCompletionItems(uri, position);
		// The first refresh waits on the main plugin; the second gets the main
		// list at once and then waits on the additional plugin.
		const first = getCompletionItems(uri, position, refreshContext());
		const second = getCompletionItems(uri, position, refreshContext());
		await new Promise(resolve => setTimeout(resolve));
		releases.get('main:first')!();
		const firstList = await first;
		releases.get('additional:second')!();
		const secondList = await second;

		expect(firstList.items.map(item => item.label)).toEqual(['main:first', 'additional:first']);
		expect(secondList.items.map(item => item.label)).toEqual(['main:second', 'additional:second']);
	});

	it(`does not cache the result of a cancelled request`, async () => {
		// The main plugin runs first and gives a complete list; the additional
		// plugin gives an incomplete one.
		let invoked = 0;
		let releaseCancelled!: () => void;
		const cancelledGate = new Promise<void>(resolve => {
			releaseCancelled = resolve;
		});
		const getCompletionItems = register(createContext([
			{
				async provideCompletionItems(_document, _position, context) {
					if (context.triggerKind === 1 && ++invoked === 2) {
						await cancelledGate;
						return listOf('main:cancelled');
					}
					return listOf('main:done');
				},
			},
			{
				isAdditionalCompletion: true,
				async provideCompletionItems(_document, _position, context) {
					return { isIncomplete: true, items: [{ label: `additional:kind-${context.triggerKind}` }] };
				},
			},
		]));
		const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };

		await getCompletionItems(uri, position);
		// The second request is cancelled while the main plugin runs, so it never
		// asks the additional plugin; its partial list must not become the cache.
		const cancelled = getCompletionItems(uri, position, { triggerKind: 1 }, token);
		token.isCancellationRequested = true;
		releaseCancelled();
		await cancelled;
		const refreshed = await getCompletionItems(uri, position, { triggerKind: 3 });

		expect(refreshed.items.map(item => item.label)).toEqual(['main:done', 'additional:kind-3']);
	});

	it(`caches the most recently started request whatever order requests finish in`, async () => {
		let invoked = 0;
		let releaseOlder!: () => void;
		const olderGate = new Promise<void>(resolve => {
			releaseOlder = resolve;
		});
		const getCompletionItems = register(createContext([{
			async provideCompletionItems(_document, _position, context) {
				if (context.triggerKind === 3) {
					return { isIncomplete: true, items: [{ label: 'refreshed' }] };
				}
				if (++invoked === 1) {
					await olderGate;
					return listOf('older');
				}
				return listOf('newer');
			},
		}]));

		const older = getCompletionItems(uri, position);
		await getCompletionItems(uri, position);
		releaseOlder();
		await older;
		const refreshed = await getCompletionItems(uri, position, { triggerKind: 3 });

		// The newer list is complete, so a refresh reuses it as it is.
		expect(refreshed.items.map(item => item.label)).toEqual(['newer']);
	});
});
