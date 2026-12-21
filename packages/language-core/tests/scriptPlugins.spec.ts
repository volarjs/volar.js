import { describe, expect, it } from 'vitest';
import { createLanguage, type IScriptSnapshot, type LanguagePlugin } from '../index';

function createSnapshot(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

function createPlugin(name: string): LanguagePlugin<string> {
	return {
		getLanguageId: () => name,
		createVirtualCode: (_id, _languageId, snapshot) => ({ id: name, languageId: name, snapshot, mappings: [] }),
	};
}

describe('the plugins that the host names for a script', () => {
	const a = createPlugin('a');
	const b = createPlugin('b');

	it('are all plugins of the language, in order, if it names none', () => {
		const language = createLanguage([a, b], new Map(), () => {});
		const script = language.scripts.set('/foo', createSnapshot(''));
		expect([script?.languageId, script?.generated?.languagePlugin]).toEqual(['a', a]);
	});

	it('are the only ones that are asked for the language ID and the virtual code', () => {
		const language = createLanguage([a, b], new Map(), () => {});
		const script = language.scripts.set('/foo', createSnapshot(''), undefined, [b]);
		expect([script?.languageId, script?.generated?.languagePlugin]).toEqual(['b', b]);
	});

	it('may be none', () => {
		const language = createLanguage([a, b], new Map(), () => {});
		const script = language.scripts.set('/foo', createSnapshot(''), 'typescript', []);
		expect([script?.languageId, script?.generated]).toEqual(['typescript', undefined]);
	});

	it('stay the only ones when the language ID of the script changes', () => {
		const language = createLanguage([a, b], new Map(), () => {});
		language.scripts.set('/foo', createSnapshot(''), 'x', [b]);
		const script = language.scripts.set('/foo', createSnapshot(''), 'y', [b]);
		expect([script?.languageId, script?.generated?.languagePlugin]).toEqual(['y', b]);
	});
});

describe('a script whose content changes', () => {
	// has generated code only for a text that is not empty, and throws for `!`
	const plugin: LanguagePlugin<string> = {
		getLanguageId: () => 'x',
		createVirtualCode(_id, _languageId, snapshot) {
			const text = snapshot.getText(0, snapshot.getLength());
			if (text === '!') {
				throw new Error('no virtual code');
			}
			return text ? { id: 'root', languageId: 'x', snapshot, mappings: [] } : undefined;
		},
	};

	it('is returned if it has no generated code', () => {
		const language = createLanguage<string>([], new Map(), () => {});
		language.scripts.set('/foo', createSnapshot('a'), 'x');
		const changed = createSnapshot('b');
		const script = language.scripts.set('/foo', changed, 'x');
		expect(script).toEqual({ id: '/foo', languageId: 'x', snapshot: changed });
		expect(language.scripts.get('/foo')).toBe(script);
	});

	it('has generated code whenever its plugin has some for the content', () => {
		const language = createLanguage([plugin], new Map(), () => {});
		const isGenerated = (text: string) => {
			const script = language.scripts.set('/foo', createSnapshot(text));
			expect(language.scripts.get('/foo')).toBe(script);
			return !!script?.generated;
		};
		expect(['a', '', 'b', 'c', ''].map(isGenerated)).toEqual([true, false, true, true, false]);
	});

	it('is generated again after its plugin threw', () => {
		const language = createLanguage([plugin], new Map(), () => {});
		const throwing = createSnapshot('!');
		// a new script, and one with generated code
		for (const before of [undefined, language.scripts.set('/bar', createSnapshot('a'))]) {
			const id = before?.id ?? '/foo';
			expect(() => language.scripts.set(id, throwing)).toThrow('no virtual code');
			expect(() => language.scripts.set(id, throwing)).toThrow('no virtual code');
			expect(language.scripts.get(id)).toBe(before);
			expect(before?.snapshot).not.toBe(throwing);
		}
	});
});
