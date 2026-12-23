import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startSession } from './startSession';

let root: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-diagnostics-'))).replace(/\\/g, '/');
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

// TypeScript has the same source file for the same text, and gives the same diagnostics for it.
it('has the place of an error after an edit that leaves the generated code as it was', () => {
	const languagePlugin: LanguagePlugin = {
		languages: { text: ['.text'] },
		createVirtualCode(_fileName, languageId, snapshot) {
			if (languageId === 'text') {
				const source = snapshot.getText(0, snapshot.getLength());
				const start = source.indexOf('{');
				const text = source.slice(start, source.lastIndexOf('}') + 1);
				return {
					id: 'root',
					languageId: 'typescript',
					text,
					mappings: [{
						sourceOffsets: [start],
						generatedOffsets: [0],
						lengths: [text.length],
						data: { verification: true },
					}],
				};
			}
		},
		typescript: {
			extraFileExtensions: ['.text'],
			getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
		},
	};
	const { request } = startSession(root, ['*'], () => ({ languagePlugins: [languagePlugin] }));
	const file = `${root}/a.text`;
	const getPlaces = () =>
		request<ts.server.protocol.Diagnostic[]>('semanticDiagnosticsSync', { file }).flatMap((
			{ start, relatedInformation },
		) => [start, ...relatedInformation?.map(({ span }) => span!.start) ?? []].map(({ offset }) => offset));

	const code = `{ let a: { b: 0 } = { b: 1 }; }`;
	fs.writeFileSync(file, `ab${code}`);
	request('open', { file, fileContent: `ab${code}` });
	const places = [code.indexOf('b: 1'), code.indexOf('b: 0')];
	expect(getPlaces()).toEqual(places.map(offset => offset + 3));

	request('change', { file, line: 1, offset: 1, endLine: 1, endOffset: 3 + code.length, insertString: `a${code}b` });
	expect(getPlaces()).toEqual(places.map(offset => offset + 2));
});
