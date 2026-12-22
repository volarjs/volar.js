import type { LanguagePlugin } from '@volar/language-core';
import * as ts from 'typescript';
import { expect, it } from 'vitest';
import { getExtraFileExtensions } from '..';

it('takes the files of the plugins as source files of a tsconfig, without `allowJs`', () => {
	const plugin: LanguagePlugin<string> = {
		languages: { vfile: ['.vfile'] },
		typescript: { extraFileExtensions: ['.vfile'], getServiceScript: () => undefined },
	};
	const files = ['/a.ts', '/b.js', '/c.vfile', '/dvfile'];
	const { fileNames } = ts.parseJsonConfigFileContent(
		{},
		{
			useCaseSensitiveFileNames: true,
			fileExists: fileName => files.includes(fileName),
			readFile: () => undefined,
			readDirectory: (_dir, extensions) => files.filter(file => extensions.some(ext => file.endsWith(ext))),
		},
		'/',
		undefined,
		undefined,
		undefined,
		getExtraFileExtensions([plugin]),
	);
	expect(fileNames).toEqual(['/a.ts', '/c.vfile']);
});
