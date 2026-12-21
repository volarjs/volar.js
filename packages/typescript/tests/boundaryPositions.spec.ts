import { type CodeInformation, type LanguagePlugin, type Mapping } from '@volar/language-core';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createProxyLanguageService } from '../lib/node/proxyLanguageService';
import { createServiceScripts } from '../lib/node/serviceScripts';

// Two chunks that are adjacent in the source can have generated text without a
// mapping between them. Their shared source offset is claimed by both chunks
// (mappings are closed intervals), so it lands on two generated positions.
//
//   source:    foo +foo;\n(foo);
//   generated: foo +wrap(foo);\n(foo.value);
//
// `wrap(` sits between `foo +` and `foo`; `.value` sits between `foo` and `);`.
const fileName = '/a.foo';
const helpersFileName = '/helpers.d.ts';
const sourceText = 'foo +foo;\n(foo);';
const serviceText = 'foo +wrap(foo);\n(foo.value);';
const helpersText = 'declare const foo: { value: number };\ndeclare function wrap<T>(value: T): T;\n';

const data: CodeInformation = { verification: true, navigation: true, semantic: true };
// The source chunks, in order; each is found in the generated text after the previous one.
const mappings: Mapping<CodeInformation>[] = [];
let sourceOffset = 0;
let generatedOffset = 0;
for (const chunk of ['foo +', 'foo', ';\n(', 'foo', ');']) {
	sourceOffset = sourceText.indexOf(chunk, sourceOffset);
	generatedOffset = serviceText.indexOf(chunk, generatedOffset);
	mappings.push({ sourceOffsets: [sourceOffset], generatedOffsets: [generatedOffset], lengths: [chunk.length], data });
	sourceOffset += chunk.length;
	generatedOffset += chunk.length;
}

const languagePlugin: LanguagePlugin<string> = {
	getLanguageId: id => id.endsWith('.foo') ? 'foo' : undefined,
	createVirtualCode: (_id, languageId) =>
		languageId === 'foo'
			? {
				id: 'main',
				languageId: 'typescript',
				snapshot: ts.ScriptSnapshot.fromString(serviceText),
				mappings,
			}
			: undefined,
	typescript: {
		extraFileExtensions: [],
		getServiceScript: root => ({
			code: root,
			extension: '.ts',
			scriptKind: ts.ScriptKind.TS,
			preventLeadingOffset: true,
		}),
	},
};

function createService() {
	const snapshot = ts.ScriptSnapshot.fromString(sourceText);
	const { getServiceScript } = createServiceScripts(
		[languagePlugin],
		id => id === fileName ? { id, snapshot } : undefined,
		true,
	);
	const files = new Map([[fileName, serviceText], [helpersFileName, helpersText]]);
	const host: ts.LanguageServiceHost = {
		getCompilationSettings: () => ({ noLib: true, types: [], allowNonTsExtensions: true }),
		getScriptFileNames: () => [...files.keys()],
		getScriptKind: () => ts.ScriptKind.TS,
		getScriptVersion: () => '0',
		getScriptSnapshot: name => files.has(name) ? ts.ScriptSnapshot.fromString(files.get(name)!) : undefined,
		getCurrentDirectory: () => '/',
		getDefaultLibFileName: () => '/lib.d.ts',
		fileExists: name => files.has(name),
		readFile: name => files.get(name),
	};
	const { proxy, initialize } = createProxyLanguageService(ts.createLanguageService(host));
	initialize(getServiceScript);
	return proxy;
}

// Each result as `file:text`, so a reader sees which name it points at.
function names(spans: readonly ts.DocumentSpan[] | undefined) {
	return (spans ?? [])
		.map(span => {
			const text = span.fileName === fileName
				? sourceText
				: span.fileName === helpersFileName
				? helpersText
				: serviceText;
			return `${span.fileName}:${
				text.slice(span.textSpan.start, span.textSpan.start + span.textSpan.length)
			}@${span.textSpan.start}`;
		})
		.sort();
}

const fooDeclaration = `${helpersFileName}:foo@14`;
const fooReferences = [`${fileName}:foo@0`, `${fileName}:foo@11`, `${fileName}:foo@5`, fooDeclaration].sort();

describe('positions on the shared boundary of two chunks', () => {
	// `foo +|foo`: the end of `foo +` lands right before `wrap`.
	const beforeInjected = sourceText.indexOf('foo;');
	// `(foo|);`: the start of `);` lands right after `value`.
	const afterInjected = sourceText.lastIndexOf(');');

	for (
		const [name, position] of [['before generated text', beforeInjected], [
			'after generated text',
			afterInjected,
		]] as const
	) {
		it(`finds only the source name ${name}`, () => {
			const service = createService();
			expect(names(service.findRenameLocations(fileName, position, false, false, {}))).toEqual(fooReferences);
			expect(names(service.getDefinitionAtPosition(fileName, position))).toEqual([fooDeclaration]);
			expect(names(service.getDefinitionAndBoundSpan(fileName, position)?.definitions)).toEqual([fooDeclaration]);
			expect(names(service.getTypeDefinitionAtPosition(fileName, position))).toEqual([
				`${helpersFileName}:{ value: number }@19`,
			]);
			expect(names(service.getReferencesAtPosition(fileName, position))).toEqual(fooReferences);
			expect(names(service.findReferences(fileName, position)?.flatMap(symbol => symbol.references))).toEqual(
				fooReferences,
			);
		});
	}
});
