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
