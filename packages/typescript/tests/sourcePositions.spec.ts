import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProxyLanguageService } from '../lib/node/proxyLanguageService';
import { createServiceScripts } from '../lib/node/serviceScripts';
import { startSession } from './startSession';

// The code of a `.view` is its text up to a line `---`, between two lines of its own.
const languagePlugin: LanguagePlugin = {
	languages: { view: ['.view'] },
	createVirtualCode(_fileName, languageId, snapshot) {
		if (languageId === 'view') {
			const header = 'const generated = { a: [1] }; // TODO generated\n';
			const [text] = snapshot.getText(0, snapshot.getLength()).split('---');
			return {
				id: 'main',
				languageId: 'typescript',
				text: header + text + 'export const footer = generated;\n',
				mappings: [{
					sourceOffsets: [0],
					generatedOffsets: [header.length],
					lengths: [text.length],
					data: {
						verification: true,
						completion: true,
						semantic: true,
						navigation: true,
						structure: true,
						format: true,
					},
				}],
			};
		}
	},
	typescript: {
		extraFileExtensions: ['.view'],
		getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
	},
};

const text = `import { dep } from './dep';
/* outer comment */
function f(options: { value: number }) {
	if (options.value) {
		return options.value;
	}
	return dep;
}
// TODO: write more
f({ value: 1 });
`;

let root: string;
let request: ReturnType<typeof startSession>['request'];

beforeAll(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-positions-'))).replace(/\\/g, '/');
	fs.writeFileSync(`${root}/dep.ts`, 'export const dep = 1;\n');
	fs.writeFileSync(`${root}/target.ts`, 'export const here = 1;\n\n');
	fs.writeFileSync(`${root}/a.ts`, text);
	fs.writeFileSync(`${root}/a.view`, `${text}---\n{ /* text */ }\n`);
	({ request } = startSession(root, ['*'], () => ({ languagePlugins: [languagePlugin] })));
	for (const fileName of fs.readdirSync(root)) {
		request('open', { file: `${root}/${fileName}` });
	}
});

afterAll(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function at(search: string) {
	const before = text.slice(0, text.indexOf(search)).split('\n');
	return { line: before.length, offset: before[before.length - 1].length + 1 };
}
function rangeOf(search: string) {
	const { line, offset } = at(search);
	return { startLine: line, startOffset: offset, endLine: line, endOffset: offset + search.length };
}
function getSelectionRanges(file: string, location: object) {
	const [range] = request<ts.server.protocol.SelectionRange[]>('selectionRange', { file, locations: [location] });
	const spans: ts.server.protocol.TextSpan[] = [];
	for (let current: typeof range | undefined = range; current; current = current.parent) {
		spans.push(current.textSpan);
	}
	return spans;
}

describe('the answer for a file of a plugin is that for a TypeScript file with the same text', () => {
	it.each<[string, object]>([
		['brace', at('{\n\tif')],
		['breakpointStatement', at('return')],
		['braceCompletion', { ...at('1 }'), openingBrace: '{' }],
		['getSpanOfEnclosingComment', { ...at('comment'), onlyMultiLine: false }],
		['indentation', at('return')],
		['nameOrDottedNameSpan', at('options.value;')],
		['toggleLineComment', rangeOf('\t\treturn')],
		['toggleMultilineComment', rangeOf('return')],
		['commentSelection', rangeOf('return')],
		['uncommentSelection', rangeOf('/* outer comment */')],
		['todoComments', { descriptors: [{ text: 'TODO', priority: 1 }] }],
		['encodedSyntacticClassifications-full', { start: 0, length: text.length }],
	])('%s', (command, args) => {
		const answer = request(command, { file: `${root}/a.ts`, ...args });
		expect(answer).toBeTruthy();
		expect(request(command, { file: `${root}/a.view`, ...args })).toEqual(answer);
	});

	it('selectionRange', () => {
		// The last one is the whole file, which is more than the code.
		const spans = getSelectionRanges(`${root}/a.ts`, at('value;')).slice(0, -1);
		expect(spans.length).toBeGreaterThan(3);
		expect(getSelectionRanges(`${root}/a.view`, at('value;'))).toEqual(spans);
	});

	it('mapCode', () => {
		const contents = ['function f(options: { value: number }) { return 0; }'];
		const place = { start: at('function f'), end: at('// TODO') };
		const getChanges = (file: string) =>
			request<ts.server.protocol.FileCodeEdits[]>('mapCode', { file, mapping: { contents, focusLocations: [[place]] } })
				.map(({ textChanges }) => textChanges);
		const changes = getChanges(`${root}/a.ts`);
		expect(changes[0]).toHaveLength(1);
		expect(getChanges(`${root}/a.view`)).toEqual(changes);
	});

	it('getPasteEdits, for what is copied from it', () => {
		const copy = (file: string) => {
			const { startLine, startOffset, endLine, endOffset } = rangeOf('return dep;');
			const span = { start: { line: startLine, offset: startOffset }, end: { line: endLine, offset: endOffset } };
			const end = { line: 2, offset: 1 };
			return [
				request('preparePasteEdits', { file, copiedTextSpan: [span] }),
				request('getPasteEdits', {
					file: `${root}/target.ts`,
					pastedText: ['return dep;'],
					pasteLocations: [{ start: end, end }],
					copiedFrom: { file, spans: [span] },
				}),
			];
		};
		const answer = copy(`${root}/a.ts`);
		expect(JSON.stringify(answer)).toContain(`import { dep } from './dep';`);
		expect(copy(`${root}/a.view`)).toEqual(answer);
	});
});

it('gives no answer where a file of a plugin has no code', () => {
	const file = `${root}/a.view`;
	const place = { line: text.split('\n').length + 1, offset: 6 };
	const range = { startLine: place.line, startOffset: 1, endLine: place.line, endOffset: 6 };
	expect(request('brace', { file, line: place.line, offset: 1 })).toEqual([]);
	expect(request('getSpanOfEnclosingComment', { file, ...place, onlyMultiLine: false })).toBe(undefined);
	expect(request('toggleLineComment', { file, ...range })).toEqual([]);
	expect(getSelectionRanges(file, place)).toEqual([{ start: place, end: place }]);
});

// TypeScript puts its own text of the file, with what is pasted, into the project to see which imports are missing.
it('keeps the text of a file of a plugin when something is pasted into it', () => {
	const file = `${root}/a.view`;
	const start = at('f({ value: 1 })');
	const hover = request('quickinfo', { file, ...start });
	expect(hover).toBeTruthy();
	expect(request('getPasteEdits', { file, pastedText: ['here;'], pasteLocations: [{ start, end: start }] }))
		.toEqual({ edits: [] });
	expect(request('quickinfo', { file, ...start })).toEqual(hover);
});

describe('what TypeScript finds by the place in its own text', () => {
	const snapshot = ts.ScriptSnapshot.fromString(text);
	const { getServiceScript } = createServiceScripts(
		[languagePlugin],
		fileName => fileName === '/a.view' ? snapshot : undefined,
		true,
	);
	const createProxy = (languageService: object) => {
		const { proxy, initialize } = createProxyLanguageService(languageService as ts.LanguageService);
		initialize(getServiceScript);
		return proxy as any;
	};

	it('is not asked for the visible part of a file of a plugin', () => {
		const proxy = createProxy({ getRegionSemanticDiagnostics: () => ({ diagnostics: [], spans: [] }) });
		expect(proxy.getRegionSemanticDiagnostics('/a.view', [{ pos: 0, end: 1 }])).toBe(undefined);
		expect(proxy.getRegionSemanticDiagnostics('/a.ts', [{ pos: 0, end: 1 }])).toBeTruthy();
	});

	it('is not asked for the references in a file of a plugin, which have been mapped', () => {
		const proxy = createProxy({
			updateIsDefinitionOfReferencedSymbols(symbols: ts.ReferencedSymbol[]) {
				symbols.forEach(({ references }) => references.forEach(reference => reference.isDefinition = false));
				return true;
			},
		});
		const references = ['/a.view', '/a.ts'].map(fileName => ({ fileName, isDefinition: true }));
		expect(proxy.updateIsDefinitionOfReferencedSymbols([{ references }], new Set())).toBe(true);
		expect(references.map(({ isDefinition }) => isDefinition)).toEqual([true, false]);
	});
});

// The newest has all methods of the older ones.
it.each(['typescript', 'typescript-6.0'])('there is no other method that takes or gives a position in %s', name => {
	const ts: typeof import('typescript') = require(name);
	const languageService = ts.createLanguageService({ getCurrentDirectory: () => root } as ts.LanguageServiceHost);
	const { proxy, initialize } = createProxyLanguageService(languageService);
	initialize(() => [undefined, undefined, undefined]);
	const methods = Object.keys(languageService) as (keyof ts.LanguageService)[];
	expect(methods.filter(method => proxy[method] === languageService[method]).sort()).toEqual([
		'applyCodeActionCommand',
		'cleanupSemanticCache',
		'clearSourceMapperCache',
		'dispose',
		'getAutoImportProvider',
		'getCompilerOptionsDiagnostics',
		'getCurrentProgram',
		'getEmitOutput',
		'getNonBoundSourceFile',
		'getProgram',
		'getSourceMapper',
		'getSupportedCodeFixes',
	]);
});
