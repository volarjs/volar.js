import type { IScriptSnapshot, LanguagePlugin, ScriptInput, VirtualCode } from '@volar/language-core';
import * as ts from 'typescript';
import { queryObjects } from 'v8';
import { beforeEach, describe, expect, it } from 'vitest';
import { decorateLanguageServiceHost } from '../lib/node/decorateLanguageServiceHost';
import { createServiceScripts } from '../lib/node/serviceScripts';

const getText = ({ snapshot }: { snapshot: IScriptSnapshot }) => snapshot.getText(0, snapshot.getLength());

// What a plugin generated. It refers to what it was generated from.
class Root implements VirtualCode {
	id = 'root';
	languageId = 'typescript';
	mappings: VirtualCode['mappings'] = [];
	embeddedCodes: VirtualCode[];

	constructor(public snapshot: IScriptSnapshot, public text: string, associatedIds: string[]) {
		this.embeddedCodes = [{
			id: 'script',
			languageId: 'typescript',
			mappings: [],
			associatedScriptMappings: new Map(associatedIds.map(id => [id, []])),
			text,
		}];
	}
}

// The code of `x.ts` is generated from the files that its text names too, as `// b c`.
function createPlugin() {
	const calls: { text: string; old: string | undefined }[] = [];
	const plugin: LanguagePlugin = {
		languages: { typescript: ['.ts'], template: [''] },
		isAssociatedFileOnly: (_id, languageId) => languageId === 'template',
		createVirtualCode(_id, _languageId, snapshot, { getAssociatedScript }, old) {
			let text = getText({ snapshot });
			const associatedIds: string[] = [];
			for (const name of text.match(/^\/\/ (.*)/)?.[1].split(' ') ?? []) {
				const associated = getAssociatedScript(name);
				text += `;${associated && getText(associated)}`;
				if (associated) {
					associatedIds.push(associated.fileName);
				}
			}
			calls.push({ text, old: (old as Root | undefined)?.text });
			return new Root(snapshot, text, associatedIds);
		},
		typescript: {
			extraFileExtensions: [],
			getServiceScript: root => ({
				code: root.embeddedCodes![0],
				extension: '.ts',
				scriptKind: ts.ScriptKind.TS,
			}),
		},
	};
	return { calls, plugin };
}

function setup({ calls, plugin } = createPlugin()) {
	const files = new Map<string, ScriptInput['snapshot']>();
	const open = new Set<string>();
	const scripts = createServiceScripts([plugin], id => files.get(id), false, id => open.has(id));
	return {
		...scripts,
		calls,
		files,
		open,
		write(id: string, text: string) {
			files.set(id, ts.ScriptSnapshot.fromString(text));
		},
	};
}

// A `WeakRef` keeps its target until the job that made or read it is over.
const nextJob = () => new Promise(resolve => setTimeout(resolve));

function countRoots() {
	return queryObjects(Root, { format: 'count' });
}

describe('createServiceScripts', () => {
	beforeEach(nextJob);

	it('gives the script that is generated from an associated script, as long as it is', () => {
		const { getScript, getServiceScript, files, write } = setup();
		const getIds = (fileName: string) =>
			getServiceScript(fileName).map(script => script && 'id' in script && script.id);
		write('b', '');
		write('c', '');
		write('a.ts', '// b');
		getScript('a.ts');
		expect(getIds('B')).toEqual([false, 'a.ts', 'b']);
		expect(getIds('c')).toEqual([undefined, 'c', 'c']);

		// a version of `a.ts` that nobody has read yet
		write('a.ts', '// c');
		expect(getIds('b')).toEqual([undefined, 'b', 'b']);
		expect(getIds('c')).toEqual([false, 'a.ts', 'c']);

		write('c', 'changed');
		expect(getServiceScript('c')[2]!.snapshot).toBe(files.get('c'));

		files.delete('a.ts');
		expect(getIds('c')).toEqual([undefined, 'c', 'c']);
	});

	it('generates the code of a file that is not open again only when it is read', () => {
		const { getScript, getServiceScript, calls, write } = setup();
		write('a.ts', '1');
		const script = getScript('a.ts')!;
		expect(getServiceScript('a.ts')[0]!.code.text).toBe('1');
		expect(getScript('a.ts')).toBe(script);
		expect(calls.length).toBe(1);

		const { root, embeddedCodes } = script.generated!;
		expect(root).toBeInstanceOf(Root);
		expect([...embeddedCodes.keys()]).toEqual(['root', 'script']);
		// in one request, once
		expect(getScript('a.ts')!.generated!.root).toBe(root);
		expect(calls).toEqual([{ text: '1', old: undefined }, { text: '1', old: undefined }]);
	});

	it('generates the code of a file again from the versions that its script is made from', () => {
		const { getScript, write } = setup();
		write('b', '1');
		write('a.ts', '// b c');
		const script = getScript('a.ts')!;
		write('b', '2');
		write('c', '2');
		write('a.ts', '// b');

		expect((script.generated!.root as Root).text).toBe('// b c;1;undefined');
		expect((getScript('a.ts')!.generated!.root as Root).text).toBe('// b;2');
	});

	it('generates the versions of an open file from each other, the first once', () => {
		const { getScript, getServiceScript, calls, open, write } = setup();
		write('a.ts', '1');
		getServiceScript('a.ts');
		calls.length = 0;

		open.add('a.ts');
		getServiceScript('a.ts');
		const { root } = getScript('a.ts')!.generated!;
		expect(getScript('a.ts')!.generated!.root).toBe(root);
		write('a.ts', '2');
		getServiceScript('a.ts');
		write('a.ts', '3');
		expect((getScript('a.ts')!.generated!.root as Root).text).toBe('3');
		expect(calls).toEqual([
			{ text: '1', old: undefined },
			{ text: '2', old: '1' },
			{ text: '3', old: '2' },
		]);
	});

	it('keeps the code of open files only', async () => {
		const { getScript, getServiceScript, releaseClosedFiles, open, write } = setup();
		const names = Array.from({ length: 10 }, (_, i) => `${i}.ts`);
		names.forEach(name => write(name, name));
		names.forEach(getServiceScript);
		open.add('0.ts').add('1.ts');
		names.forEach(getServiceScript);
		expect(countRoots()).toBe(2);

		names.forEach(name => getScript(name)!.generated!.root);
		await nextJob();
		expect(countRoots()).toBe(2);

		open.delete('1.ts');
		releaseClosedFiles();
		await nextJob();
		expect(countRoots()).toBe(1);

		// a file that is open in no project keeps nothing
		open.clear();
		releaseClosedFiles();
		await nextJob();
		expect(countRoots()).toBe(0);
		expect(getServiceScript('1.ts')[0]!.code.text).toBe('1.ts');
	});

	it('does not pile up the code of the files that are loaded in one job', () => {
		const { getServiceScript, write } = setup();
		for (let i = 0; i < 10; i++) {
			write(`${i}.ts`, 'text');
			getServiceScript(`${i}.ts`);
		}
		expect(countRoots()).toBe(0);
	});

	it('generates a file once for the projects with the same plugins', () => {
		const plugin = createPlugin();
		const [a, b] = [setup(plugin), setup(plugin)];
		for (const text of ['1', '2']) {
			a.write('a.ts', text);
			b.files.set('a.ts', a.files.get('a.ts')!);
			expect(b.getTargetScript('a.ts')).toBe(a.getTargetScript('a.ts'));
		}
		a.open.add('a.ts');
		b.open.add('a.ts');
		expect(b.getScript('a.ts')!.generated!.root).toBe(a.getScript('a.ts')!.generated!.root);
		expect(plugin.calls.length).toBe(3);
	});

	it('does not share a script that asked for a file which is not there, and generates it again when it is', () => {
		const plugin = createPlugin();
		const [a, b] = [setup(plugin), setup(plugin)];
		const snapshot = ts.ScriptSnapshot.fromString('// b');
		a.files.set('a.ts', snapshot);
		b.files.set('a.ts', snapshot);
		b.write('b', 'text');
		const getCodes = () => [a, b].map(({ getServiceScript }) => getServiceScript('a.ts')[0]!.code.text);
		expect(getCodes()).toEqual(['// b;undefined', '// b;text']);

		a.write('b', 'new');
		expect(getCodes()).toEqual(['// b;new', '// b;text']);
	});

	it('does not share a script between files, other plugins, or if it asked for an associated one', () => {
		const plugin = createPlugin();
		const projects = [setup(plugin), setup(plugin), setup(), setup(plugin)];
		const snapshot = ts.ScriptSnapshot.fromString('// b');
		projects.forEach((project, i) => {
			project.write('b', String(i));
			const id = i === 3 ? 'other.ts' : 'a.ts';
			project.files.set(id, snapshot);
			project.files.set('plain.ts', ts.ScriptSnapshot.fromString(''));
		});
		expect(projects.map(({ getServiceScript }, i) => getServiceScript(i === 3 ? 'other.ts' : 'a.ts')[0]!.code.text))
			.toEqual(['// b;0', '// b;1', '// b;2', '// b;3']);

		const plain = ts.ScriptSnapshot.fromString('');
		const targets = projects.map(({ files, getTargetScript }, i) => {
			const id = i === 3 ? 'other.ts' : 'a.ts';
			files.set(id, plain);
			return getTargetScript(id);
		});
		expect(targets[1]).toBe(targets[0]);
		expect(new Set(targets).size).toBe(3);
	});

	it('gives TypeScript the change between two versions of a service script', () => {
		const plugin = createPlugin();
		const { getServiceScript } = plugin.plugin.typescript!;
		plugin.plugin.typescript!.getServiceScript = root => ({ ...getServiceScript(root)!, preventLeadingOffset: true });
		const { getTargetScript, write } = setup(plugin);
		let version = 0;
		const host = {
			getScriptVersion: () => String(version),
			getScriptSnapshot: () => undefined,
			getCompilationSettings: () => ({}),
		} as unknown as ts.LanguageServiceHost;
		decorateLanguageServiceHost(ts, [plugin.plugin], getTargetScript, host);
		const read = (text: string) => {
			write('a.ts', text);
			version++;
			return host.getScriptSnapshot('a.ts')!;
		};
		const change = (a: string, b: string) => read(b).getChangeRange(read(a));
		expect(change('const a = 1;', 'const abc = 1;')).toEqual({ span: { start: 7, length: 0 }, newLength: 2 });
		expect(change('aaaa', 'aa')).toEqual({ span: { start: 2, length: 2 }, newLength: 0 });
		expect(change('same', 'same')).toEqual({ span: { start: 4, length: 0 }, newLength: 0 });
	});

	// TypeScript logs what a plugin throws while it is created, and goes on without the plugin.
	it('fails at once for a plugin that is written for Volar 2.4', () => {
		const oldPlugin = { getLanguageId: () => 'vfile', createVirtualCode: () => {} } as unknown as LanguagePlugin;
		expect(() => createServiceScripts([oldPlugin], () => undefined, true)).toThrow('has no "languages"');
	});
});
