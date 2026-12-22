import { type CodeInformation, type LanguagePlugin, type Mapping } from '@volar/language-core';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createProxyLanguageService } from '../lib/node/proxyLanguageService';
import { createServiceScripts } from '../lib/node/serviceScripts';

// A name that has quotes in the generated code only. TypeScript gives the definition with them, and references without.
const styleFileName = '/a.foo';
const userFileName = '/user.ts';
const texts: Record<string, string> = {
	[styleFileName]: '.card-x {}',
	[userFileName]: `import styles from './a.foo';\nstyles['card-x'];`,
};
const generated = `declare const styles: { 'card-x': string };\nexport default styles;`;

const data: CodeInformation = { navigation: true, semantic: true, verification: true };
const sourceOffsets = [texts[styleFileName].indexOf('card-x')];
const mappings: Mapping<CodeInformation>[] = [
	{ sourceOffsets, generatedOffsets: [generated.indexOf('card-x')], lengths: ['card-x'.length], data },
	{
		sourceOffsets,
		generatedOffsets: [generated.indexOf(`'card-x'`)],
		lengths: ['card-x'.length],
		generatedLengths: [`'card-x'`.length],
		data,
	},
];

const languagePlugin: LanguagePlugin = {
	languages: { foo: ['.foo'] },
	createVirtualCode: () => ({
		id: 'main',
		languageId: 'typescript',
		snapshot: ts.ScriptSnapshot.fromString(generated),
		mappings,
	}),
	typescript: {
		extraFileExtensions: ['.foo'],
		getServiceScript: root => ({
			code: root,
			extension: '.ts',
			scriptKind: ts.ScriptKind.TS,
			preventLeadingOffset: true,
		}),
	},
};

function createService() {
	const snapshot = ts.ScriptSnapshot.fromString(texts[styleFileName]);
	const { getServiceScript } = createServiceScripts(
		[languagePlugin],
		name => name === styleFileName ? snapshot : undefined,
		true,
	);
	const files = new Map([[styleFileName, generated], [userFileName, texts[userFileName]]]);
	const { proxy, initialize } = createProxyLanguageService(ts.createLanguageService({
		getCompilationSettings: () => ({
			noLib: true,
			types: [],
			allowNonTsExtensions: true,
			module: ts.ModuleKind.ESNext,
		}),
		getScriptFileNames: () => [...files.keys()],
		getScriptKind: () => ts.ScriptKind.TS,
		getScriptVersion: () => '0',
		getScriptSnapshot: name => files.has(name) ? ts.ScriptSnapshot.fromString(files.get(name)!) : undefined,
		getCurrentDirectory: () => '/',
		getDefaultLibFileName: () => '/lib.d.ts',
		fileExists: name => files.has(name),
		readFile: name => files.get(name),
		resolveModuleNameLiterals: names =>
			names.map(() => ({ resolvedModule: { resolvedFileName: styleFileName, extension: '.ts' } })),
	}));
	initialize(getServiceScript);
	return proxy;
}

function show({ fileName, textSpan: { start, length } }: ts.DocumentSpan) {
	return `${fileName}:${texts[fileName].slice(start, start + length)}@${start}`;
}

describe('a name with quotes in the generated code', () => {
	const definition = `${styleFileName}:card-x@1`;
	const reference = `${userFileName}:card-x@${texts[userFileName].indexOf('card-x')}`;

	it.each([
		['the source', styleFileName],
		['a TypeScript file', userFileName],
	])('is found once from %s', (_title, fileName) => {
		const service = createService();
		const position = texts[fileName].indexOf('card-x') + 1;

		expect(service.getDefinitionAtPosition(fileName, position)?.map(show)).toEqual([definition]);
		expect(service.findRenameLocations(fileName, position, false, false, {})?.map(show)).toEqual([
			definition,
			reference,
		]);
		expect(service.getReferencesAtPosition(fileName, position)?.map(show)).toEqual([definition, reference]);
		expect(
			service.findReferences(fileName, position)
				?.map(symbol => ({ definition: show(symbol.definition), references: symbol.references.map(show) })),
		).toEqual([{ definition, references: [definition, reference] }]);
	});
});
