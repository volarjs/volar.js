import {
	type DataTransferItem,
	decodeEmbeddedDocumentUri,
	type HostDocument,
	isContentModified,
	type LanguageService,
	mergeWorkspaceEdits,
} from '@volar/language-service';
import * as vscode from 'vscode-languageserver';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import {
	AutoInsertRequest,
	DocumentDrop_DataTransferItemAsStringRequest,
	DocumentDrop_DataTransferItemFileDataRequest,
	DocumentDropRequest,
	FindFileReferenceRequest,
} from '../../protocol';
import type { LanguageServerProject, LanguageServerState } from '../types.js';
import { getLanguageService } from '../utils/getLanguageService';

const reportedCapabilities = new Set<string>();

export function register(
	server: LanguageServerState,
	documents: ReturnType<typeof import('./textDocuments')['register']>,
	configurations: ReturnType<typeof import('./configurations')['register']>,
) {
	configurations.onDidChange(() => requestRefresh(false));

	/** Of a document that a request came for since its last edit. */
	const versions = new WeakMap<TextDocument, HostDocument>();
	documents.onDidChangeContent(({ document }) => versions.delete(document));

	// Diagnostics support
	let refreshReq = 0;
	let updateDiagnosticsBatchReq = 0;
	/** The URIs of the documents whose diagnostics are not sent yet, in the order of their turns. */
	let pendingDiagnostics = new Set<string>();

	const refreshHandlers: ((clearDiagnostics: boolean) => void)[] = [];

	server.onInitialize(serverCapabilities => {
		let lastCompleteUri: string;
		let lastCompleteLs: LanguageService | undefined;
		let lastCodeLensLs: LanguageService | undefined;
		let lastCodeActionLs: LanguageService | undefined;
		let lastCallHierarchyLs: LanguageService | undefined;
		let lastTypeHierarchyLs: LanguageService | undefined;
		let lastDocumentLinkLs: LanguageService | undefined;
		let lastInlayHintLs: LanguageService | undefined;
		let languageServiceToId = new WeakMap<LanguageService, number>();
		let currentLanguageServiceId = 0;

		const languageServiceById = new Map<number, WeakRef<LanguageService>>();
		const { languageServicePlugins, project, initializeParams } = server;

		if (languageServicePlugins.some(({ capabilities }) => capabilities.selectionRangeProvider)) {
			serverCapabilities.selectionRangeProvider = true;
			server.connection.onSelectionRanges(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getSelectionRanges(uri, params.positions, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.foldingRangeProvider)) {
			serverCapabilities.foldingRangeProvider = true;
			server.connection.onFoldingRanges(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getFoldingRanges(uri, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.linkedEditingRangeProvider)) {
			serverCapabilities.linkedEditingRangeProvider = true;
			server.connection.languages.onLinkedEditingRange(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getLinkedEditingRanges(uri, params.position, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.colorProvider)) {
			serverCapabilities.colorProvider = true;
			server.connection.onDocumentColor(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getDocumentColors(uri, token);
				}) ?? [];
			});
			server.connection.onColorPresentation(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getColorPresentations(uri, params.color, params.range, token);
				}) ?? [];
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.documentSymbolProvider)) {
			serverCapabilities.documentSymbolProvider = true;
			server.connection.onDocumentSymbol(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getDocumentSymbols(uri, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.documentFormattingProvider)) {
			serverCapabilities.documentFormattingProvider = true;
			serverCapabilities.documentRangeFormattingProvider = true;
			server.connection.onDocumentFormatting(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getDocumentFormattingEdits(uri, params.options, undefined, undefined, token);
				});
			});
			server.connection.onDocumentRangeFormatting(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getDocumentFormattingEdits(uri, params.options, params.range, undefined, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.referencesProvider)) {
			serverCapabilities.referencesProvider = true;
			server.connection.onReferences(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getReferences(uri, params.position, { includeDeclaration: true }, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.implementationProvider)) {
			serverCapabilities.implementationProvider = true;
			server.connection.onImplementation(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, async languageService => {
					const definitions = await languageService.getImplementations(uri, params.position, token);
					return handleDefinitions(initializeParams, 'implementation', definitions ?? []);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.declarationProvider)) {
			serverCapabilities.declarationProvider = true;
			server.connection.onDeclaration(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, async languageService => {
					const definitions = await languageService.getDeclaration(uri, params.position, token);
					return handleDefinitions(initializeParams, 'declaration', definitions ?? []);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.definitionProvider)) {
			serverCapabilities.definitionProvider = true;
			server.connection.onDefinition(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, async languageService => {
					const definitions = await languageService.getDefinition(uri, params.position, token);
					return handleDefinitions(initializeParams, 'definition', definitions ?? []);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.typeDefinitionProvider)) {
			serverCapabilities.typeDefinitionProvider = true;
			server.connection.onTypeDefinition(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, async languageService => {
					const definitions = await languageService.getTypeDefinition(uri, params.position, token);
					return handleDefinitions(initializeParams, 'typeDefinition', definitions ?? []);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.callHierarchyProvider)) {
			serverCapabilities.callHierarchyProvider = true;
			server.connection.languages.callHierarchy.onPrepare(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, (languageService, latest) => {
					lastCallHierarchyLs = latest;
					return languageService.getCallHierarchyItems(uri, params.position, token);
				}) ?? [];
			});
			server.connection.languages.callHierarchy.onIncomingCalls(async (params, token) => {
				return await answer(() => lastCallHierarchyLs?.getCallHierarchyIncomingCalls(params.item, token)) ?? [];
			});
			server.connection.languages.callHierarchy.onOutgoingCalls(async (params, token) => {
				return await answer(() => lastCallHierarchyLs?.getCallHierarchyOutgoingCalls(params.item, token)) ?? [];
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.typeHierarchyProvider)) {
			serverCapabilities.typeHierarchyProvider = true;
			server.connection.languages.typeHierarchy.onPrepare(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, (languageService, latest) => {
					lastTypeHierarchyLs = latest;
					return languageService.getTypeHierarchyItems(uri, params.position, token);
				}) ?? [];
			});
			server.connection.languages.typeHierarchy.onSupertypes(async (params, token) => {
				return await answer(() => lastTypeHierarchyLs?.getTypeHierarchySupertypes(params.item, token)) ?? [];
			});
			server.connection.languages.typeHierarchy.onSubtypes(async (params, token) => {
				return await answer(() => lastTypeHierarchyLs?.getTypeHierarchySubtypes(params.item, token)) ?? [];
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.hoverProvider)) {
			serverCapabilities.hoverProvider = true;
			server.connection.onHover(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getHover(uri, params.position, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.documentHighlightProvider)) {
			serverCapabilities.documentHighlightProvider = true;
			server.connection.onDocumentHighlight(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getDocumentHighlights(uri, params.position, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.workspaceSymbolProvider)) {
			serverCapabilities.workspaceSymbolProvider = {};
			server.connection.onWorkspaceSymbol(async (params, token) => {
				let languageServices = await project.getExistingLanguageServices();
				if (!languageServices.length) {
					for (const document of documents.all()) {
						await getLanguageService(server.connection, project, URI.parse(document.uri));
					}
					languageServices = await project.getExistingLanguageServices();
				}
				const symbols: vscode.WorkspaceSymbol[] = [];
				for (const languageService of languageServices) {
					if (token.isCancellationRequested) {
						return;
					}
					let languageServiceId = languageServiceToId.get(languageService);
					if (languageServiceId === undefined) {
						languageServiceId = currentLanguageServiceId;
						languageServiceToId.set(languageService, languageServiceId);
						languageServiceById.set(languageServiceId, new WeakRef(languageService));
					}
					const languageServiceResult = await languageService.getWorkspaceSymbols(params.query, token);
					for (const symbol of languageServiceResult) {
						symbol.data = {
							languageServiceId,
							originalData: symbol.data,
						};
					}
					symbols.push(...await languageService.getWorkspaceSymbols(params.query, token));
				}
				return symbols;
			});
			if (languageServicePlugins.some(({ capabilities }) => capabilities.workspaceSymbolProvider?.resolveProvider)) {
				serverCapabilities.workspaceSymbolProvider.resolveProvider = true;
				server.connection.onWorkspaceSymbolResolve(async (symbol, token) => {
					const languageServiceId = symbol.data?.languageServiceId;
					const languageService = languageServiceById.get(languageServiceId)?.deref();
					if (!languageService) {
						return symbol;
					}
					symbol.data = symbol.data?.originalData;
					return await languageService.resolveWorkspaceSymbol?.(symbol, token);
				});
			}
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.renameProvider)) {
			serverCapabilities.renameProvider = {};
			server.connection.onRenameRequest(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getRenameEdits(uri, params.position, params.newName, token);
				});
			});
			if (languageServicePlugins.some(({ capabilities }) => capabilities.renameProvider?.prepareProvider)) {
				serverCapabilities.renameProvider.prepareProvider = true;
				server.connection.onPrepareRename(async (params, token) => {
					const uri = URI.parse(params.textDocument.uri);
					return await worker(uri, token, async languageService => {
						const result = await languageService.getRenameRange(uri, params.position, token);
						if (result && 'message' in result) {
							return new vscode.ResponseError(0, result.message);
						}
						return result;
					});
				});
			}
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.documentLinkProvider)) {
			serverCapabilities.documentLinkProvider = {};
			server.connection.onDocumentLinks(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, (languageService, latest) => {
					lastDocumentLinkLs = latest;
					return languageService.getDocumentLinks(uri, token);
				});
			});
			if (languageServicePlugins.some(({ capabilities }) => capabilities.documentLinkProvider?.resolveProvider)) {
				serverCapabilities.documentLinkProvider.resolveProvider = true;
				server.connection.onDocumentLinkResolve(async (link, token) => {
					return await answer(() => lastDocumentLinkLs?.resolveDocumentLink(link, token));
				});
			}
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.codeLensProvider)) {
			serverCapabilities.codeLensProvider = {};
			server.connection.onCodeLens(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, (languageService, latest) => {
					lastCodeLensLs = latest;
					return languageService.getCodeLenses(uri, token);
				});
			});
			if (languageServicePlugins.some(({ capabilities }) => capabilities.codeLensProvider?.resolveProvider)) {
				serverCapabilities.codeLensProvider.resolveProvider = true;
				server.connection.onCodeLensResolve(async (codeLens, token) => {
					return await answer(() => lastCodeLensLs?.resolveCodeLens(codeLens, token)) ?? codeLens;
				});
			}
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.inlayHintProvider)) {
			serverCapabilities.inlayHintProvider = {};
			server.connection.languages.inlayHint.on(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, (languageService, latest) => {
					lastInlayHintLs = latest;
					return languageService.getInlayHints(uri, params.range, token);
				});
			});
			if (languageServicePlugins.some(({ capabilities }) => capabilities.inlayHintProvider?.resolveProvider)) {
				serverCapabilities.inlayHintProvider.resolveProvider = true;
				server.connection.languages.inlayHint.resolve(async (hint, token) => {
					return await answer(() => lastInlayHintLs?.resolveInlayHint(hint, token)) ?? hint;
				});
			}

			refreshHandlers.push(() => {
				if (initializeParams.capabilities.workspace?.inlayHint?.refreshSupport) {
					server.connection.languages.inlayHint.refresh();
				}
				else {
					wranCapabilitiesNotSupported('workspace.inlayHint.refreshSupport');
				}
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.signatureHelpProvider)) {
			serverCapabilities.signatureHelpProvider = {
				triggerCharacters: [
					...new Set(
						languageServicePlugins.map(({ capabilities }) =>
							capabilities.signatureHelpProvider?.triggerCharacters ?? []
						).flat(),
					),
				],
				retriggerCharacters: [
					...new Set(
						languageServicePlugins.map(({ capabilities }) =>
							capabilities.signatureHelpProvider?.retriggerCharacters ?? []
						).flat(),
					),
				],
			};
			server.connection.onSignatureHelp(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getSignatureHelp(uri, params.position, params.context, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.completionProvider)) {
			serverCapabilities.completionProvider = {
				triggerCharacters: [
					...new Set(
						languageServicePlugins.map(({ capabilities }) => capabilities.completionProvider?.triggerCharacters ?? [])
							.flat(),
					),
				],
			};
			server.connection.onCompletion(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, async (languageService, latest) => {
					lastCompleteUri = params.textDocument.uri;
					lastCompleteLs = latest;
					const list = await languageService.getCompletionItems(
						uri,
						params.position,
						params.context,
						token,
					);
					list.items = list.items.map(item => handleCompletionItem(initializeParams, item));
					return list;
				});
			});
			if (languageServicePlugins.some(({ capabilities }) => capabilities.completionProvider?.resolveProvider)) {
				serverCapabilities.completionProvider.resolveProvider = true;
				server.connection.onCompletionResolve(async (item, token) => {
					const languageService = lastCompleteLs;
					if (lastCompleteUri && languageService) {
						item = await answer(() => languageService.resolveCompletionItem(item, token));
						item = handleCompletionItem(initializeParams, item);
					}
					return item;
				});
			}
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.semanticTokensProvider)) {
			serverCapabilities.semanticTokensProvider = {
				full: true,
				range: true,
				legend: {
					tokenTypes: [
						...new Set(
							languageServicePlugins.map(({ capabilities }) =>
								capabilities.semanticTokensProvider?.legend?.tokenTypes ?? []
							).flat(),
						),
					],
					tokenModifiers: [
						...new Set(
							languageServicePlugins.map(({ capabilities }) =>
								capabilities.semanticTokensProvider?.legend?.tokenModifiers ?? []
							).flat(),
						),
					],
				},
			};
			server.connection.languages.semanticTokens.on(async (params, token, _, resultProgress) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, async languageService => {
					return await languageService?.getSemanticTokens(
						uri,
						undefined,
						serverCapabilities.semanticTokensProvider!.legend,
						tokens => resultProgress?.report(tokens),
						token,
					);
				}) ?? { data: [] };
			});
			server.connection.languages.semanticTokens.onRange(async (params, token, _, resultProgress) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, async languageService => {
					return await languageService?.getSemanticTokens(
						uri,
						params.range,
						serverCapabilities.semanticTokensProvider!.legend,
						tokens => resultProgress?.report(tokens),
						token,
					);
				}) ?? { data: [] };
			});

			refreshHandlers.push(() => {
				if (initializeParams.capabilities.workspace?.semanticTokens?.refreshSupport) {
					server.connection.languages.semanticTokens.refresh();
				}
				else {
					wranCapabilitiesNotSupported('workspace.semanticTokens.refreshSupport');
				}
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.codeActionProvider)) {
			serverCapabilities.codeActionProvider = {
				codeActionKinds: languageServicePlugins.some(({ capabilities }) =>
						capabilities.codeActionProvider?.codeActionKinds
					)
					? [
						...new Set(
							languageServicePlugins.map(({ capabilities }) => capabilities.codeActionProvider?.codeActionKinds ?? [])
								.flat(),
						),
					]
					: undefined,
			};
			server.connection.onCodeAction(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, async (languageService, latest) => {
					lastCodeActionLs = latest;
					let codeActions = await languageService.getCodeActions(uri, params.range, params.context, token) ?? [];
					if (
						!initializeParams.capabilities.textDocument?.codeAction?.disabledSupport
						&& codeActions.some(codeAction => !codeAction.disabled)
					) {
						codeActions = codeActions.filter(codeAction => !codeAction.disabled);
						wranCapabilitiesNotSupported('textDocument.codeAction.disabledSupport');
					}
					return codeActions;
				});
			});
			if (languageServicePlugins.some(({ capabilities }) => capabilities.codeActionProvider?.resolveProvider)) {
				serverCapabilities.codeActionProvider.resolveProvider = true;
				server.connection.onCodeActionResolve(async (codeAction, token) => {
					return await answer(() => lastCodeActionLs?.resolveCodeAction(codeAction, token)) ?? codeAction;
				});
			}
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.documentOnTypeFormattingProvider)) {
			serverCapabilities.documentOnTypeFormattingProvider = {
				firstTriggerCharacter: [
					...new Set(
						languageServicePlugins.map(({ capabilities }) =>
							capabilities.documentOnTypeFormattingProvider?.triggerCharacters ?? []
						).flat(),
					),
				][0],
				moreTriggerCharacter: [
					...new Set(
						languageServicePlugins.map(({ capabilities }) =>
							capabilities.documentOnTypeFormattingProvider?.triggerCharacters ?? []
						).flat(),
					),
				].slice(1),
			};
			server.connection.onDocumentOnTypeFormatting(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getDocumentFormattingEdits(uri, params.options, undefined, params, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.executeCommandProvider)) {
			serverCapabilities.executeCommandProvider = {
				commands: [
					...new Set(
						languageServicePlugins.map(({ capabilities }) => capabilities.executeCommandProvider?.commands ?? [])
							.flat(),
					),
				],
			};
			server.connection.onExecuteCommand(async (params, token) => {
				let languageServices = await project.getExistingLanguageServices();
				if (!languageServices.length) {
					for (const document of documents.all()) {
						await getLanguageService(server.connection, project, URI.parse(document.uri));
					}
					languageServices = await project.getExistingLanguageServices();
				}
				for (const languageService of languageServices) {
					if (languageService.executeCommand && languageService.commands.includes(params.command)) {
						try {
							return await languageService.executeCommand(params.command, params.arguments ?? [], token);
						}
						catch {}
					}
				}
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.monikerProvider)) {
			serverCapabilities.monikerProvider = true;
			server.connection.languages.moniker.on(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getMoniker(uri, params.position, token);
				}) ?? null;
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.inlineValueProvider)) {
			serverCapabilities.inlineValueProvider = true;
			server.connection.languages.inlineValue.on(async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getInlineValue(uri, params.range, params.context, token);
				});
			});
			refreshHandlers.push(() => {
				if (initializeParams.capabilities.workspace?.inlineValue?.refreshSupport) {
					server.connection.languages.inlineValue.refresh();
				}
				else {
					wranCapabilitiesNotSupported('workspace.inlineValue.refreshSupport');
				}
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.autoInsertionProvider)) {
			const triggerCharacterToConfigurationSections = new Map<string, Set<string>>();
			const tryAdd = (char: string, section?: string) => {
				let sectionSet = triggerCharacterToConfigurationSections.get(char);
				if (!sectionSet) {
					triggerCharacterToConfigurationSections.set(char, sectionSet = new Set());
				}
				if (section) {
					sectionSet.add(section);
				}
			};
			for (const { capabilities } of languageServicePlugins) {
				if (capabilities.autoInsertionProvider) {
					const { triggerCharacters, configurationSections } = capabilities.autoInsertionProvider;
					if (configurationSections) {
						if (configurationSections.length !== triggerCharacters.length) {
							throw new Error('configurationSections.length !== triggerCharacters.length');
						}
						for (let i = 0; i < configurationSections.length; i++) {
							tryAdd(triggerCharacters[i], configurationSections[i]);
						}
					}
					else {
						for (const char of triggerCharacters) {
							tryAdd(char);
						}
					}
				}
			}
			serverCapabilities.experimental ??= {};
			serverCapabilities.experimental.autoInsertionProvider = {
				triggerCharacters: [],
				configurationSections: [],
			};
			for (const [char, sections] of triggerCharacterToConfigurationSections) {
				if (sections.size) {
					serverCapabilities.experimental.autoInsertionProvider.triggerCharacters.push(char);
					serverCapabilities.experimental.autoInsertionProvider.configurationSections!.push([...sections]);
				}
				else {
					serverCapabilities.experimental.autoInsertionProvider.triggerCharacters.push(char);
					serverCapabilities.experimental.autoInsertionProvider.configurationSections!.push(null);
				}
			}
			server.connection.onRequest(AutoInsertRequest.type, async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getAutoInsertSnippet(uri, params.selection, params.change, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.fileRenameEditsProvider)) {
			serverCapabilities.experimental ??= {};
			serverCapabilities.experimental.fileRenameEditsProvider = true;
			server.connection.workspace.onWillRenameFiles(async (params, token) => {
				const _edits = await Promise.all(params.files.map(async file => {
					const oldUri = URI.parse(file.oldUri);
					const newUri = URI.parse(file.newUri);
					return await worker(oldUri, token, languageService => {
						return languageService.getFileRenameEdits(oldUri, newUri, token) ?? null;
					}) ?? null;
				}));
				const edits = _edits.filter((edit): edit is NonNullable<typeof edit> => !!edit);
				if (edits.length) {
					mergeWorkspaceEdits(edits[0], ...edits.slice(1));
					return edits[0];
				}
				return null;
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.fileReferencesProvider)) {
			serverCapabilities.experimental ??= {};
			serverCapabilities.experimental.fileReferencesProvider = true;
			server.connection.onRequest(FindFileReferenceRequest.type, async (params, token) => {
				const uri = URI.parse(params.textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getFileReferences(uri, token);
				});
			});
		}

		if (languageServicePlugins.some(({ capabilities }) => capabilities.documentDropEditsProvider)) {
			serverCapabilities.experimental ??= {};
			serverCapabilities.experimental.documentDropEditsProvider = true;
			server.connection.onRequest(DocumentDropRequest.type, async ({ textDocument, position, dataTransfer }, token) => {
				const dataTransferMap = new Map<string, DataTransferItem>();

				for (const item of dataTransfer) {
					dataTransferMap.set(item.mimeType, {
						value: item.value,
						asString() {
							return server.connection.sendRequest(DocumentDrop_DataTransferItemAsStringRequest.type, {
								mimeType: item.mimeType,
							});
						},
						asFile() {
							if (item.file) {
								return {
									name: item.file.name,
									uri: item.file.uri,
									data() {
										return server.connection.sendRequest(DocumentDrop_DataTransferItemFileDataRequest.type, {
											mimeType: item.mimeType,
										});
									},
								};
							}
						},
					});
				}

				const uri = URI.parse(textDocument.uri);
				return await worker(uri, token, languageService => {
					return languageService.getDocumentDropEdits(uri, position, dataTransferMap, token);
				});
			});
		}

		// Diagnostic support
		const supportsDiagnosticPull = !!initializeParams.capabilities.workspace?.diagnostics;
		const diagnosticProvider = languageServicePlugins.some(({ capabilities }) => !!capabilities.diagnosticProvider);
		const interFileDependencies = languageServicePlugins.some(({ capabilities }) =>
			capabilities.diagnosticProvider?.interFileDependencies
		);
		const workspaceDiagnostics = languageServicePlugins.some(({ capabilities }) =>
			capabilities.diagnosticProvider?.workspaceDiagnostics
		);

		if (diagnosticProvider) {
			if (supportsDiagnosticPull && !interFileDependencies) {
				serverCapabilities.diagnosticProvider = {
					// Unreliable, see https://github.com/microsoft/vscode-languageserver-node/issues/848#issuecomment-2189521060
					interFileDependencies: false,
					workspaceDiagnostics,
				};

				refreshHandlers.push(() => {
					if (initializeParams.capabilities.workspace?.diagnostics?.refreshSupport) {
						server.connection.languages.diagnostics.refresh();
					}
					else {
						wranCapabilitiesNotSupported('workspace.diagnostics.refreshSupport');
					}
				});
			}
			else {
				documents.onDidChangeContent(({ document }) => {
					const changedDocument = documents.get(URI.parse(document.uri));
					if (!changedDocument) {
						return;
					}
					if (interFileDependencies) {
						const remainingDocuments = [...documents.all()].filter(doc => doc !== changedDocument);
						updateDiagnosticsBatch(project, [changedDocument, ...remainingDocuments]);
					}
					else {
						updateDiagnosticsBatch(project, [changedDocument]);
					}
				});
				documents.onDidClose(({ document }) => {
					pendingDiagnostics.delete(document.uri);
					server.connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
				});

				refreshHandlers.push(async clearDiagnostics => {
					if (clearDiagnostics) {
						for (const document of documents.all()) {
							server.connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
						}
					}
					await updateDiagnosticsBatch(project, [...documents.all()]);
				});
			}
			server.connection.languages.diagnostics.on(
				async (params, token, _workDoneProgressReporter, resultProgressReporter) => {
					const uri = URI.parse(params.textDocument.uri);
					const result = await worker(uri, token, languageService => {
						return languageService.getDiagnostics(
							uri,
							errors => {
								// resultProgressReporter is undefined in vscode
								resultProgressReporter?.report({
									relatedDocuments: {
										[params.textDocument.uri]: {
											kind: vscode.DocumentDiagnosticReportKind.Full,
											items: errors,
										},
									},
								});
							},
							token,
						);
					}).catch(askForDiagnosticsAgain);
					return {
						kind: vscode.DocumentDiagnosticReportKind.Full,
						items: result ?? [],
					};
				},
			);
		}

		if (workspaceDiagnostics) {
			server.connection.languages.diagnostics.onWorkspace(async (_params, token) => {
				let languageServices = await project.getExistingLanguageServices();
				if (!languageServices.length) {
					for (const document of documents.all()) {
						await getLanguageService(server.connection, project, URI.parse(document.uri));
					}
					languageServices = await project.getExistingLanguageServices();
				}
				const items: vscode.WorkspaceDocumentDiagnosticReport[] = [];
				for (const languageService of languageServices) {
					if (token.isCancellationRequested) {
						break;
					}
					const result = await languageService.getWorkspaceDiagnostics(token).catch(askForDiagnosticsAgain);
					items.push(...result);
				}
				return { items };
			});
		}
	});

	return {
		requestRefresh,
		/** Nothing that waits for its time runs from then on. */
		cancelPending() {
			refreshReq++;
			updateDiagnosticsBatchReq++;
		},
	};

	async function requestRefresh(clearDiagnostics: boolean) {
		const req = ++refreshReq;
		const delay = 250;
		await sleep(delay);
		if (req !== refreshReq) {
			return;
		}
		for (const handler of refreshHandlers) {
			handler(clearDiagnostics);
		}
	}

	/** Cancels the batch before, and takes its remaining documents after `first`. */
	async function updateDiagnosticsBatch(project: LanguageServerProject, first: { uri: string }[]) {
		const batch = pendingDiagnostics = new Set([...first.map(({ uri }) => uri), ...pendingDiagnostics]);
		const req = ++updateDiagnosticsBatchReq;
		const delay = 250;
		const token: vscode.CancellationToken = {
			get isCancellationRequested() {
				return req !== updateDiagnosticsBatchReq;
			},
			onCancellationRequested: vscode.Event.None,
		};
		for (const uri of batch) {
			await sleep(delay);
			if (token.isCancellationRequested) {
				break;
			}
			const document = documents.get(URI.parse(uri));
			// closed while it was the next
			if (!document) {
				continue;
			}
			try {
				await updateDiagnostics(project, URI.parse(uri), document.version, token);
			}
			catch (error) {
				// nobody awaits the batch, and an unhandled rejection would end the server
				if (!isContentModified(error)) {
					server.connection.console.error(
						`Failed to update the diagnostics of ${uri}: ${
							error instanceof Error ? error.stack ?? error.message : String(error)
						}`,
					);
				}
			}
			if (token.isCancellationRequested) {
				break;
			}
			batch.delete(uri);
		}
	}

	async function updateDiagnostics(
		project: LanguageServerProject,
		uri: URI,
		version: number,
		batchToken: vscode.CancellationToken,
	) {
		const languageService = await getLanguageService(server.connection, project, uri);
		if (!languageService) {
			return;
		}
		const token: vscode.CancellationToken = {
			// The diagnostics of a file that is closed meanwhile are cleared, and must stay so.
			get isCancellationRequested() {
				return batchToken.isCancellationRequested || !documents.get(uri);
			},
			onCancellationRequested: vscode.Event.None,
		};
		const publish = (diagnostics: vscode.Diagnostic[]) => {
			if (!token.isCancellationRequested) {
				server.connection.sendDiagnostics({ uri: uri.toString(), diagnostics, version });
			}
		};
		publish(await languageService.getDiagnostics(uri, publish, token));
	}

	/** The document as it is now: the same object until the client edits it. */
	function getVersion(uri: URI) {
		const document = documents.get(uri);
		if (!document) {
			return;
		}
		let version = versions.get(document);
		if (!version) {
			const { uri, languageId } = document;
			const text = document.getText();
			versions.set(document, version = { uri, languageId, getText: () => text });
		}
		return version;
	}

	/**
	 * The result of `cb` in a later macrotask, so that a cancellation that is on its way arrives before.
	 *
	 * An edit can arrive before too, but the request is about the text before it: `cb` asks the first language service about
	 * the document, which has that text. `latest` is for the requests that follow, as those to resolve an item.
	 */
	async function worker<T>(
		uri: URI,
		token: vscode.CancellationToken,
		cb: (languageService: ReturnType<LanguageService['forVersion']>, latest: LanguageService) => T,
	) {
		const source = decodeEmbeddedDocumentUri(uri)?.[0] ?? uri;
		const version = getVersion(source);
		await new Promise<void>(resolve => server.env.timer.setImmediate(resolve));
		if (token.isCancellationRequested) {
			return;
		}
		const languageService = await getLanguageService(server.connection, server.project, source);
		if (!languageService || token.isCancellationRequested) {
			return;
		}
		const isEdited = version && getVersion(source) !== version;
		const result = await answer(() =>
			cb(isEdited ? languageService.forVersion(source, version) : languageService, languageService)
		);
		if (token.isCancellationRequested) {
			return;
		}
		return result;
	}

	/** The result of `cb`. A plugin that cannot answer any more because of an edit ends the request, as LSP has it for that. */
	async function answer<T>(cb: () => T) {
		try {
			return await cb();
		}
		catch (error) {
			throw isContentModified(error)
				? new vscode.ResponseError(vscode.LSPErrorCodes.ContentModified, String((error as Error).message))
				: error;
		}
	}

	/** To a request for diagnostics, a client takes `ContentModified` for none. With this error it keeps those it has, and asks again. */
	function askForDiagnosticsAgain(error: unknown): never {
		throw isContentModified(error)
			? new vscode.ResponseError(vscode.LSPErrorCodes.ServerCancelled, String((error as Error).message), {
				retriggerRequest: true,
			})
			: error;
	}

	function handleCompletionItem(initializeParams: vscode.InitializeParams, item: vscode.CompletionItem) {
		const snippetSupport = initializeParams.capabilities.textDocument?.completion?.completionItem?.snippetSupport
			?? false;
		const insertReplaceSupport =
			initializeParams.capabilities.textDocument?.completion?.completionItem?.insertReplaceSupport ?? false;
		if (!snippetSupport && item.insertTextFormat === vscode.InsertTextFormat.Snippet) {
			item.insertTextFormat = vscode.InsertTextFormat.PlainText;
			if (item.insertText) {
				item.insertText = item.insertText.replace(/\$\d+/g, '');
				item.insertText = item.insertText.replace(/\${\d+:([^}]*)}/g, '');
			}
			wranCapabilitiesNotSupported('textDocument.completion.completionItem.snippetSupport');
		}
		if (!insertReplaceSupport && item.textEdit && vscode.InsertReplaceEdit.is(item.textEdit)) {
			item.textEdit = vscode.TextEdit.replace(item.textEdit.insert, item.textEdit.newText);
			wranCapabilitiesNotSupported('textDocument.completion.completionItem.insertReplaceSupport');
		}
		return item;
	}

	function handleDefinitions(
		initializeParams: vscode.InitializeParams,
		type: 'declaration' | 'definition' | 'typeDefinition' | 'implementation',
		items: vscode.LocationLink[],
	) {
		const linkSupport = initializeParams.capabilities.textDocument?.[type]?.linkSupport ?? false;
		if (!linkSupport) {
			wranCapabilitiesNotSupported(`textDocument.${type}.linkSupport`);
			return items.map<vscode.Location>(item => ({
				uri: item.targetUri,
				range: item.targetRange,
			}));
		}
		return items;
	}
}

function wranCapabilitiesNotSupported(path: string) {
	if (reportedCapabilities.has(path)) {
		return;
	}
	reportedCapabilities.add(path);
	console.warn(`${path} is not supported by the client but could be used by the server.`);
}

function sleep(ms: number) {
	return new Promise(resolve => setTimeout(resolve, ms));
}
