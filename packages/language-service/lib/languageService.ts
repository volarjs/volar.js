import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import * as autoInsert from './features/provideAutoInsertSnippet';
import * as hierarchy from './features/provideCallHierarchyItems';
import * as codeActions from './features/provideCodeActions';
import * as codeLens from './features/provideCodeLenses';
import * as colorPresentations from './features/provideColorPresentations';
import * as completions from './features/provideCompletionItems';
import * as definition from './features/provideDefinition';
import * as diagnostics from './features/provideDiagnostics';
import * as documentColors from './features/provideDocumentColors';
import * as documentDrop from './features/provideDocumentDropEdits';
import * as format from './features/provideDocumentFormattingEdits';
import * as documentHighlight from './features/provideDocumentHighlights';
import * as documentLink from './features/provideDocumentLinks';
import * as semanticTokens from './features/provideDocumentSemanticTokens';
import * as documentSymbols from './features/provideDocumentSymbols';
import * as fileReferences from './features/provideFileReferences';
import * as fileRename from './features/provideFileRenameEdits';
import * as foldingRanges from './features/provideFoldingRanges';
import * as hover from './features/provideHover';
import * as inlayHints from './features/provideInlayHints';
import * as inlineValue from './features/provideInlineValue';
import * as linkedEditing from './features/provideLinkedEditingRanges';
import * as moniker from './features/provideMoniker';
import * as references from './features/provideReferences';
import * as rename from './features/provideRenameEdits';
import * as renamePrepare from './features/provideRenameRange';
import * as selectionRanges from './features/provideSelectionRanges';
import * as signatureHelp from './features/provideSignatureHelp';
import * as workspaceDiagnostics from './features/provideWorkspaceDiagnostics';
import * as workspaceSymbol from './features/provideWorkspaceSymbols';
import * as codeActionResolve from './features/resolveCodeAction';
import * as codeLensResolve from './features/resolveCodeLens';
import * as completionResolve from './features/resolveCompletionItem';
import * as documentLinkResolve from './features/resolveDocumentLink';
import * as inlayHintResolve from './features/resolveInlayHint';
import * as workspaceSymbolResolve from './features/resolveWorkspaceSymbol';
import { createSourceScript, getEmbeddedDocumentOf } from './sourceScript';
import type {
	EmbeddedDocument,
	HostDocument,
	LanguageServiceContext,
	LanguageServiceEnvironment,
	LanguageServiceHost,
	LanguageServicePlugin,
	SourceScript,
} from './types';
import { NoneCancellationToken } from './utils/cancellation';
import { decodeEmbeddedDocumentUri, encodeEmbeddedDocumentUri } from './utils/embeddedDocumentUri';
import { getPlugins } from './utils/featureWorkers';

export type LanguageService = ReturnType<typeof createLanguageServiceBase>;

export function createLanguageService(
	host: LanguageServiceHost,
	plugins: LanguageServicePlugin[],
	env: LanguageServiceEnvironment,
) {
	const scripts = new WeakMap<HostDocument, SourceScript>();
	const context: LanguageServiceContext = {
		getScript: uri => getScript(uri),
		getEmbeddedDocument(document) {
			return findEmbeddedDocument(context, document);
		},
		getLanguageService: () => langaugeService,
		env,
		inject: (key, ...args) => {
			for (const plugin of context.plugins) {
				if (context.disabledServicePlugins.has(plugin[1])) {
					continue;
				}
				const provide = plugin[1].provide?.[key as any];
				if (provide) {
					return provide(...args as any);
				}
			}
		},
		plugins: [],
		disabledEmbeddedDocumentUris: new Set(),
		disabledServicePlugins: new WeakSet(),
		decodeEmbeddedDocumentUri,
		encodeEmbeddedDocumentUri,
	};
	for (const plugin of plugins) {
		context.plugins.push([plugin, plugin.create(context)]);
	}
	const langaugeService = createLanguageServiceBase(plugins, context, getScript);
	return langaugeService;

	function getScript(uri: URI, version?: HostDocument) {
		const current = host.getDocument(uri);
		if (!current) {
			return;
		}
		const last = scripts.get(current);
		if (!version) {
			const script = createScript(uri, current, last);
			scripts.set(current, script);
			return script;
		}
		// The current version was not generated yet: it is made with the last one, which this is now. Once it was, an earlier version
		// takes neither its place nor its documents, but one with the same text is the same.
		const known = scripts.get(version);
		const isNext = !known && !isVersionOf(last, current);
		const script = createScript(
			uri,
			version,
			known ?? (isNext || isVersionOf(last, version) ? last : undefined),
		);
		scripts.set(version, script);
		if (isNext) {
			scripts.set(current, script);
		}
		return script;
	}

	function createScript(uri: URI, document: HostDocument, old: SourceScript | undefined) {
		return createSourceScript(uri, document.languageId, document.getText(), host.getLanguagePlugin(document), old);
	}
}

function isVersionOf(script: SourceScript | undefined, document: HostDocument) {
	return script?.document.languageId === document.languageId && script.document.getText() === document.getText();
}

function createLanguageServiceBase(
	plugins: LanguageServicePlugin[],
	context: LanguageServiceContext,
	getScript: (uri: URI, version?: HostDocument) => SourceScript | undefined,
) {
	const tokenModifiers = plugins.map(plugin => plugin.capabilities.semanticTokensProvider?.legend?.tokenModifiers ?? [])
		.flat();
	const tokenTypes = plugins.map(plugin => plugin.capabilities.semanticTokensProvider?.legend?.tokenTypes ?? []).flat();
	const completionState = completions.createState();
	const diagnosticsState = diagnostics.createState();
	context.env.onDidChangeConfiguration?.(diagnosticsState.clear);
	const perRequest = createRequestFactory(context);
	const createContext = () => createRequestContext(context);
	return {
		semanticTokenLegend: {
			tokenModifiers: [...new Set(tokenModifiers)],
			tokenTypes: [...new Set(tokenTypes)],
		},
		commands: plugins.map(plugin => plugin.capabilities.executeCommandProvider?.commands ?? []).flat(),
		triggerCharacters: plugins.map(plugin => plugin.capabilities.completionProvider?.triggerCharacters ?? []).flat(),
		autoFormatTriggerCharacters: plugins.map(plugin =>
			plugin.capabilities.documentOnTypeFormattingProvider?.triggerCharacters ?? []
		).flat(),
		signatureHelpTriggerCharacters: plugins.map(plugin =>
			plugin.capabilities.signatureHelpProvider?.triggerCharacters ?? []
		).flat(),
		signatureHelpRetriggerCharacters: plugins.map(plugin =>
			plugin.capabilities.signatureHelpProvider?.retriggerCharacters ?? []
		).flat(),

		executeCommand(command: string, args: any[], token: vscode.CancellationToken = NoneCancellationToken) {
			const plugins = getPlugins(
				context,
				capabilities => capabilities.executeCommandProvider?.commands.includes(command),
			);
			for (const plugin of plugins) {
				if (plugin[1].executeCommand) {
					return plugin[1].executeCommand(command, args, token);
				}
			}
		},

		...createDocumentRequests(context, completionState, diagnosticsState),
		/**
		 * The requests about `uri`, answered for `version`, the text that it had when they were sent, as if it was not edited since. A
		 * server calls this if an edit came between a request and its answer: a position is in the text that the editor had when it
		 * asked, and the editor puts the places of the answer into that text.
		 *
		 * `version` never changes, unlike the document of the host. It is for these requests only: a request to resolve an item of an
		 * answer goes to the language service.
		 */
		forVersion(uri: URI, version: HostDocument) {
			const key = uri.toString();
			return createDocumentRequests(
				{ ...context, getScript: uri => getScript(uri, uri.toString() === key ? version : undefined) },
				completionState,
				diagnostics.createState(),
			);
		},
		getWorkspaceDiagnostics: workspaceDiagnostics.register(createContext),
		getWorkspaceSymbols: workspaceSymbol.register(createContext),

		resolveCodeAction: perRequest(codeActionResolve.register),
		resolveCompletionItem: perRequest(completionResolve.register),
		resolveCodeLens: perRequest(codeLensResolve.register),
		resolveDocumentLink: perRequest(documentLinkResolve.register),
		resolveInlayHint: perRequest(inlayHintResolve.register),
		resolveWorkspaceSymbol: perRequest(workspaceSymbolResolve.register),

		getCallHierarchyIncomingCalls: perRequest(context => hierarchy.register(context).getCallHierarchyIncomingCalls),
		getCallHierarchyOutgoingCalls: perRequest(context => hierarchy.register(context).getCallHierarchyOutgoingCalls),
		getTypeHierarchySupertypes: perRequest(context => hierarchy.register(context).getTypeHierarchySupertypes),
		getTypeHierarchySubtypes: perRequest(context => hierarchy.register(context).getTypeHierarchySubtypes),

		dispose: () => context.plugins.forEach(plugin => plugin[1].dispose?.()),
		context,
	};
}

/** Those that are about one document, whose text can have changed since the client asked. */
function createDocumentRequests(
	context: LanguageServiceContext,
	completionState: ReturnType<typeof completions.createState>,
	diagnosticsState: ReturnType<typeof diagnostics.createState>,
) {
	const perRequest = createRequestFactory(context);
	return {
		getDocumentFormattingEdits: perRequest(format.register),
		getFoldingRanges: perRequest(foldingRanges.register),
		getSelectionRanges: perRequest(selectionRanges.register),
		getLinkedEditingRanges: perRequest(linkedEditing.register),
		getDocumentSymbols: perRequest(documentSymbols.register),
		getDocumentColors: perRequest(documentColors.register),
		getColorPresentations: perRequest(colorPresentations.register),
		getDiagnostics: perRequest(context => diagnostics.register(context, diagnosticsState)),
		getReferences: perRequest(references.register),
		getFileReferences: perRequest(fileReferences.register),
		getDeclaration: perRequest(context =>
			definition.register(context, 'declarationProvider', 'provideDeclaration', SpanMapFeature.Definition)
		),
		getDefinition: perRequest(context =>
			definition.register(context, 'definitionProvider', 'provideDefinition', SpanMapFeature.Definition)
		),
		getTypeDefinition: perRequest(context =>
			definition.register(context, 'typeDefinitionProvider', 'provideTypeDefinition', SpanMapFeature.TypeDefinition)
		),
		getImplementations: perRequest(context =>
			definition.register(context, 'implementationProvider', 'provideImplementation', SpanMapFeature.Implementation)
		),
		getRenameRange: perRequest(renamePrepare.register),
		getRenameEdits: perRequest(rename.register),
		getFileRenameEdits: perRequest(fileRename.register),
		getSemanticTokens: perRequest(semanticTokens.register),
		getHover: perRequest(hover.register),
		getCompletionItems: perRequest(context => completions.register(context, completionState)),
		getCodeActions: perRequest(codeActions.register),
		getSignatureHelp: perRequest(signatureHelp.register),
		getCodeLenses: perRequest(codeLens.register),
		getDocumentHighlights: perRequest(documentHighlight.register),
		getDocumentLinks: perRequest(documentLink.register),
		getAutoInsertSnippet: perRequest(autoInsert.register),
		getDocumentDropEdits: perRequest(documentDrop.register),
		getInlayHints: perRequest(inlayHints.register),
		getMoniker: perRequest(moniker.register),
		getInlineValue: perRequest(inlineValue.register),
		getCallHierarchyItems: perRequest(context => hierarchy.register(context).getCallHierarchyItems),
		getTypeHierarchyItems: perRequest(context => hierarchy.register(context).getTypeHierarchyItems),
	};
}

function createRequestFactory(context: LanguageServiceContext) {
	return <Args extends unknown[], Result>(
		register: (context: LanguageServiceContext) => (...args: Args) => Result,
	) =>
	(...args: Args) => register(createRequestContext(context))(...args);
}

/**
 * A request reads a document once, however long it waits for the plugins: they answer for the version that they were given,
 * which only the code of that version maps back.
 */
function createRequestContext(context: LanguageServiceContext) {
	const scripts = new Map<string, SourceScript | undefined>();
	const requestContext: LanguageServiceContext = {
		...context,
		getScript(uri) {
			const key = uri.toString();
			if (!scripts.has(key)) {
				scripts.set(key, context.getScript(uri));
			}
			return scripts.get(key);
		},
		getEmbeddedDocument(document) {
			return findEmbeddedDocument(requestContext, document);
		},
	};
	return requestContext;
}

function findEmbeddedDocument(
	{ getScript }: Pick<LanguageServiceContext, 'getScript'>,
	document: Parameters<LanguageServiceContext['getEmbeddedDocument']>[0],
): EmbeddedDocument | undefined {
	if (!URI.isUri(document)) {
		return getEmbeddedDocumentOf(document);
	}
	const [uri, id] = decodeEmbeddedDocumentUri(document) ?? [document];
	return getScript(uri)?.documents.get(id);
}
