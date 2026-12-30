import {
	isDefinitionEnabled,
	isImplementationEnabled,
	isTypeDefinitionEnabled,
	type ScriptInput,
	type SourceScript,
} from '@volar/language-core';
import type * as ts from 'typescript';
import type * as vscode from 'vscode-languageserver-protocol';
import { TextDocument } from 'vscode-languageserver-textdocument';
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
import type {
	LanguageServiceContext,
	LanguageServiceEnvironment,
	LanguageServicePlugin,
	ProjectContext,
} from './types';
import { NoneCancellationToken } from './utils/cancellation';
import { createDocumentsOfEarlierVersion, getEmbeddedDocumentOf, toEmbeddedDocument } from './utils/embeddedDocument';
import { createUriMap, type UriMap } from './utils/uriMap';

export type LanguageService = ReturnType<typeof createLanguageServiceBase>;

export const embeddedContentScheme = 'volar-embedded-content';

/**
 * `getScript` is what `createScriptReader` returns. A host with one of its own takes `version` too, if it uses `forVersion`.
 */
export function createLanguageService(
	getScript: (uri: URI, version?: Pick<ScriptInput, 'snapshot' | 'languageId'>) => SourceScript<URI> | undefined,
	plugins: LanguageServicePlugin[],
	env: LanguageServiceEnvironment,
	project: ProjectContext,
) {
	const documentVersions = createUriMap<number>();
	const snapshot2Doc = new WeakMap<ts.IScriptSnapshot, UriMap<TextDocument>>();
	const context: LanguageServiceContext = {
		getScript: uri => getScript(uri),
		getEmbeddedDocument: document => findEmbeddedDocument(context, document),
		project,
		getLanguageService: () => langaugeService,
		documents: {
			get(uri, languageId, snapshot) {
				if (!snapshot2Doc.has(snapshot)) {
					snapshot2Doc.set(snapshot, createUriMap());
				}
				const map = snapshot2Doc.get(snapshot)!;
				if (!map.has(uri)) {
					const version = documentVersions.get(uri) ?? 0;
					documentVersions.set(uri, version + 1);
					map.set(
						uri,
						TextDocument.create(
							uri.toString(),
							languageId,
							version,
							snapshot.getText(0, snapshot.getLength()),
						),
					);
				}
				return map.get(uri)!;
			},
		},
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
		commands: {
			rename: {
				create(uri, position) {
					if (hasEditorCommand('editor.action.rename')) {
						return { title: '', command: 'editor.action.rename', arguments: [uri, position] };
					}
				},
			},
			showReferences: {
				create(uri, position, locations) {
					const title = locations.length === 1 ? '1 reference' : `${locations.length} references`;
					return hasEditorCommand('editor.action.showReferences')
						? { title, command: 'editor.action.showReferences', arguments: [uri, position, locations] }
						: { title, command: '' };
				},
			},
		},
		disabledEmbeddedDocumentUris: createUriMap(),
		disabledServicePlugins: new WeakSet(),
		decodeEmbeddedDocumentUri,
		encodeEmbeddedDocumentUri,
	};
	for (const plugin of plugins) {
		context.plugins.push([plugin, plugin.create(context)]);
	}
	const langaugeService = createLanguageServiceBase(plugins, context, getScript);
	return langaugeService;

	function hasEditorCommand(command: string): boolean {
		return env.clientCapabilities?.experimental?.commands?.commands?.includes(command) ?? false;
	}
}

function findEmbeddedDocument(
	context: LanguageServiceContext,
	document: Parameters<LanguageServiceContext['getEmbeddedDocument']>[0],
) {
	if (!URI.isUri(document)) {
		return getEmbeddedDocumentOf(document);
	}
	const decoded = decodeEmbeddedDocumentUri(document);
	const script = decoded && context.getScript(decoded[0]);
	const code = decoded && script?.generated?.embeddedCodes.get(decoded[1]);
	return script && code && toEmbeddedDocument(context, script, code);
}

export function decodeEmbeddedDocumentUri(maybeEmbeddedContentUri: URI): [
	documentUri: URI,
	embeddedCodeId: string,
] | undefined {
	if (maybeEmbeddedContentUri.scheme === embeddedContentScheme) {
		const embeddedCodeId = decodeURIComponent(maybeEmbeddedContentUri.authority);
		const documentUri = decodeURIComponent(maybeEmbeddedContentUri.path.substring(1));
		return [
			URI.parse(documentUri),
			embeddedCodeId,
		];
	}
}

export function encodeEmbeddedDocumentUri(documentUri: URI, embeddedContentId: string): URI {
	return URI.from({
		scheme: embeddedContentScheme,
		// The authority of a URI has no case, and its text is in lower case: capitals are escaped, as other characters are.
		authority: encodeURIComponent(embeddedContentId)
			.replace(/%..|[A-Z]/g, text => text.length === 1 ? `%${text.charCodeAt(0).toString(16)}` : text),
		path: '/' + encodeURIComponent(documentUri.toString()),
	});
}

function createLanguageServiceBase(
	plugins: LanguageServicePlugin[],
	context: LanguageServiceContext,
	getScript: Parameters<typeof createLanguageService>[0],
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
			for (const plugin of context.plugins) {
				if (context.disabledServicePlugins.has(plugin[1])) {
					continue;
				}
				if (!plugin[1].executeCommand || !plugin[0].capabilities.executeCommandProvider?.commands.includes(command)) {
					continue;
				}
				return plugin[1].executeCommand(command, args, token);
			}
		},

		...createDocumentRequests(context, completionState, diagnosticsState),
		/**
		 * The requests about `uri`, answered for the text that it had in `version`, as if it was not edited since. A server calls
		 * this if an edit came between a request and its answer: a position is in the text that the editor had when it asked, and
		 * the editor puts the places of the answer into that text.
		 *
		 * It is for that request only: a request to resolve an item of the answer goes to the language service.
		 */
		forVersion(uri: URI, version: Pick<ScriptInput, 'snapshot' | 'languageId'>) {
			const versions = createUriMap<typeof version>().set(uri, version);
			return createDocumentRequests(
				{
					...context,
					getScript: uri => getScript(uri, versions.get(uri)),
					documents: createDocumentsOfEarlierVersion(context),
				},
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
		getDeclaration: perRequest(context => definition.register(context, 'provideDeclaration', isDefinitionEnabled)),
		getDefinition: perRequest(context => definition.register(context, 'provideDefinition', isDefinitionEnabled)),
		getTypeDefinition: perRequest(context =>
			definition.register(context, 'provideTypeDefinition', isTypeDefinitionEnabled)
		),
		getImplementations: perRequest(context =>
			definition.register(context, 'provideImplementation', isImplementationEnabled)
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
 * A request reads a file once, however long it waits for the plugins: they answer for the version they were given, which can
 * only be mapped back through the code of that version.
 */
function createRequestContext(context: LanguageServiceContext) {
	const read = createUriMap<SourceScript<URI>>();
	const getScript = (uri: URI) => {
		let script = read.get(uri);
		if (!script) {
			script = context.getScript(uri);
			if (script) {
				read.set(uri, script);
			}
		}
		return script;
	};
	const requestContext: LanguageServiceContext = {
		...context,
		getScript,
		getEmbeddedDocument: document => findEmbeddedDocument(requestContext, document),
	};
	return requestContext;
}
