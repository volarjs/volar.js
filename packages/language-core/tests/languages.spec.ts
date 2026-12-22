import { describe, expect, it } from 'vitest';
import { createSourceScript, type IScriptSnapshot, type LanguagePlugin, type ScriptInput } from '../index';

function createSnapshot(text = ''): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

/** Its code names the plugin and the ID it was given. */
function createPlugin(name: string, languages: LanguagePlugin<any>['languages'], takes = true): LanguagePlugin<any> {
	return {
		languages,
		createVirtualCode: (_id, languageId, snapshot) =>
			takes ? { id: `${name} ${languageId}`, languageId, snapshot, mappings: [] } : undefined,
	};
}

/** What the plugins make of a file, and the language it has. */
function take(plugins: LanguagePlugin<any>[], id: unknown, languageId?: string) {
	const script = createSourceScript(plugins, { id, snapshot: createSnapshot(), languageId });
	return [script.languageId, script.generated?.root.id];
}

const vue = createPlugin('vue', { vue: ['.vue'], markdown: ['.md'], html: [] });

describe('LanguagePlugin.languages', () => {
	it('finds the language of a file by its extension, if the host does not know it', () => {
		expect(take([vue], '/a.vue')).toEqual(['vue', 'vue vue']);
		expect(take([vue], '/a.md')).toEqual(['markdown', 'vue markdown']);
		expect(take([vue], '/a.VUE')).toEqual(['plaintext', undefined]);
		expect(take([vue], '/avue')).toEqual(['plaintext', undefined]);
	});

	it('takes the word of the host for a language that is listed, whatever the extension', () => {
		expect(take([vue], 'untitled:Untitled-1', 'vue')).toEqual(['vue', 'vue vue']);
		expect(take([vue], '/a.vue', 'html')).toEqual(['html', 'vue html']);
		expect(take([vue], '/a.html', 'html')).toEqual(['html', 'vue html']);
		expect(take([vue], '/a.html')).toEqual(['plaintext', undefined]);
	});

	it('goes by the extension if no plugin lists the language that the host gives', () => {
		expect(take([vue, createPlugin('css', { css: ['.css'] })], '/a.css', 'tailwindcss')).toEqual(['css', 'css css']);
	});

	it('leaves a script that no plugin takes the language that the host gives', () => {
		const declining = createPlugin('declining', { json: ['.json'] }, false);

		expect(take([declining], '/tsconfig.json', 'jsonc')).toEqual(['jsonc', undefined]);
		expect(take([declining], '/tsconfig.json')).toEqual(['json', undefined]);
		expect(take([vue], '/a.txt', 'text')).toEqual(['text', undefined]);
	});

	it('knows the language of a file that no plugin lists only if it is one of TypeScript', () => {
		expect(take([vue], '/a.mts')).toEqual(['typescript', undefined]);
		expect(take([vue], '/a.txt')).toEqual(['plaintext', undefined]);
	});

	it('goes by the longest extension', () => {
		const plugins = [
			createPlugin('md', { markdown: ['.md'] }),
			createPlugin('page', { page: ['.vue.md'] }),
			vue,
		];

		expect(take(plugins, '/a.vue.md')).toEqual(['page', 'page page']);
		expect(take(plugins, '/a.md')).toEqual(['markdown', 'md markdown']);
		expect(take(plugins, '/a.vue')).toEqual(['vue', 'vue vue']);
	});

	it('goes by the longest extension among the plugins of the language that the host gives too', () => {
		const plugins = [
			createPlugin('md', { markdown: ['.md'] }),
			createPlugin('vitepress', { markdown: ['.vue.md'] }),
		];

		expect(take(plugins, '/a.vue.md', 'markdown')).toEqual(['markdown', 'vitepress markdown']);
		expect(take(plugins, '/a.vue.md')).toEqual(['markdown', 'vitepress markdown']);
		expect(take(plugins, '/a.md', 'markdown')).toEqual(['markdown', 'md markdown']);
		expect(take(plugins, 'untitled:Untitled-1', 'markdown')).toEqual(['markdown', 'md markdown']);
	});

	it('tries the plugins of the same language in order', () => {
		const declining = createPlugin('declining', { vue: ['.vue'] }, false);

		expect(take([declining, vue], '/a.vue')).toEqual(['vue', 'vue vue']);
		expect(take([declining, vue], 'untitled:Untitled-1', 'vue')).toEqual(['vue', 'vue vue']);
		expect(take([declining], '/a.vue')).toEqual(['vue', undefined]);
	});

	it('gives a file one language, the first one that lists the extension', () => {
		const other = createPlugin('other', { other: ['.vue'] });

		expect(take([other, vue], '/a.vue')).toEqual(['other', 'other other']);
		expect(take([createPlugin('declining', { other: ['.vue'] }, false), vue], '/a.vue')).toEqual(['other', undefined]);
	});

	it('offers a plugin that lists the empty extension every file that no other lists', () => {
		const rest = createPlugin('rest', { rest: [''] });

		expect(take([rest, vue], '/a.txt')).toEqual(['rest', 'rest rest']);
		expect(take([rest, vue], '/a.vue')).toEqual(['vue', 'vue vue']);
	});

	it('asks only the plugins of the language whether a file is an associated one', () => {
		const asked: string[] = [];
		const createTemplatePlugin = (name: string, languages: LanguagePlugin<any>['languages']): LanguagePlugin<any> => ({
			languages,
			isAssociatedFileOnly: (_id, languageId) => asked.push(`${name} ${languageId}`) > 0,
		});
		const script = createSourceScript(
			[createTemplatePlugin('ts', { typescript: ['.ts'] }), createTemplatePlugin('template', { html: ['.html'] })],
			{ id: '/a.html', snapshot: createSnapshot() },
		);

		expect(script.associatedOnly).toBe(true);
		expect(script.languageId).toBe('html');
		expect(asked).toEqual(['template html']);
	});

	it('finds the extension of Windows paths and URIs', () => {
		class Uri {
			constructor(private readonly value: string) {}
			toString() {
				return this.value;
			}
		}

		expect(take([vue], 'C:\\src\\a.vue')).toEqual(['vue', 'vue vue']);
		expect(take([vue], new Uri('file:///c%3A/src/a.vue'))).toEqual(['vue', 'vue vue']);
		expect(take([vue], new Uri('file:///c%3A/src/a.ts'))).toEqual(['typescript', undefined]);
	});

	it('returns a script itself as long as nothing changed, whoever gives its language', () => {
		const plugins = [
			createPlugin('declining', { markdown: ['.md'] }, false),
			createPlugin('vue', { vue: ['.vue'], html: [] }),
		];
		const snapshot = createSnapshot();
		const inputs: ScriptInput<string>[] = [
			{ id: '/a.md', snapshot },
			{ id: '/a.md', snapshot, languageId: 'unlisted' },
			{ id: '/a.vue', snapshot },
			{ id: '/a.vue', snapshot, languageId: 'html' },
			{ id: '/a.vue', snapshot, languageId: 'unlisted' },
			{ id: '/a.ts', snapshot, languageId: 'unlisted' },
			{ id: '/a.ts', snapshot },
		];
		for (const input of inputs) {
			const script = createSourceScript(plugins, input);
			expect(createSourceScript(plugins, input, undefined, script)).toBe(script);
		}

		for (const old of inputs) {
			for (const input of inputs.filter(({ id }) => id === old.id)) {
				const script = createSourceScript(plugins, input, undefined, createSourceScript(plugins, old));
				const { languageId, generated } = createSourceScript(plugins, input);
				expect([script.languageId, script.generated?.root.id]).toEqual([languageId, generated?.root.id]);
			}
		}
	});

	it('generates a script again if one that it is associated with changed', () => {
		const files = new Map([
			['/a.ts', createSnapshot('a')],
			['/a.tpl', createSnapshot('1')],
		]);
		const read = (id: string) => files.has(id) ? { id, snapshot: files.get(id)! } : undefined;
		const plugin: LanguagePlugin<string> = {
			languages: { typescript: ['.ts'] },
			createVirtualCode: (_id, languageId, _snapshot, { getAssociatedScript }) => ({
				id: 'root',
				languageId,
				snapshot: getAssociatedScript('/a.tpl')!.snapshot,
				mappings: [],
			}),
		};
		const script = createSourceScript([plugin], read('/a.ts')!, read);
		expect(script.generated?.root.snapshot).toBe(files.get('/a.tpl'));
		expect(createSourceScript([plugin], read('/a.ts')!, read, script)).toBe(script);

		files.set('/a.tpl', createSnapshot('2'));
		const changed = createSourceScript([plugin], read('/a.ts')!, read, script);
		expect(changed.generated?.root.snapshot).toBe(files.get('/a.tpl'));
	});
});
