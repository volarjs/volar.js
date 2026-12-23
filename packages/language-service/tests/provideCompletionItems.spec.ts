import { SpanMapKind, type SpanMapSegment } from '@volar/language-core';
import { describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { createLanguageService, type LanguageServicePluginInstance } from '../index';
import { createHost } from './host';

const uri = URI.parse('file:///a.ts');

/** A service for one plain document. */
function createService(instances: LanguageServicePluginInstance[]) {
	const host = createHost();
	host.set(uri, 'const a = 1;');
	return createLanguageService(
		host,
		instances.map(instance => ({
			capabilities: { completionProvider: { resolveProvider: !!instance.resolveCompletionItem } },
			create: () => instance,
		})),
		{ workspaceFolders: [] },
	);
}

/** The completion requests of a service for one plain document. */
function register(instances: LanguageServicePluginInstance[]) {
	return createService(instances).getCompletionItems;
}

function segment(virtualStart: number, originalStart: number, length: number): SpanMapSegment {
	return {
		virtualStart,
		virtualEnd: virtualStart + length,
		originalStart,
		originalEnd: originalStart + length,
		kind: SpanMapKind.Verbatim,
	};
}

function listOf(...labels: string[]): vscode.CompletionList {
	return { isIncomplete: false, items: labels.map(label => ({ label })) };
}

describe(`provideCompletionItems`, () => {
	const position = { line: 0, character: 5 };

	it(`keeps the results of overlapping requests apart`, async () => {
		let call = 0;
		let releaseFirst!: () => void;
		const firstDone = new Promise<void>(resolve => {
			releaseFirst = resolve;
		});
		const getCompletionItems = register([{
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
		}]);

		const first = getCompletionItems(uri, position);
		const second = await getCompletionItems(uri, position);
		releaseFirst();
		const firstList = await first;

		expect(second.items.map(item => item.label)).toEqual(['second']);
		expect(firstList.items.map(item => item.label)).toEqual(['first']);
	});

	it(`still reuses the previous result for incomplete completions`, async () => {
		const calls: number[] = [];
		const getCompletionItems = register([{
			async provideCompletionItems(_document, _position, context) {
				calls.push(context.triggerKind);
				return { isIncomplete: true, items: [{ label: `kind-${context.triggerKind}` }] };
			},
		}]);

		const invoked = await getCompletionItems(uri, position, { triggerKind: 1 });
		const retriggered = await getCompletionItems(uri, position, { triggerKind: 3 });

		expect(invoked.items.map(item => item.label)).toEqual(['kind-1']);
		expect(retriggered.items.map(item => item.label)).toEqual(['kind-3']);
		expect(calls).toEqual([1, 3]);
	});

	it(`keeps overlapping incomplete refreshes apart`, async () => {
		// Two plugins with incomplete lists, so each refresh asks both again.
		const gates = new Map<string, Promise<void>>();
		const releases = new Map<string, () => void>();
		for (const key of ['first:first', 'second:second']) {
			gates.set(key, new Promise(resolve => releases.set(key, resolve)));
		}
		let refresh = 0;
		const refreshOf = new WeakMap<object, number>();
		const plugin = (name: string): LanguageServicePluginInstance => ({
			async provideCompletionItems(_document, _position, context) {
				if (context.triggerKind !== 3) {
					return { isIncomplete: true, items: [{ label: `${name}:invoked` }] };
				}
				const which = refreshOf.get(context) === 1 ? 'first' : 'second';
				await gates.get(`${name}:${which}`);
				return { isIncomplete: true, items: [{ label: `${name}:${which}` }] };
			},
		});
		const getCompletionItems = register([plugin('first'), plugin('second')]);
		const refreshContext = () => {
			const context = { triggerKind: 3 as const };
			refreshOf.set(context, ++refresh);
			return context;
		};

		await getCompletionItems(uri, position);
		// The first refresh waits on the first plugin; the second gets the first
		// list at once and then waits on the second plugin.
		const first = getCompletionItems(uri, position, refreshContext());
		const second = getCompletionItems(uri, position, refreshContext());
		await new Promise(resolve => setTimeout(resolve));
		releases.get('first:first')!();
		const firstList = await first;
		releases.get('second:second')!();
		const secondList = await second;

		expect(firstList.items.map(item => item.label)).toEqual(['first:first', 'second:first']);
		expect(secondList.items.map(item => item.label)).toEqual(['first:second', 'second:second']);
	});

	it(`does not cache the result of a cancelled request`, async () => {
		// The first plugin runs first and gives a complete list; the second
		// plugin gives an incomplete one.
		let invoked = 0;
		let releaseCancelled!: () => void;
		const cancelledGate = new Promise<void>(resolve => {
			releaseCancelled = resolve;
		});
		const getCompletionItems = register([
			{
				async provideCompletionItems(_document, _position, context) {
					if (context.triggerKind === 1 && ++invoked === 2) {
						await cancelledGate;
						return listOf('first:cancelled');
					}
					return listOf('first:done');
				},
			},
			{
				async provideCompletionItems(_document, _position, context) {
					return { isIncomplete: true, items: [{ label: `second:kind-${context.triggerKind}` }] };
				},
			},
		]);
		const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };

		await getCompletionItems(uri, position);
		// The second request is cancelled while the first plugin runs, so it never
		// asks the second plugin; its partial list must not become the cache.
		const cancelled = getCompletionItems(uri, position, { triggerKind: 1 }, token);
		token.isCancellationRequested = true;
		releaseCancelled();
		await cancelled;
		const refreshed = await getCompletionItems(uri, position, { triggerKind: 3 });

		expect(refreshed.items.map(item => item.label)).toEqual(['first:done', 'second:kind-3']);
	});

	it(`caches the most recently started request whatever order requests finish in`, async () => {
		let invoked = 0;
		let releaseOlder!: () => void;
		const olderGate = new Promise<void>(resolve => {
			releaseOlder = resolve;
		});
		const getCompletionItems = register([{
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
		}]);

		const older = getCompletionItems(uri, position);
		await getCompletionItems(uri, position);
		releaseOlder();
		await older;
		const refreshed = await getCompletionItems(uri, position, { triggerKind: 3 });

		// The newer list is complete, so a refresh reuses it as it is.
		expect(refreshed.items.map(item => item.label)).toEqual(['newer']);
	});
});

describe(`the plugins of an embedded document and of the file around it`, () => {
	/** The labels at a place in `<a b>`, where TypeScript has `typescript` and the file has `div` and `app-badge`. */
	async function complete(typescript: string[]) {
		const pluginOf = (languageId: string, labels: string[]) => ({
			capabilities: { completionProvider: {} },
			create: (): LanguageServicePluginInstance => ({
				provideCompletionItems: document => document.languageId === languageId ? listOf(...labels) : undefined,
			}),
		});
		const host = createHost({
			createVirtualCode: (_fileName, text) => ({
				embeddedCodes: [{ id: 'typescript', languageId: 'typescript', text, mappings: [segment(0, 0, text.length)] }],
			}),
		});
		host.set(uri, '<a b>');
		const { items } = await createLanguageService(
			host,
			[pluginOf('test', ['div']), pluginOf('typescript', typescript), pluginOf('test', ['app-badge'])],
			{ workspaceFolders: [] },
		).getCompletionItems(uri, { line: 0, character: 4 });
		return items.map(item => item.label);
	}

	it(`have the items of the file if the embedded document has none`, async () => {
		expect(await complete([])).toEqual(['div', 'app-badge']);
	});

	it(`have the items of the embedded document only if it has some`, async () => {
		expect(await complete(['b'])).toEqual(['b']);
	});
});

describe(`the lists of several plugins for one document`, () => {
	const position = { line: 0, character: 5 };

	it(`are one, whatever the order of the plugins`, async () => {
		const getCompletionItems = register(
			['a', 'b', 'c'].map(label => ({ provideCompletionItems: () => listOf(label) })),
		);
		const { items } = await getCompletionItems(uri, position);
		expect(items.map(item => item.label)).toEqual(['a', 'b', 'c']);
	});

	it(`are kept if another plugin fails`, async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const getCompletionItems = register([
			{ provideCompletionItems: () => listOf('a') },
			{
				provideCompletionItems() {
					throw new Error('no completion');
				},
			},
		]);
		const { items } = await getCompletionItems(uri, position);
		expect(items.map(item => item.label)).toEqual(['a']);
		expect(warn).toHaveBeenCalledOnce();
		warn.mockRestore();
	});

	it(`keep their defaults for their own items`, async () => {
		const rangeOf = (start: number) => ({ start: { line: 0, character: start }, end: position });
		const resolved: unknown[] = [];
		const service = createService([
			{
				provideCompletionItems: () => ({
					isIncomplete: false,
					itemDefaults: { editRange: rangeOf(2), commitCharacters: ['.'], insertTextFormat: 2, data: 'first' },
					items: [{ label: 'a' }, { label: 'b', textEditText: 'b()', commitCharacters: [], data: 'own' }],
				}),
				resolveCompletionItem(item) {
					resolved.push([item.label, item.data, item.textEdit]);
					return item;
				},
			},
			{
				provideCompletionItems: () => ({
					isIncomplete: false,
					itemDefaults: { editRange: { insert: rangeOf(3), replace: rangeOf(1) } },
					items: [{ label: 'c' }, { label: 'd', textEdit: { range: rangeOf(4), newText: 'd' } }],
				}),
			},
			{ provideCompletionItems: () => listOf('e') },
		]);
		const list = await service.getCompletionItems(uri, position);
		expect(list.itemDefaults).toBeUndefined();
		expect(
			list.items.map(({ label, commitCharacters, insertTextFormat, textEdit }) => [
				label,
				commitCharacters,
				insertTextFormat,
				textEdit,
			]),
		).toEqual([
			['a', ['.'], 2, { range: rangeOf(2), newText: 'a' }],
			['b', [], 2, { range: rangeOf(2), newText: 'b()' }],
			['c', undefined, undefined, { insert: rangeOf(3), replace: rangeOf(1), newText: 'c' }],
			['d', undefined, undefined, { range: rangeOf(4), newText: 'd' }],
			['e', undefined, undefined, undefined],
		]);
		await service.resolveCompletionItem(list.items[0]);
		await service.resolveCompletionItem(list.items[1]);
		expect(resolved).toEqual([
			['a', 'first', { range: rangeOf(2), newText: 'a' }],
			['b', 'own', { range: rangeOf(2), newText: 'b()' }],
		]);
	});

	it(`have an item without its edit where the default range has no place in the source`, async () => {
		const host = createHost({
			createVirtualCode: (_fileName, text) => ({
				embeddedCodes: [{
					id: 'code',
					languageId: 'generated',
					text: `(${text})`,
					mappings: [segment(1, 0, text.length)],
				}],
			}),
		});
		host.set(uri, 'text');
		const service = createLanguageService(host, [{
			capabilities: { completionProvider: {} },
			create: () => ({
				provideCompletionItems: (_document, position) => ({
					isIncomplete: false,
					itemDefaults: { editRange: { start: { line: 0, character: 0 }, end: position } },
					items: [{ label: 'a' }],
				}),
			}),
		}], { workspaceFolders: [] });
		const { items } = await service.getCompletionItems(uri, { line: 0, character: 2 });
		expect(items).toEqual([{ label: 'a' }]);
	});
});
