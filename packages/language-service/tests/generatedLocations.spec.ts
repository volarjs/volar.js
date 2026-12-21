import {
	type IScriptSnapshot,
	type LanguagePlugin,
	SpanMapFeature,
	SpanMapKind,
	type SpanMapSegment,
} from '@volar/language-core';
import { expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import {
	createLanguage,
	createLanguageService,
	createUriMap,
	encodeEmbeddedDocumentUri,
	type LanguageServicePlugin,
} from '../index';
import { NoneCancellationToken } from '../lib/utils/cancellation';

// Every result of the service plugin points at `count` in the generated code; the caller has to get it at `count`
// in the source.
const source = 'let count';
const virtual = '/* generated */ let count';
const sourceRange = rangeOf(source);
const generatedRange = rangeOf(virtual);

function rangeOf(text: string): vscode.Range {
	const start = text.indexOf('count');
	return { start: { line: 0, character: start }, end: { line: 0, character: start + 'count'.length } };
}

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

const mapping: SpanMapSegment = {
	originalStart: sourceRange.start.character,
	originalEnd: sourceRange.end.character,
	virtualStart: generatedRange.start.character,
	virtualEnd: generatedRange.end.character,
	kind: SpanMapKind.Verbatim,
	features: SpanMapFeature.All,
};

const languagePlugin: LanguagePlugin<URI> = {
	getLanguageId: () => 'test',
	createVirtualCode: () => ({
		id: 'root',
		languageId: 'generated',
		snapshot: snapshotOf(virtual),
		mappings: [mapping],
	}),
};

const uri = URI.parse('file:///a.test');
const language = createLanguage<URI>([languagePlugin], createUriMap(), () => {});
language.scripts.set(uri, snapshotOf(source), 'test');

function createService(
	capabilities: LanguageServicePlugin['capabilities'],
	instance: (generatedUri: string) => ReturnType<LanguageServicePlugin['create']>,
) {
	return createLanguageService(
		language,
		[{
			capabilities,
			create: context => instance(context.encodeEmbeddedDocumentUri(uri, 'root').toString()),
		}],
		{ workspaceFolders: [] },
	);
}

it('maps the item and the ranges of a call hierarchy', async () => {
	const service = createService({ callHierarchyProvider: true }, generatedUri => {
		const item: vscode.CallHierarchyItem = {
			name: 'count',
			kind: 13,
			uri: generatedUri,
			range: generatedRange,
			selectionRange: generatedRange,
		};
		return {
			provideCallHierarchyItems: () => [item],
			provideCallHierarchyIncomingCalls: () => [{ from: item, fromRanges: [generatedRange] }],
			provideCallHierarchyOutgoingCalls: () => [],
		};
	});
	const items = await service.getCallHierarchyItems(uri, sourceRange.start);
	expect(items).toMatchObject([{ uri: uri.toString(), range: sourceRange, selectionRange: sourceRange }]);
	expect(await service.getCallHierarchyIncomingCalls(items![0], NoneCancellationToken)).toMatchObject([
		{ from: { uri: uri.toString(), selectionRange: sourceRange }, fromRanges: [sourceRange] },
	]);
});

it('maps workspace symbols and file references', async () => {
	const service = createService(
		{ workspaceSymbolProvider: {}, fileReferencesProvider: true },
		generatedUri => ({
			provideWorkspaceSymbols: () => [{
				name: 'count',
				kind: 13,
				location: { uri: generatedUri, range: generatedRange },
			}],
			provideFileReferences: () => [{ uri: generatedUri, range: generatedRange }],
		}),
	);
	const location = { uri: uri.toString(), range: sourceRange };
	expect(await service.getWorkspaceSymbols('count')).toMatchObject([{ location }]);
	expect(await service.getFileReferences(uri)).toEqual([location]);
});

it('maps the related information of a diagnostic', async () => {
	const service = createService(
		{ diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } },
		generatedUri => ({
			provideDiagnostics: () => [{
				range: generatedRange,
				message: 'unused',
				relatedInformation: [{ location: { uri: generatedUri, range: generatedRange }, message: 'declared here' }],
			}],
		}),
	);
	expect(await service.getDiagnostics(uri)).toMatchObject([{
		range: sourceRange,
		relatedInformation: [{ location: { uri: uri.toString(), range: sourceRange } }],
	}]);
});

it('maps the target of a document link, a position or a range', async () => {
	const service = createService({ documentLinkProvider: {} }, generatedUri => ({
		provideDocumentLinks: () =>
			['#L1,21', '#L1,21-L1,26'].map(fragment => ({ range: generatedRange, target: generatedUri + fragment })),
	}));
	const links = await service.getDocumentLinks(uri);
	expect(links?.map(link => URI.parse(link.target!).fragment)).toEqual(['L1,5', 'L1,5-L1,10']);
	expect(links?.every(link => URI.parse(link.target!).path === uri.path)).toBe(true);
});

it('maps the edit that resolving a completion item adds', async () => {
	const service = createService({ completionProvider: { resolveProvider: true } }, () => ({
		provideCompletionItems: () => ({ isIncomplete: false, items: [{ label: 'counter' }] }),
		resolveCompletionItem: item => ({ ...item, textEdit: { range: generatedRange, newText: 'counter' } }),
	}));
	const { items } = await service.getCompletionItems(uri, sourceRange.end);
	expect(await service.resolveCompletionItem(items[0])).toMatchObject({
		textEdit: { range: sourceRange, newText: 'counter' },
	});
});

it.each(
	[
		['getDefinition', 'definitionProvider', 'provideDefinition'],
		['getDeclaration', 'declarationProvider', 'provideDeclaration'],
		['getTypeDefinition', 'typeDefinitionProvider', 'provideTypeDefinition'],
		['getImplementations', 'implementationProvider', 'provideImplementation'],
	] as const,
)('%s has no link into generated code', async (request, capability, provide) => {
	const other = URI.parse('file:///b.test');
	language.scripts.set(other, snapshotOf(source), 'test');
	const unmapped = { start: { line: 0, character: 3 }, end: { line: 0, character: 12 } };
	const getTargets = async (targetUri: URI) => {
		const service = createService({ [capability]: true }, () => ({
			[provide]: () => [{ targetUri: targetUri.toString(), targetRange: unmapped, targetSelectionRange: unmapped }],
		}));
		const links = await service[request](uri, sourceRange.start) ?? [];
		return links.map(link => [link.targetUri, link.targetSelectionRange.start]);
	};
	expect(await getTargets(encodeEmbeddedDocumentUri(other, 'root'))).toEqual([
		[other.toString(), { line: 0, character: 0 }],
	]);
	expect(await getTargets(encodeEmbeddedDocumentUri(uri, 'root'))).toEqual([]);
	expect(await getTargets(encodeEmbeddedDocumentUri(other, 'gone'))).toEqual([]);
});
