import type { LanguagePlugin } from '@volar/language-core';
import * as ts from 'typescript';
import { expect, it } from 'vitest';
import { getExtraFileExtensions } from '..';
import { proxyCreateProgram } from '../lib/node/proxyCreateProgram';

// A plugin that hosts of Volar 2.4 load too has the second form.
const forms: NonNullable<LanguagePlugin['typescript']>['extraFileExtensions'] = [
	'.vfile',
	{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred },
];

it.each(forms)('takes the files of the plugins as source files of a tsconfig, without `allowJs`: %o', form => {
	const plugin: LanguagePlugin = {
		languages: { vfile: ['.vfile'] },
		typescript: { extraFileExtensions: [form], getServiceScript: () => undefined },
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

it.each(forms)('finds the files of the plugins that a module imports: %o', form => {
	const files: Record<string, string> = {
		'/a.ts': `import { b } from './b.vfile'; b satisfies string;`,
		'/b.vfile': 'let b = 1',
	};
	const plugin: LanguagePlugin = {
		languages: { vfile: ['.vfile'] },
		createVirtualCode: () => ({ id: 'root', languageId: 'typescript', text: 'export const b = 1;', mappings: [] }),
		typescript: {
			extraFileExtensions: [form],
			getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
		},
	};
	const host = ts.createCompilerHost({});
	host.fileExists = fileName => fileName in files;
	host.readFile = fileName => files[fileName];
	host.getSourceFile = (fileName, target) =>
		fileName in files ? ts.createSourceFile(fileName, files[fileName]!, target) : undefined;
	const program = proxyCreateProgram(ts, ts.createProgram, () => [plugin])({
		rootNames: ['/a.ts'],
		options: {
			noLib: true,
			allowNonTsExtensions: true,
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
		},
		host,
	});
	expect(program.getSemanticDiagnostics(program.getSourceFile('/a.ts')).map(({ code }) => code)).toEqual([1360]);
});
