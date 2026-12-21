import {
	type IScriptSnapshot,
	type LanguagePlugin,
	SpanMapFeature,
	SpanMapKind,
	type SpanMapSegment,
} from '@volar/language-core';
import { expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguage, createLanguageService, createUriMap, type LanguageServicePlugin } from '../index';

// A name declared once in the source is two symbols in the generated code: the variable, and the property through
// which the template reads it. The source declaration maps to the declarations of both.
const source = 'let count; count; {{ count }}';
const virtual = 'let count; count; ({ count: count }).count';
const [sourceDeclaration, sourceUsage, templateUsage] = occurrences(source);
const [variable, variableUsage, property, propertyValue, propertyUsage] = occurrences(virtual);
const symbols = [[variable, variableUsage, propertyValue], [property, propertyUsage]];

function occurrences(text: string) {
	return [...text.matchAll(/count/g)].map(match => match.index);
}

function segment(originalStart: number, virtualStart: number): SpanMapSegment {
	return {
		originalStart,
		originalEnd: originalStart + 'count'.length,
		virtualStart,
		virtualEnd: virtualStart + 'count'.length,
		kind: SpanMapKind.Verbatim,
		features: SpanMapFeature.All,
	};
}

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

function rangeAt(start: number): vscode.Range {
	return { start: { line: 0, character: start }, end: { line: 0, character: start + 'count'.length } };
}

const languagePlugin: LanguagePlugin<URI> = {
	getLanguageId: () => 'test',
	createVirtualCode: () => ({
		id: 'root',
		languageId: 'generated',
		snapshot: snapshotOf(virtual),
		mappings: [
			segment(sourceDeclaration, variable),
			segment(sourceDeclaration, property),
			segment(sourceUsage, variableUsage),
			segment(templateUsage, propertyUsage),
		],
	}),
};

const servicePlugin: LanguageServicePlugin = {
	capabilities: {
		definitionProvider: true,
		referencesProvider: true,
		renameProvider: {},
		documentHighlightProvider: true,
	},
	create() {
		const findSymbol = (document: TextDocument, position: vscode.Position) => {
			const offset = document.offsetAt(position);
			return symbols.find(symbol => symbol.some(start => start <= offset && offset <= start + 'count'.length)) ?? [];
		};
		return {
			provideDefinition: (document, position) =>
				findSymbol(document, position).slice(0, 1).map(start => ({
					targetUri: document.uri,
					targetRange: rangeAt(start),
					targetSelectionRange: rangeAt(start),
				})),
			provideReferences: (document, position) =>
				findSymbol(document, position).map(start => ({ uri: document.uri, range: rangeAt(start) })),
			provideRenameEdits: (document, position, newText) => ({
				changes: {
					[document.uri]: findSymbol(document, position).map(start => ({ newText, range: rangeAt(start) })),
				},
			}),
			provideDocumentHighlights: (document, position) =>
				findSymbol(document, position).map(start => ({ range: rangeAt(start) })),
		};
	},
};

const uri = URI.parse('file:///a.test');
const language = createLanguage<URI>([languagePlugin], createUriMap(), () => {});
language.scripts.set(uri, snapshotOf(source), 'test');
const languageService = createLanguageService(language, [servicePlugin], { workspaceFolders: [] }, {});

function startsOf(ranges: vscode.Range[] | undefined) {
	return ranges?.map(range => range.start.character).sort((a, b) => a - b);
}

it('goes from a usage of either symbol to the source declaration', async () => {
	for (const usage of [sourceUsage, templateUsage]) {
		const links = await languageService.getDefinition(uri, rangeAt(usage).start);
		expect(links?.map(link => [link.targetUri, link.targetSelectionRange])).toEqual([
			[uri.toString(), rangeAt(sourceDeclaration)],
		]);
	}
});

it('finds the references of both symbols from the source declaration, each once', async () => {
	const references = await languageService.getReferences(uri, rangeAt(sourceDeclaration).start, {
		includeDeclaration: true,
	});
	expect(startsOf(references?.map(reference => reference.range))).toEqual([
		sourceDeclaration,
		sourceUsage,
		templateUsage,
	]);
});

it('renames both symbols from the source declaration, each place once', async () => {
	const edit = await languageService.getRenameEdits(uri, rangeAt(sourceDeclaration).start, 'total');
	expect(startsOf(edit?.changes?.[uri.toString()].map(edit => edit.range))).toEqual([
		sourceDeclaration,
		sourceUsage,
		templateUsage,
	]);
});

it('highlights both symbols from the source declaration, each place once', async () => {
	const highlights = await languageService.getDocumentHighlights(uri, rangeAt(sourceDeclaration).start);
	expect(startsOf(highlights?.map(highlight => highlight.range))).toEqual([
		sourceDeclaration,
		sourceUsage,
		templateUsage,
	]);
});
