import { setFlagsFromString } from 'v8';
import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'vm';
import {
	type CodeMapping,
	createScriptReader,
	getMapper,
	getMappers,
	getMappings,
	type IScriptSnapshot,
	type LanguagePlugin,
	type ScriptInput,
	type VirtualCode,
} from '../index';

function createSnapshot(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

const textOf = (snapshot: IScriptSnapshot) => snapshot.getText(0, snapshot.getLength());

// A host that keeps the files itself, and gets the version of a script that it has.
function createHost(plugin: LanguagePlugin) {
	const files = new Map<string, ScriptInput<string>>();
	const get = createScriptReader([plugin], id => files.get(id), fileName => fileName, new Map());
	return {
		get,
		set(id: string, snapshot: IScriptSnapshot, languageId?: string) {
			this.edit(id, snapshot, languageId);
			return get(id);
		},
		edit(id: string, snapshot: IScriptSnapshot, languageId?: string) {
			files.set(id, { id, fileName: id, snapshot, languageId });
		},
		delete(id: string) {
			files.delete(id);
			return get(id);
		},
	};
}

// Records what each call of `createVirtualCode` is given, and what it returns.
function setup(getAssociatedIds: (id: string) => string[] = () => []) {
	const calls: { text: string; old: VirtualCode | undefined; root: VirtualCode }[] = [];
	const plugin: LanguagePlugin = {
		languages: { a: [''], b: [] },
		createVirtualCode(id, languageId, snapshot, ctx, old) {
			getAssociatedIds(id).forEach(ctx.getAssociatedScript);
			const root: VirtualCode = Object.freeze({ id: 'root', languageId, text: textOf(snapshot), mappings: [] });
			calls.push({ text: root.text, old, root });
			return root;
		},
	};
	const createProject = () => createHost(plugin);
	return { calls, createProject, host: createProject() };
}

describe('createScriptReader', () => {
	it('gives the code of a script to the call that generates its next version', () => {
		const { calls, host } = setup();
		host.set('a', createSnapshot('1'));
		host.set('b', createSnapshot('other'));
		host.set('a', createSnapshot('2'));
		const { root } = host.set('a', createSnapshot('3'))!.generated!;

		expect(calls.map(({ text, old }) => [text, old?.text])).toEqual([
			['1', undefined],
			['other', undefined],
			['2', '1'],
			['3', '2'],
		]);
		expect(root).toBe(calls[3].root);
		expect(calls[3].old).toBe(calls[2].root);
	});

	it('gives no old code for a script that got another language or was deleted', () => {
		const { calls, host } = setup();
		host.set('a', createSnapshot('1'));
		host.set('a', createSnapshot('2'), 'b');
		host.delete('a');
		host.set('a', createSnapshot('3'), 'b');

		expect(calls.map(({ old }) => old)).toEqual([undefined, undefined, undefined]);
	});

	it('gives the code of a script to the call that generates it again for an associated script', () => {
		const { calls, host } = setup(id => id === 'a' ? ['b'] : []);
		host.set('b', createSnapshot('1'));
		host.set('a', createSnapshot('text'));
		host.set('b', createSnapshot('2'));
		host.get('a');

		expect(calls.map(({ text, old }) => [text, old?.text])).toEqual([
			['1', undefined],
			['text', undefined],
			['2', '1'],
			['text', 'text'],
		]);
	});

	it('keeps the last code of a script only', async () => {
		setFlagsFromString('--expose-gc');
		const { calls, host } = setup();
		// `snapshot1` stays in use, as in the versions that TypeScript keeps of an open file
		const snapshot1 = createSnapshot('1');
		host.set('a', snapshot1);
		host.set('a', createSnapshot('2'));
		const roots = calls.splice(0).map(({ root }) => new WeakRef(root));
		// A `WeakRef` keeps its target until the job that made or read it is over.
		await new Promise(resolve => setTimeout(resolve));
		runInNewContext('gc')();

		expect(roots.map(root => !!root.deref())).toEqual([false, true]);
		expect(host.set('a', snapshot1)!.generated!.root.text).toBe('1');
	});

	it('generates an earlier version from the last one, and the next version from that', () => {
		const { calls, host } = setup();
		host.set('a', createSnapshot('1'));
		const snapshot = createSnapshot('2');
		host.edit('a', createSnapshot('3'));
		const script = host.get('a', { snapshot })!;
		expect(textOf(script.snapshot)).toBe('2');
		expect(host.get('a', { snapshot })).toBe(script);
		expect(textOf(host.get('a')!.snapshot)).toBe('3');
		expect(calls.map(({ text, old }) => [text, old?.text])).toEqual([['1', undefined], ['2', '1'], ['3', '2']]);
	});

	it('generates an earlier version once, without what it has of a later one', () => {
		const { calls, host } = setup();
		const snapshot = createSnapshot('1');
		const current = host.set('a', createSnapshot('2'));
		const script = host.get('a', { snapshot })!;
		expect(textOf(script.snapshot)).toBe('1');
		expect(host.get('a')).toBe(current);
		expect(host.get('a', { snapshot })).toBe(script);
		expect(calls.map(({ text, old }) => [text, old?.text])).toEqual([['2', undefined], ['1', undefined]]);
		expect(host.get('a', { snapshot: createSnapshot('0'), languageId: 'b' })!.languageId).toBe('b');
		host.delete('a');
		expect(host.get('a', { snapshot })).toBeUndefined();
	});

	it('returns another script for each version, and leaves the ones it returned before as they are', () => {
		const { host } = setup(id => id === 'a' ? ['b'] : []);
		const scriptB = host.set('b', createSnapshot('1'))!;
		const script = host.set('a', createSnapshot('text'))!;
		const { generated } = script;
		expect(host.get('a')).toBe(script);

		// a change of the associated script, then of the script itself
		host.set('b', createSnapshot('2'));
		const script2 = host.get('a')!;
		const script3 = host.set('a', createSnapshot('text 2'))!;

		expect(new Set([script, script2, script3]).size).toBe(3);
		expect(script.generated).toBe(generated);
		expect([...script.associatedScripts].map(([name, script]) => [name, script!.snapshot])).toEqual([[
			'b',
			scriptB.snapshot,
		]]);
		for (const { associatedScripts } of [script2, script3]) {
			expect([...associatedScripts].map(([name, script]) => [name, script!.snapshot])).toEqual([[
				'b',
				host.get('b')!.snapshot,
			]]);
		}
	});

	it('generates the code again when a file that the plugin asked for appears, also if it took nothing without it', () => {
		const plugin: LanguagePlugin = {
			languages: { a: ['a'], b: ['b'] },
			createVirtualCode(fileName, languageId, snapshot, { getAssociatedScript }) {
				const template = getAssociatedScript('template');
				if (template || fileName === 'a') {
					return { id: template ? 'with' : 'without', languageId, text: textOf(snapshot), mappings: [] };
				}
			},
		};
		const host = createHost(plugin);
		host.set('a', createSnapshot(''));
		host.set('b', createSnapshot(''));
		const getIds = () => ['a', 'b'].map(id => host.get(id)!.generated?.root.id);
		expect(getIds()).toEqual(['without', undefined]);

		host.set('template', createSnapshot(''));
		expect(getIds()).toEqual(['with', 'with']);

		host.delete('template');
		expect(getIds()).toEqual(['without', undefined]);
	});

	it('does not keep the earlier versions of scripts that are associated with each other', async () => {
		setFlagsFromString('--expose-gc');
		const { calls, host } = setup(id => id === 'a' ? ['b'] : ['a']);
		for (let i = 0; i < 5; i++) {
			host.set('a', createSnapshot(`a${i}`));
			host.set('b', createSnapshot(`b${i}`));
			host.get('a');
		}
		const roots = calls.splice(0).map(({ root }) => new WeakRef(root));
		// A `WeakRef` keeps its target until the job that made or read it is over.
		await new Promise(resolve => setTimeout(resolve));
		runInNewContext('gc')();

		expect(roots.map(root => root.deref()).filter(root => root).map(root => root!.text).sort()).toEqual([
			'a4',
			'b4',
		]);
	});
});

describe('getMapper', () => {
	const snapshot = createSnapshot('text');
	const createMappings = (generatedOffset: number): CodeMapping[] => [
		{ sourceOffsets: [0], generatedOffsets: [generatedOffset], lengths: [4], data: {} },
	];
	const createCode = (generatedOffset: number): VirtualCode => ({
		id: 'root',
		languageId: 'a',
		text: 'text',
		mappings: createMappings(generatedOffset),
	});

	it('maps through the mappings of the code it is given', () => {
		const script = setup().host.set('a', snapshot)!;
		const codes = [createCode(0), createCode(2)];

		expect(codes.map(code => [...getMapper(script, code).toGeneratedLocation(0)][0][0])).toEqual([0, 2]);
		expect(getMapper(script, codes[0])).toBe(getMapper(script, codes[0]));
	});

	it('maps each source of a code through the mappings for it, and another script through none', () => {
		const script = setup().host.set('a', snapshot)!;
		const code = { ...createCode(0), associatedScriptMappings: new Map([['b', createMappings(3)]]) };

		expect([...getMappers(script, code)].map(([id, map]) => [id, [...map.toGeneratedLocation(0)][0][0]])).toEqual([
			['a', 0],
			['b', 3],
		]);
		expect([...getMapper(script, code, 'c').toGeneratedLocation(0)]).toEqual([]);
	});

	it('maps each position to the same one, for every feature, if the plugin left out the mappings', () => {
		const createPlugin = (text: string, mappings?: CodeMapping[]): LanguagePlugin => ({
			languages: { a: [''], b: [] },
			createVirtualCode: () => ({
				id: 'root',
				languageId: 'a',
				text: 'other',
				mappings: [],
				embeddedCodes: [{ id: 'copy', languageId: 'a', text, mappings }],
			}),
		});
		const script = createHost(createPlugin('text')).set('a', snapshot)!;
		const copy = script.generated!.embeddedCodes.get('copy')!;
		const [[offset, mapping], ...rest] = getMapper(script, copy).toSourceLocation(4);

		expect([offset, rest]).toEqual([4, []]);
		expect(mapping.data).toEqual({
			verification: true,
			completion: true,
			semantic: true,
			navigation: true,
			structure: true,
			format: true,
		});
		expect(getMappings(copy)).toBe(getMappings(copy));
		expect(getMappings(script.generated!.root)).toEqual([]);

		expect(() => createHost(createPlugin('texts')).set('a', snapshot)).toThrow(
			'The code "copy" of a has no "mappings", and its text is not that of the file.',
		);
		expect(createHost(createPlugin('texts', [])).set('a', snapshot)!.generated).toBeDefined();
	});

	it('tells a plugin that returns the snapshot of Volar 2.4', () => {
		const plugin = {
			languages: { a: [''] },
			createVirtualCode: () => ({ id: 'root', languageId: 'a', snapshot, mappings: [] }),
		} as unknown as LanguagePlugin;
		expect(() => createHost(plugin).set('a', snapshot)).toThrow(/"root" of a has no "text".*MIGRATION\.md/);
	});

	it('uses the mapper of the plugin that generated the code', () => {
		const createPlugin = (offset: number): LanguagePlugin => ({
			languages: { a: [''], b: [] },
			createVirtualCode: () => createCode(0),
			createMapper: mappings => ({
				...getMapper(setup().host.set('a', snapshot)!, { ...createCode(0), mappings: [...mappings] }),
				*toGeneratedLocation() {
					yield [offset, mappings[0]];
				},
			}),
		});
		const offsets = [1, 2].map(offset => {
			const script = createHost(createPlugin(offset)).set('a', snapshot)!;
			return [...getMapper(script, script.generated!.root).toGeneratedLocation(0)][0][0];
		});

		expect(offsets).toEqual([1, 2]);
	});
});
