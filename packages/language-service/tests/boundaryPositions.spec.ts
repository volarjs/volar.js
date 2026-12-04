import type { CodeMapping, LanguagePlugin, VirtualCode } from '@volar/language-core';
import type * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguage, createLanguageService, createUriMap, type LanguageServicePlugin } from '../index';

const features = {
	verification: true,
	completion: true,
	semantic: true,
	navigation: true,
	structure: true,
	format: true,
};

function snapshotOf(text: string): ts.IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

// Names are declared in a separate real file, like a helper `.d.ts`: results there are not
// filtered by any mapping on their way back.
const declarationsUri = 'file:///declarations.inner';
const declarations = 'foo wrap value';

function declarationOf(name: string): vscode.Location | undefined {
	const offset = declarations.split(' ').indexOf(name) >= 0 ? declarations.indexOf(name) : -1;
	if (offset < 0) {
		return;
	}
	return {
		uri: declarationsUri,
		range: { start: { line: 0, character: offset }, end: { line: 0, character: offset + name.length } },
	};
}

// The name a TypeScript-like service acts on at an offset: the identifier the offset is in or
// at the start of, else the one it ends.
function nameSpanAt(document: TextDocument, position: vscode.Position) {
	const text = document.getText();
	const offset = document.offsetAt(position);
	const matches = [...text.matchAll(/[A-Za-z]+/g)];
	const match = matches.find(match => match.index <= offset && offset < match.index + match[0].length)
		?? matches.find(match => offset === match.index + match[0].length);
	if (match) {
		return {
			name: match[0],
			range: { start: document.positionAt(match.index), end: document.positionAt(match.index + match[0].length) },
		};
	}
}

function nameAt(document: TextDocument, position: vscode.Position) {
	return nameSpanAt(document, position)?.name;
}

const servicePlugin: LanguageServicePlugin = {
	capabilities: {
		definitionProvider: true,
		referencesProvider: true,
		renameProvider: {},
	},
	create() {
		return {
			provideDefinition(document, position) {
				const name = nameSpanAt(document, position);
				const location = name && declarationOf(name.name);
				return location
					? [{
						originSelectionRange: name.range,
						targetUri: location.uri,
						targetRange: location.range,
						targetSelectionRange: location.range,
					}]
					: [];
			},
			provideReferences(document, position) {
				const name = nameAt(document, position);
				const location = name && declarationOf(name);
				return location ? [location] : [];
			},
			provideRenameEdits(document, position, newName) {
				const name = nameAt(document, position);
				const location = name && declarationOf(name);
				return location ? { changes: { [location.uri]: [{ range: location.range, newText: newName }] } } : undefined;
			},
		};
	},
};

// `source` is cut into `chunks`; generated code is the chunks joined by unmapped `injected` text.
function createService(chunks: string[], injected: string[]) {
	const languagePlugin: LanguagePlugin<URI> = {
		getLanguageId: () => 'test',
		createVirtualCode(_id, _languageId, snapshot): VirtualCode {
			const mappings: CodeMapping[] = [];
			let source = 0;
			let generated = '';
			chunks.forEach((chunk, i) => {
				mappings.push({
					sourceOffsets: [source],
					generatedOffsets: [generated.length],
					lengths: [chunk.length],
					data: features,
				});
				source += chunk.length;
				generated += chunk + (injected[i] ?? '');
			});
			return {
				id: 'root',
				languageId: 'test',
				snapshot,
				mappings: [],
				embeddedCodes: [{ id: 'main', languageId: 'inner', snapshot: snapshotOf(generated), mappings }],
			};
		},
	};
	const uri = URI.parse('file:///a.test');
	const language = createLanguage<URI>([languagePlugin], createUriMap(), () => {});
	language.scripts.set(uri, snapshotOf(chunks.join('')), 'test');
	const service = createLanguageService(language, [servicePlugin], { workspaceFolders: [] }, {});
	return { uri, service };
}

async function namesAt(chunks: string[], injected: string[], offset: number) {
	const { uri, service } = createService(chunks, injected);
	const position = { line: 0, character: offset };
	const nameOf = (range: vscode.Range) => declarations.slice(range.start.character, range.end.character);
	const definition = await service.getDefinition(uri, position);
	const references = await service.getReferences(uri, position, { includeDeclaration: true });
	const rename = await service.getRenameEdits(uri, position, 'bar');
	return {
		definition: (definition ?? []).map(link => nameOf(link.targetSelectionRange)).sort(),
		references: (references ?? []).map(location => nameOf(location.range)).sort(),
		rename: (rename?.changes?.[declarationsUri] ?? []).map(edit => nameOf(edit.range)).sort(),
	};
}

describe(`Test positions on the edge between two mappings`, () => {
	it(`does not act on injected code after the end of a mapping`, async () => {
		// `foo +|foo` generates `foo +wrap(foo)`: offset 5 ends `foo +` (right before `wrap`)
		// and starts `foo`.
		expect(await namesAt(['foo +', 'foo'], ['wrap(', ')'], 5)).toEqual({
			definition: ['foo'],
			references: ['foo'],
			rename: ['foo'],
		});
	});

	it(`does not act on injected code before the start of a mapping`, async () => {
		// `(foo|)` generates `(foo.value)`: offset 4 ends `(foo` and starts `)` (right after `value`).
		expect(await namesAt(['(foo', ')'], ['.value'], 4)).toEqual({
			definition: ['foo'],
			references: ['foo'],
			rename: ['foo'],
		});
	});
});
