import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSession } from './startSession';

let root: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-closing-tag-'))).replace(/\\/g, '/');
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

// Its code has a line before the text of the file, which has all features but in the comment.
const languagePlugin: LanguagePlugin = {
	languages: { view: ['.view'] },
	createVirtualCode(_fileName, languageId, snapshot) {
		if (languageId === 'view') {
			const header = 'const generated = <header></header>;\n';
			const text = snapshot.getText(0, snapshot.getLength());
			const commentStart = text.indexOf('//');
			return {
				id: 'main',
				languageId: 'typescriptreact',
				snapshot: ts.ScriptSnapshot.fromString(header + text),
				mappings: [{
					sourceOffsets: [0],
					generatedOffsets: [header.length],
					lengths: [commentStart],
					data: { verification: true, completion: true, semantic: true, navigation: true },
				}],
			};
		}
	},
	typescript: {
		extraFileExtensions: ['.view'],
		getServiceScript: code => ({ code, extension: '.tsx', scriptKind: ts.ScriptKind.TSX }),
	},
};

describe('the text that TypeScript inserts into a file of a plugin', () => {
	const file = () => `${root}/a.view`;

	function open(text: string) {
		fs.writeFileSync(`${root}/index.ts`, `import './a.view';\n`);
		fs.writeFileSync(file(), text);
		const { request } = startSession(root, ['*'], () => ({ languagePlugins: [languagePlugin] }));
		request('open', { file: `${root}/index.ts` });
		request('open', { file: file() });
		return (command: string, line: number, offset: number) =>
			request<ts.TextInsertion | undefined>(command, { file: file(), line, offset })?.newText;
	}

	it('closes a tag', () => {
		const insert = open('const a = <div>;\n// <div>\n');
		expect(insert('jsxClosingTag', 1, 'const a = <div>'.length + 1)).toBe('</div>');
		expect(insert('jsxClosingTag', 1, 'const a = '.length + 1)).toBe(undefined);
		// Not in the code.
		expect(insert('jsxClosingTag', 2, '// <div>'.length + 1)).toBe(undefined);
	});

	it('is a comment with the parameters of the function', () => {
		const insert = open('/** */\nfunction f(a: number, b: number) {}\n//');
		expect(insert('docCommentTemplate', 1, '/**'.length + 1)).toBe(
			['/**', ' * ', ' * @param a', ' * @param b', ' */'].join(ts.sys.newLine),
		);
	});
});
