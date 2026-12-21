import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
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

	it('returns another script for each version, and leaves the ones it returned before as they are', () => {
		const { language } = setup(id => id === 'a' ? ['b'] : []);
		const scriptB = language.scripts.set('b', createSnapshot('1'))!;
		const script = language.scripts.set('a', createSnapshot('text'))!;
		const { generated } = script;
		expect(language.scripts.get('a')).toBe(script);

		// a change of the associated script, then of the script itself
		language.scripts.set('b', createSnapshot('2'));
		const script2 = language.scripts.get('a')!;
		const script3 = language.scripts.set('a', createSnapshot('text 2'))!;

		expect(new Set([script, script2, script3]).size).toBe(3);
		expect(script.generated).toBe(generated);
		expect(script.associatedScripts.get('b')!.snapshot).toBe(scriptB.snapshot);
		for (const { associatedScripts } of [script2, script3]) {
			expect(associatedScripts.get('b')!.snapshot).toBe(language.scripts.get('b')!.snapshot);
		}
	});

	it('knows the scripts that are generated from an associated script', () => {
		let associatedIds = ['b'];
		const { language } = setup(id => id === 'a' ? associatedIds : []);
		language.scripts.set('b', createSnapshot('1'));
		language.scripts.set('c', createSnapshot('1'));
		language.scripts.set('a', createSnapshot('1'));
		expect([...language.scripts.getTargetIds('b')]).toEqual(['a']);
		expect([...language.scripts.getTargetIds('c')]).toEqual([]);

		associatedIds = ['c'];
		language.scripts.set('a', createSnapshot('2'));
		expect([...language.scripts.getTargetIds('b')]).toEqual([]);
		expect([...language.scripts.getTargetIds('c')]).toEqual(['a']);

		language.scripts.delete('a');
		expect([...language.scripts.getTargetIds('c')]).toEqual([]);
	});

	it('does not keep the earlier versions of scripts that are associated with each other', async () => {
		setFlagsFromString('--expose-gc');
		const { calls, language } = setup(id => id === 'a' ? ['b'] : ['a']);
		for (let i = 0; i < 5; i++) {
			language.scripts.set('a', createSnapshot(`a${i}`));
			language.scripts.set('b', createSnapshot(`b${i}`));
			language.scripts.get('a');
		}
		const roots = calls.splice(0).map(({ root }) => new WeakRef(root));
		// A `WeakRef` keeps its target until the job that made or read it is over.
		await new Promise(resolve => setTimeout(resolve));
		runInNewContext('gc')();

		expect(roots.map(root => root.deref()).filter(root => root).map(root => getText(root!)).sort()).toEqual([
			'a4',
			'b4',
		]);
	});

	it('maps through the mappings of the code it is given', () => {
		const { language } = setup();
		const snapshot = createSnapshot('text');
		const script = language.scripts.set('a', snapshot)!;
		const createCode = (generatedOffset: number): VirtualCode => ({
			id: 'root',
			languageId: 'a',
			snapshot,
			mappings: [{ sourceOffsets: [0], generatedOffsets: [generatedOffset], lengths: [4], data: {} }],
		});
		const codes = [createCode(0), createCode(2)];

		expect(codes.map(code => [...language.maps.get(code, script).toGeneratedLocation(0)][0][0])).toEqual([0, 2]);
		expect(language.maps.get(codes[0], script)).toBe(language.maps.get(codes[0], script));
	});
});
