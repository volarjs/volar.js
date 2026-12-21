import { describe, expect, it } from 'vitest';
import { createLanguage, type IScriptSnapshot, type LanguagePlugin, type VirtualCode } from '../index';

function createSnapshot(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

const getText = ({ snapshot }: VirtualCode) => snapshot.getText(0, snapshot.getLength());

// Records what each call of `createVirtualCode` is given, and what it returns.
function setup(getAssociatedIds: (id: string) => string[] = () => []) {
	const calls: { text: string; old: VirtualCode | undefined; root: VirtualCode }[] = [];
	const plugin: LanguagePlugin<string> = {
		getLanguageId: () => 'a',
		createVirtualCode(id, languageId, snapshot, ctx, old) {
			getAssociatedIds(id).forEach(ctx.getAssociatedScript);
			const root: VirtualCode = Object.freeze({ id: 'root', languageId, snapshot, mappings: [] });
			calls.push({ text: getText(root), old, root });
			return root;
		},
	};
	return { calls, plugin, language: createLanguage([plugin], new Map(), () => {}) };
}

describe('createLanguage', () => {
	it('gives the code of a script to the call that generates its next version', () => {
		const { calls, language } = setup();
		language.scripts.set('a', createSnapshot('1'));
		language.scripts.set('b', createSnapshot('other'));
		language.scripts.set('a', createSnapshot('2'));
		const { root } = language.scripts.set('a', createSnapshot('3'))!.generated!;

		expect(calls.map(({ text, old }) => [text, old && getText(old)])).toEqual([
			['1', undefined],
			['other', undefined],
			['2', '1'],
			['3', '2'],
		]);
		expect(root).toBe(calls[3].root);
		expect(calls[3].old).toBe(calls[2].root);
	});

	it('gives no old code for a script that got another language or was deleted', () => {
		const { calls, language } = setup();
		language.scripts.set('a', createSnapshot('1'));
		language.scripts.set('a', createSnapshot('2'), 'b');
		language.scripts.delete('a');
		language.scripts.set('a', createSnapshot('3'), 'b');

		expect(calls.map(({ old }) => old)).toEqual([undefined, undefined, undefined]);
	});

	it('gives the code of a script to the call that generates it again for an associated script', () => {
		const { calls, language } = setup(id => id === 'a' ? ['b'] : []);
		language.scripts.set('b', createSnapshot('1'));
		language.scripts.set('a', createSnapshot('text'));
		language.scripts.set('b', createSnapshot('2'));
		language.scripts.get('a');

		expect(calls.map(({ text, old }) => [text, old && getText(old)])).toEqual([
			['1', undefined],
			['text', undefined],
			['2', '1'],
			['text', 'text'],
		]);
	});
});
