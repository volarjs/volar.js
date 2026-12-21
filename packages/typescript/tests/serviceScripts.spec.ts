import type { LanguagePlugin, ScriptInput } from '@volar/language-core';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createServiceScripts } from '../lib/node/serviceScripts';

describe('createServiceScripts', () => {
	it('gives the script that is generated from an associated script, as long as it is', () => {
		const files = new Map<string, ScriptInput<string>>();
		const write = (id: string, text: string) => files.set(id, { id, snapshot: ts.ScriptSnapshot.fromString(text) });
		// The code of `a.ts` is generated from the file that its text names too.
		const plugin: LanguagePlugin<string> = {
			getLanguageId: id => id.endsWith('.ts') ? 'typescript' : 'template',
			isAssociatedFileOnly: (_id, languageId) => languageId === 'template',
			createVirtualCode(_id, languageId, snapshot, { getAssociatedScript }) {
				getAssociatedScript(snapshot.getText(0, snapshot.getLength()));
				return { id: 'root', languageId, snapshot, mappings: [] };
			},
			typescript: {
				extraFileExtensions: [],
				getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
			},
		};
		const { getScript, getServiceScript } = createServiceScripts([plugin], id => files.get(id), false);
		const getIds = (fileName: string) =>
			getServiceScript(fileName).map(script => script && 'id' in script && script.id);
		write('b', '');
		write('c', '');
		write('a.ts', 'b');
		getScript('a.ts');
		expect(getIds('B')).toEqual([false, 'a.ts', 'b']);
		expect(getIds('c')).toEqual([undefined, 'c', 'c']);

		// a version of `a.ts` that nobody has read yet
		write('a.ts', 'c');
		expect(getIds('b')).toEqual([undefined, 'b', 'b']);
		expect(getIds('c')).toEqual([false, 'a.ts', 'c']);

		write('c', 'changed');
		expect(getServiceScript('c')[2]!.snapshot).toBe(files.get('c')!.snapshot);

		files.delete('a.ts');
		expect(getIds('c')).toEqual([undefined, 'c', 'c']);
	});
});
