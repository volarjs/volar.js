import { SpanMapKind } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import {
	createLanguageService,
	type LanguageService,
	type LanguageServicePlugin,
	type LanguageServicePluginInstance,
} from '../index';
import { createHost } from './host';

type Capabilities = LanguageServicePlugin['capabilities'];
type FeatureFunction =
	| Exclude<Extract<keyof LanguageServicePluginInstance, `provide${string}`>, 'provide'>
	| Extract<keyof LanguageServicePluginInstance, `resolve${string}`>
	| 'executeCommand';

const uri = URI.parse('file:///a.test');
const position = { line: 0, character: 1 };
const range = { start: position, end: position };
const color = { red: 0, green: 0, blue: 0, alpha: 0 };
const options = { tabSize: 4, insertSpaces: false };
const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
const diagnosticProvider = { interFileDependencies: false, workspaceDiagnostics: false };

/** For each function of a plugin: the capabilities that declare it, a request that needs it, and capabilities that are not enough. */
const features: Record<
	FeatureFunction,
	[declared: Capabilities, request: (service: LanguageService) => unknown, notEnough?: Capabilities]
> = {
	provideHover: [{ hoverProvider: true }, s => s.getHover(uri, position)],
	provideDocumentSymbols: [{ documentSymbolProvider: true }, s => s.getDocumentSymbols(uri)],
	provideDocumentHighlights: [{ documentHighlightProvider: true }, s => s.getDocumentHighlights(uri, position)],
	provideLinkedEditingRanges: [{ linkedEditingRangeProvider: true }, s => s.getLinkedEditingRanges(uri, position)],
	provideDeclaration: [{ declarationProvider: true }, s => s.getDeclaration(uri, position)],
	provideDefinition: [{ definitionProvider: true }, s => s.getDefinition(uri, position)],
	provideTypeDefinition: [{ typeDefinitionProvider: true }, s => s.getTypeDefinition(uri, position)],
	provideImplementation: [{ implementationProvider: true }, s => s.getImplementations(uri, position)],
	provideReferences: [
		{ referencesProvider: true },
		s => s.getReferences(uri, position, { includeDeclaration: true }),
	],
	provideFileReferences: [{ fileReferencesProvider: true }, s => s.getFileReferences(uri)],
	provideCodeLenses: [{ codeLensProvider: {} }, s => s.getCodeLenses(uri)],
	provideReferencesCodeLensRanges: [{ codeLensProvider: {} }, s => s.getCodeLenses(uri)],
	resolveCodeLens: [
		{ codeLensProvider: { resolveProvider: true } },
		async s => await Promise.all((await s.getCodeLenses(uri)).map(lens => s.resolveCodeLens(lens))),
		{ codeLensProvider: {} },
	],
	provideCodeActions: [{ codeActionProvider: {} }, s => s.getCodeActions(uri, range, { diagnostics: [] })],
	resolveCodeAction: [
		{ codeActionProvider: { resolveProvider: true } },
		async s => {
			const actions = await s.getCodeActions(uri, range, { diagnostics: [] });
			await Promise.all(actions!.map(action => s.resolveCodeAction(action)));
		},
		{ codeActionProvider: {} },
	],
	provideDocumentFormattingEdits: [
		{ documentFormattingProvider: true },
		s => s.getDocumentFormattingEdits(uri, options, undefined, undefined),
	],
	resolveEmbeddedCodeFormattingOptions: [
		{ documentFormattingProvider: true },
		s => s.getDocumentFormattingEdits(uri, options, undefined, undefined),
	],
	provideOnTypeFormattingEdits: [
		{ documentOnTypeFormattingProvider: { triggerCharacters: ['}'] } },
		s => s.getDocumentFormattingEdits(uri, options, undefined, { ch: '}', position }),
		{ documentFormattingProvider: true, documentOnTypeFormattingProvider: { triggerCharacters: [';'] } },
	],
	provideDocumentLinks: [{ documentLinkProvider: {} }, s => s.getDocumentLinks(uri)],
	resolveDocumentLink: [
		{ documentLinkProvider: { resolveProvider: true } },
		async s => await Promise.all((await s.getDocumentLinks(uri)).map(link => s.resolveDocumentLink(link))),
		{ documentLinkProvider: {} },
	],
	provideCompletionItems: [{ completionProvider: {} }, s => s.getCompletionItems(uri, position)],
	resolveCompletionItem: [
		{ completionProvider: { resolveProvider: true } },
		async s => {
			const { items } = await s.getCompletionItems(uri, position);
			await Promise.all(items.map(item => s.resolveCompletionItem(item)));
		},
		{ completionProvider: {} },
	],
	provideDocumentColors: [{ colorProvider: true }, s => s.getDocumentColors(uri)],
	provideColorPresentations: [{ colorProvider: true }, s => s.getColorPresentations(uri, color, range)],
	provideFoldingRanges: [{ foldingRangeProvider: true }, s => s.getFoldingRanges(uri)],
	provideSignatureHelp: [{ signatureHelpProvider: {} }, s => s.getSignatureHelp(uri, position)],
	provideRenameRange: [
		{ renameProvider: { prepareProvider: true } },
		s => s.getRenameRange(uri, position),
		{ renameProvider: {} },
	],
	provideRenameEdits: [{ renameProvider: {} }, s => s.getRenameEdits(uri, position, 'b')],
	provideSelectionRanges: [{ selectionRangeProvider: true }, s => s.getSelectionRanges(uri, [position])],
	provideInlayHints: [{ inlayHintProvider: {} }, s => s.getInlayHints(uri, range)],
	resolveInlayHint: [
		{ inlayHintProvider: { resolveProvider: true } },
		async s => await Promise.all((await s.getInlayHints(uri, range))!.map(hint => s.resolveInlayHint(hint))),
		{ inlayHintProvider: {} },
	],
	provideInlineValues: [
		{ inlineValueProvider: true },
		s => s.getInlineValue(uri, range, { frameId: 0, stoppedLocation: range }),
	],
	provideCallHierarchyItems: [{ callHierarchyProvider: true }, s => s.getCallHierarchyItems(uri, position)],
	provideCallHierarchyIncomingCalls: [
		{ callHierarchyProvider: true },
		async s => {
			const items = await s.getCallHierarchyItems(uri, position);
			await Promise.all(items!.map(item => s.getCallHierarchyIncomingCalls(item, token)));
		},
	],
	provideCallHierarchyOutgoingCalls: [
		{ callHierarchyProvider: true },
		async s => {
			const items = await s.getCallHierarchyItems(uri, position);
			await Promise.all(items!.map(item => s.getCallHierarchyOutgoingCalls(item, token)));
		},
	],
	provideTypeHierarchyItems: [{ typeHierarchyProvider: true }, s => s.getTypeHierarchyItems(uri, position)],
	provideTypeHierarchySupertypes: [
		{ typeHierarchyProvider: true },
		async s => {
			const items = await s.getTypeHierarchyItems(uri, position);
			await Promise.all(items!.map(item => s.getTypeHierarchySupertypes(item, token)));
		},
	],
	provideTypeHierarchySubtypes: [
		{ typeHierarchyProvider: true },
		async s => {
			const items = await s.getTypeHierarchyItems(uri, position);
			await Promise.all(items!.map(item => s.getTypeHierarchySubtypes(item, token)));
		},
	],
	provideDocumentSemanticTokens: [
		{ semanticTokensProvider: { legend: { tokenTypes: [], tokenModifiers: [] } } },
		s => s.getSemanticTokens(uri, undefined, { tokenTypes: [], tokenModifiers: [] }),
	],
	provideWorkspaceSymbols: [{ workspaceSymbolProvider: {} }, s => s.getWorkspaceSymbols('')],
	resolveWorkspaceSymbol: [
		{ workspaceSymbolProvider: { resolveProvider: true } },
		async s => {
			const symbols = await s.getWorkspaceSymbols('');
			await Promise.all(symbols.map(symbol => s.resolveWorkspaceSymbol(symbol)));
		},
		{ workspaceSymbolProvider: {} },
	],
	provideDiagnostics: [{ diagnosticProvider }, s => s.getDiagnostics(uri)],
	provideWorkspaceDiagnostics: [
		{ diagnosticProvider: { ...diagnosticProvider, workspaceDiagnostics: true } },
		s => s.getWorkspaceDiagnostics(),
		{ diagnosticProvider },
	],
	provideMoniker: [{ monikerProvider: true }, s => s.getMoniker(uri, position)],
	provideAutoInsertSnippet: [
		{ autoInsertionProvider: { triggerCharacters: [] } },
		s => s.getAutoInsertSnippet(uri, position, { rangeOffset: 0, rangeLength: 0, text: '' }),
	],
	provideFileRenameEdits: [{ fileRenameEditsProvider: true }, s => s.getFileRenameEdits(uri, uri)],
	provideDocumentDropEdits: [
		{ documentDropEditsProvider: true },
		s => s.getDocumentDropEdits(uri, position, new Map()),
	],
	executeCommand: [
		{ executeCommandProvider: { commands: ['test'] } },
		s => s.executeCommand('test', []),
		{ executeCommandProvider: { commands: ['other'] } },
	],
};

/** What the requests above need to go on with. The others are asked without an answer, so that all plugins get their turn. */
const answers: { [K in FeatureFunction]?: (plugin: string) => unknown } = {
	provideCodeLenses: () => [{ range }],
	provideCodeActions: title => [{ title }],
	provideDocumentLinks: () => [{ range }],
	provideCompletionItems: label => ({ isIncomplete: false, items: [{ label }] }),
	provideInlayHints: label => [{ position, label }],
	provideCallHierarchyItems: name => [{ name, kind: 1, uri: 'file:///b.test', range, selectionRange: range }],
	provideCallHierarchyIncomingCalls: () => [],
	provideCallHierarchyOutgoingCalls: () => [],
	provideTypeHierarchyItems: name => [{ name, kind: 1, uri: 'file:///b.test', range, selectionRange: range }],
	provideTypeHierarchySupertypes: () => [],
	provideTypeHierarchySubtypes: () => [],
	provideWorkspaceSymbols: name => [{ name, kind: 1, location: { uri: 'file:///b.test', range } }],
};

/** The names of the plugins whose `name` function was called. Each plugin has every function, whatever it declares. */
async function getAsked(name: FeatureFunction, plugins: Record<string, Capabilities>) {
	const asked: string[] = [];
	const host = createHost({
		createVirtualCode: (_fileName, text) => ({
			embeddedCodes: [{
				id: 'code',
				languageId: 'generated',
				text,
				mappings: [{
					virtualStart: 0,
					virtualEnd: text.length,
					originalStart: 0,
					originalEnd: text.length,
					kind: SpanMapKind.Verbatim,
				}],
			}],
		}),
	});
	host.set(uri, 'text');
	const service = createLanguageService(
		host,
		Object.entries(plugins).map(([plugin, capabilities]) => ({
			name: plugin,
			capabilities,
			create: () => ({
				// the completion of another plugin does not keep this one from being asked
				isAdditionalCompletion: true,
				...Object.fromEntries(
					Object.keys(features).map(key => [key, (item: unknown) => {
						if (key === name) {
							asked.push(plugin);
						}
						return key.startsWith('resolve') ? item : answers[key as FeatureFunction]?.(plugin);
					}]),
				),
			}),
		})),
		{ workspaceFolders: [] },
	);
	// once is enough
	service.context.disabledEmbeddedDocumentUris.add(uri.toString());
	await features[name][1](service);
	return asked;
}

describe('a plugin that has a function', () => {
	it.each(Object.keys(features) as FeatureFunction[])('is asked for %s only if it declares it', async name => {
		const [declared, , notEnough = {}] = features[name];
		expect(await getAsked(name, { silent: notEnough, declaring: declared })).toEqual(['declaring']);
	});
});
