import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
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
import { createUriMap } from './utils/uriMap';

export type LanguageService = ReturnType<typeof createLanguageServiceBase>;

export function createLanguageService(
	host: LanguageServiceHost,
	plugins: LanguageServicePlugin[],
	env: LanguageServiceEnvironment,
) {
	const scripts = new WeakMap<HostDocument, SourceScript>();
	const context: LanguageServiceContext = {
		getScript(uri) {
			const document = host.getDocument(uri);
			if (!document) {
				return;
			}
			const script = createSourceScript(
				uri,
				document.languageId,
				document.getText(),
				host.getLanguagePlugin(document),
				scripts.get(document),
			);
			scripts.set(document, script);
			return script;
		},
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
		commands: {
			rename: {
				create(uri, position) {
					return {
						title: '',
						command: 'editor.action.rename',
						arguments: [
							uri,
							position,
						],
					};
				},
				is(command) {
					return command.command === 'editor.action.rename';
				},
			},
			showReferences: {
				create(uri, position, locations) {
					return {
						title: locations.length === 1 ? '1 reference' : `${locations.length} references`,
						command: 'editor.action.showReferences',
						arguments: [
							uri,
							position,
							locations,
						],
					};
				},
				is(command) {
					return command.command === 'editor.action.showReferences';
				},
			},
			setSelection: {
				create(position: vscode.Position) {
					return {
						title: '',
						command: 'setSelection',
						arguments: [{
							selection: {
								selectionStartLineNumber: position.line + 1,
								positionLineNumber: position.line + 1,
								selectionStartColumn: position.character + 1,
								positionColumn: position.character + 1,
							},
						}],
					};
				},
				is(command) {
					return command.command === 'setSelection';
				},
			},
		},
		disabledEmbeddedDocumentUris: new Set(),
		disabledServicePlugins: new WeakSet(),
		decodeEmbeddedDocumentUri,
		encodeEmbeddedDocumentUri,
	};
	for (const plugin of plugins) {
		context.plugins.push([plugin, plugin.create(context)]);
	}
	const langaugeService = createLanguageServiceBase(plugins, context);
	return langaugeService;
}

function createLanguageServiceBase(
	plugins: LanguageServicePlugin[],
	context: LanguageServiceContext,
) {
	const tokenModifiers = plugins.map(plugin => plugin.capabilities.semanticTokensProvider?.legend?.tokenModifiers ?? [])
		.flat();
	const tokenTypes = plugins.map(plugin => plugin.capabilities.semanticTokensProvider?.legend?.tokenTypes ?? []).flat();
	const completionState = completions.createState();
	const diagnosticsState = diagnostics.createState(context);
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

		executeCommand(command: string, args: any[], token = NoneCancellationToken) {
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

		getDocumentFormattingEdits: perRequest(format.register),
		getFoldingRanges: perRequest(foldingRanges.register),
		getSelectionRanges: perRequest(selectionRanges.register),
		getLinkedEditingRanges: perRequest(linkedEditing.register),
		getDocumentSymbols: perRequest(documentSymbols.register),
		getDocumentColors: perRequest(documentColors.register),
		getColorPresentations: perRequest(colorPresentations.register),
		getDiagnostics: perRequest(context => diagnostics.register(context, diagnosticsState)),
		getWorkspaceDiagnostics: perRequest(workspaceDiagnostics.register),
		getReferences: perRequest(references.register),
		getFileReferences: perRequest(fileReferences.register),
		getDeclaration: perRequest(context =>
			definition.register(context, 'provideDeclaration', SpanMapFeature.Definition)
		),
		getDefinition: perRequest(context => definition.register(context, 'provideDefinition', SpanMapFeature.Definition)),
		getTypeDefinition: perRequest(context =>
			definition.register(context, 'provideTypeDefinition', SpanMapFeature.TypeDefinition)
		),
		getImplementations: perRequest(context =>
			definition.register(context, 'provideImplementation', SpanMapFeature.Implementation)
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
		getWorkspaceSymbols: perRequest(workspaceSymbol.register),
		getAutoInsertSnippet: perRequest(autoInsert.register),
		getDocumentDropEdits: perRequest(documentDrop.register),
		getInlayHints: perRequest(inlayHints.register),
		getMoniker: perRequest(moniker.register),
		getInlineValue: perRequest(inlineValue.register),

		resolveCodeAction: perRequest(codeActionResolve.register),
		resolveCompletionItem: perRequest(completionResolve.register),
		resolveCodeLens: perRequest(codeLensResolve.register),
		resolveDocumentLink: perRequest(documentLinkResolve.register),
		resolveInlayHint: perRequest(inlayHintResolve.register),
		resolveWorkspaceSymbol: perRequest(workspaceSymbolResolve.register),

		getCallHierarchyItems: perRequest(context => hierarchy.register(context).getCallHierarchyItems),
		getTypeHierarchyItems: perRequest(context => hierarchy.register(context).getTypeHierarchyItems),
		getCallHierarchyIncomingCalls: perRequest(context => hierarchy.register(context).getCallHierarchyIncomingCalls),
		getCallHierarchyOutgoingCalls: perRequest(context => hierarchy.register(context).getCallHierarchyOutgoingCalls),
		getTypeHierarchySupertypes: perRequest(context => hierarchy.register(context).getTypeHierarchySupertypes),
		getTypeHierarchySubtypes: perRequest(context => hierarchy.register(context).getTypeHierarchySubtypes),

		dispose: () => context.plugins.forEach(plugin => plugin[1].dispose?.()),
		context,
	};

	// A request reads a document once, however long it waits for the plugins: they answer for the version that they were given,
	// which only the code of that version maps back.
	function perRequest<Args extends unknown[], Result>(
		register: (context: LanguageServiceContext) => (...args: Args) => Result,
	) {
		return (...args: Args) => {
			const scripts = createUriMap<SourceScript | undefined>(true);
			const requestContext: LanguageServiceContext = {
				...context,
				getScript(uri) {
					if (!scripts.has(uri)) {
						scripts.set(uri, context.getScript(uri));
					}
					return scripts.get(uri);
				},
				getEmbeddedDocument(document) {
					return findEmbeddedDocument(requestContext, document);
				},
			};
			return register(requestContext)(...args);
		};
	}
}

function findEmbeddedDocument(
	{ getScript }: Pick<LanguageServiceContext, 'getScript'>,
	document: TextDocument | URI,
): EmbeddedDocument | undefined {
	if (!URI.isUri(document)) {
		return getEmbeddedDocumentOf(document);
	}
	const decoded = decodeEmbeddedDocumentUri(document);
	return decoded && getScript(decoded[0])?.generated?.embeddedDocuments.get(decoded[1]);
}
