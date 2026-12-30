import type { GeneratedCode, LanguagePlugin, Mapper, VirtualCode } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import type { LanguageService } from './languageService';

export type * from 'vscode-languageserver-protocol';
// the protocol has a deprecated type of this name, without the methods that were added since
export type { TextDocument } from 'vscode-languageserver-textdocument';

export interface LanguageServiceEnvironment {
	workspaceFolders: URI[];
	locale?: string;
	/**
	 * What the editor can do. The commands that it has for a server, which the protocol has no place for, are in
	 * `experimental.commands.commands`, where rust-analyzer looks for them too.
	 */
	clientCapabilities?: vscode.ClientCapabilities;
	fs?: FileSystem;
	console?: Console;
	getConfiguration?<T>(section: string, scopeUri?: string): Promise<T | undefined>;
	onDidChangeConfiguration?(cb: (params: vscode.DidChangeConfigurationParams) => void): vscode.Disposable;
	onDidChangeWatchedFiles?(cb: (params: vscode.DidChangeWatchedFilesParams) => void): vscode.Disposable;
}

export interface FileSystem {
	stat(uri: URI): ProviderResult<FileStat | undefined>;
	readDirectory(uri: URI): ProviderResult<[string, FileType][]>;
	readFile(uri: URI, encoding?: string): ProviderResult<string | undefined>;
}

export interface FileStat {
	type: FileType;
	ctime: number;
	mtime: number;
	size: number;
}

export enum FileType {
	Unknown = 0,
	File = 1,
	Directory = 2,
	SymbolicLink = 64,
}

/** A document as a host has it: a `TextDocument` is one. It may change in place. */
export type HostDocument = Pick<TextDocument, 'uri' | 'languageId' | 'getText'>;

/** What a language service reads of its host, which owns the documents. */
export interface LanguageServiceHost {
	/**
	 * The document that is open under `uri`, the same object as long as it is open: the language service keeps the last version of a
	 * document with it, and drops that when the host drops the document.
	 */
	getDocument(uri: URI): HostDocument | undefined;
	/** The plugin that generates code from `document`; none if the service plugins read the document itself. */
	getLanguagePlugin(document: HostDocument): LanguagePlugin | undefined;
}

/** One version of a document of the host, with what is generated from it. It never changes: another version is another object. */
export interface SourceScript {
	readonly uri: URI;
	/** The document in this version. It is the same object in a later version that has the same text and language. */
	readonly document: TextDocument;
	readonly generated?: {
		readonly languagePlugin: LanguagePlugin;
		readonly root: GeneratedCode;
	};
	/**
	 * What the service plugins are asked about: all codes that are generated, by the ID of the code and each behind those embedded
	 * in it, and at the end the file itself, by `undefined`.
	 */
	readonly documents: ReadonlyMap<string | undefined, EmbeddedDocument>;
}

/** A document that is generated from another one, `source`, or is that one, and the map between the two. */
export interface MappedDocument {
	readonly source: TextDocument;
	readonly document: TextDocument;
	readonly map: Mapper;
}

/** A document of a script that the service plugins are asked about. */
export interface EmbeddedDocument extends MappedDocument {
	readonly script: SourceScript;
	/** The code that a language plugin generated from the script; none if this is the file itself. */
	readonly code: VirtualCode | undefined;
}

export interface LanguageServiceContext {
	/** The version that the document `uri` of the host has now. A request reads it once, so an edit does not change it for that. */
	getScript(uri: URI): SourceScript | undefined;
	/**
	 * What belongs to a document that the service plugins are asked about. For the `TextDocument` that a plugin was given, it has the
	 * code that this document shows, also after an edit; for a URI, as in the data of an item to resolve, it is that of the version
	 * now.
	 *
	 * Two versions of a file share the document of a code whose text did not change. When a plugin is asked about it, it leads to the
	 * version of that request, but while the plugin waits, another request can be for the other version: call this before that.
	 * Undefined for a `TextDocument` that a plugin, or the service behind it, makes itself, also with the URI of one that it was
	 * given.
	 */
	getEmbeddedDocument(document: Pick<TextDocument, 'uri' | 'getText'> | URI): EmbeddedDocument | undefined;
	getLanguageService(): LanguageService;
	env: LanguageServiceEnvironment;
	inject<Provide = any, K extends keyof Provide = keyof Provide>(
		key: K,
		...args: Provide[K] extends (...args: any) => any ? Parameters<Provide[K]> : never
	): ReturnType<Provide[K] extends (...args: any) => any ? Provide[K] : never> | undefined;
	plugins: [LanguageServicePlugin, LanguageServicePluginInstance][];
	/** The URIs of the documents that no service plugin is asked about. */
	disabledEmbeddedDocumentUris: Set<string>;
	disabledServicePlugins: WeakSet<LanguageServicePluginInstance>;
	decodeEmbeddedDocumentUri(maybeEmbeddedUri: URI): [
		documentUri: URI,
		embeddedCodeId: string,
	] | undefined;
	encodeEmbeddedDocumentUri(uri: URI, embeddedCodeId: string): URI;
}

export type ProviderResult<T> = T | Thenable<T>;
export type NullableProviderResult<T> = ProviderResult<T | undefined | null>;
export type SemanticToken = [
	line: number,
	character: number,
	length: number,
	tokenTypes: number,
	tokenModifiers: number,
];

export interface LanguageServicePlugin<P = any> {
	name?: string;
	/** The features that a server announces and asks this plugin for. A function for a feature that is not here is not called. */
	capabilities: {
		executeCommandProvider?: {
			commands: string[];
		};
		selectionRangeProvider?: boolean;
		foldingRangeProvider?: boolean;
		linkedEditingRangeProvider?: boolean;
		colorProvider?: boolean;
		documentSymbolProvider?: boolean;
		documentFormattingProvider?: boolean;
		referencesProvider?: boolean;
		implementationProvider?: boolean;
		declarationProvider?: boolean;
		definitionProvider?: boolean;
		typeDefinitionProvider?: boolean;
		callHierarchyProvider?: boolean;
		typeHierarchyProvider?: boolean;
		hoverProvider?: boolean;
		documentHighlightProvider?: boolean;
		monikerProvider?: boolean;
		inlineValueProvider?: boolean;
		workspaceSymbolProvider?: {
			resolveProvider?: boolean;
		};
		renameProvider?: {
			prepareProvider?: boolean;
		};
		signatureHelpProvider?: {
			triggerCharacters?: string[];
			retriggerCharacters?: string[];
		};
		completionProvider?: {
			resolveProvider?: boolean;
			triggerCharacters?: string[];
		};
		autoInsertionProvider?: {
			triggerCharacters: string[];
			configurationSections?: string[];
		};
		documentOnTypeFormattingProvider?: {
			triggerCharacters: string[];
		};
		documentLinkProvider?: {
			resolveProvider?: boolean;
		};
		codeLensProvider?: {
			resolveProvider?: boolean;
		};
		inlayHintProvider?: {
			resolveProvider?: boolean;
		};
		semanticTokensProvider?: {
			legend: vscode.SemanticTokensLegend;
		};
		codeActionProvider?: {
			codeActionKinds?: string[];
			resolveProvider?: boolean;
		};
		diagnosticProvider?: {
			interFileDependencies: boolean;
			workspaceDiagnostics: boolean;
		};
		fileReferencesProvider?: boolean;
		fileRenameEditsProvider?: boolean;
		documentDropEditsProvider?: boolean;
	};
	create(context: LanguageServiceContext): LanguageServicePluginInstance<P>;
}

export interface EmbeddedCodeFormattingOptions {
	level: number;
	initialIndentLevel: number;
}

/**
 * Whether `error` is what a plugin throws that cannot answer about `document` any more, because the file was edited since the request:
 * an error with the `code` that LSP has for `ContentModified`. The request ends with it. An empty answer would say that there is
 * nothing to report.
 */
export function isContentModified(error: unknown) {
	return (error as { code?: unknown } | undefined)?.code
		=== -32801 satisfies typeof vscode.LSPErrorCodes.ContentModified;
}

export interface LanguageServicePluginInstance<P = any> {
	provide?: P;
	executeCommand?(command: string, args: any[], token: vscode.CancellationToken): ProviderResult<any>;
	provideHover?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.Hover>;
	provideDocumentSymbols?(
		document: TextDocument,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.DocumentSymbol[]>;
	provideDocumentHighlights?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.DocumentHighlight[]>;
	provideLinkedEditingRanges?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.LinkedEditingRanges>;
	provideDeclaration?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.DeclarationLink[]>;
	provideDefinition?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.LocationLink[]>;
	provideTypeDefinition?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.LocationLink[]>;
	provideImplementation?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.LocationLink[]>;
	provideCodeLenses?(
		document: TextDocument,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.CodeLens[]>;
	provideCodeActions?(
		document: TextDocument,
		range: vscode.Range,
		context: vscode.CodeActionContext,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.CodeAction[]>;
	provideDocumentFormattingEdits?(
		document: TextDocument,
		range: vscode.Range,
		options: vscode.FormattingOptions,
		/** None if `document` is the file itself. */
		embeddedCodeContext: EmbeddedCodeFormattingOptions | undefined,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.TextEdit[]>;
	provideOnTypeFormattingEdits?(
		document: TextDocument,
		position: vscode.Position,
		key: string,
		options: vscode.FormattingOptions,
		/** None if `document` is the file itself. */
		embeddedCodeContext: EmbeddedCodeFormattingOptions | undefined,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.TextEdit[]>;
	provideDocumentLinks?(
		document: TextDocument,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.DocumentLink[]>;
	provideCompletionItems?(
		document: TextDocument,
		position: vscode.Position,
		context: vscode.CompletionContext,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.CompletionList>;
	provideDocumentColors?(
		document: TextDocument,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.ColorInformation[]>;
	provideColorPresentations?(
		document: TextDocument,
		color: vscode.Color,
		range: vscode.Range,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.ColorPresentation[]>;
	provideFoldingRanges?(
		document: TextDocument,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.FoldingRange[]>;
	provideSignatureHelp?(
		document: TextDocument,
		position: vscode.Position,
		context: vscode.SignatureHelpContext,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.SignatureHelp>;
	provideRenameRange?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.Range | { range: vscode.Range; placeholder: string } | { message: string }>;
	provideRenameEdits?(
		document: TextDocument,
		position: vscode.Position,
		newName: string,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.WorkspaceEdit>;
	provideReferences?(
		document: TextDocument,
		position: vscode.Position,
		context: vscode.ReferenceContext,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.Location[]>;
	provideSelectionRanges?(
		document: TextDocument,
		positions: vscode.Position[],
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.SelectionRange[]>;
	provideInlayHints?(
		document: TextDocument,
		range: vscode.Range,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.InlayHint[]>;
	provideInlineValues?(
		document: TextDocument,
		range: vscode.Range,
		context: vscode.InlineValueContext,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.InlineValue[]>;
	provideCallHierarchyItems?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.CallHierarchyItem[]>;
	provideCallHierarchyIncomingCalls?(
		item: vscode.CallHierarchyItem,
		token: vscode.CancellationToken,
	): ProviderResult<vscode.CallHierarchyIncomingCall[]>;
	provideCallHierarchyOutgoingCalls?(
		item: vscode.CallHierarchyItem,
		token: vscode.CancellationToken,
	): ProviderResult<vscode.CallHierarchyOutgoingCall[]>;
	provideTypeHierarchyItems?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.TypeHierarchyItem[]>;
	provideTypeHierarchySupertypes?(
		item: vscode.TypeHierarchyItem,
		token: vscode.CancellationToken,
	): ProviderResult<vscode.TypeHierarchyItem[]>;
	provideTypeHierarchySubtypes?(
		item: vscode.TypeHierarchyItem,
		token: vscode.CancellationToken,
	): ProviderResult<vscode.TypeHierarchyItem[]>;
	provideDocumentSemanticTokens?(
		document: TextDocument,
		range: vscode.Range,
		legend: vscode.SemanticTokensLegend,
		token: vscode.CancellationToken,
	): NullableProviderResult<SemanticToken[]>;
	/**
	 * The places are in the texts that the files have when the answer is there. A plugin that waited since it read a file sees whether
	 * `getEmbeddedDocument` gives another document for it now: then it reads that one, or throws what `isContentModified` describes.
	 */
	provideWorkspaceSymbols?(
		query: string,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.WorkspaceSymbol[]>;
	provideDiagnostics?(
		document: TextDocument,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.Diagnostic[]>;
	/** The places are in the texts that the files have when the answer is there, as for `provideWorkspaceSymbols`. */
	provideWorkspaceDiagnostics?(
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.WorkspaceFullDocumentDiagnosticReport[]>;
	provideMoniker?(
		document: TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.Moniker[]>;
	provideFileReferences?(
		document: TextDocument,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.Location[]>; // volar specific
	provideReferencesCodeLensRanges?(
		document: TextDocument,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.Range[]>; // volar specific
	provideAutoInsertSnippet?(
		document: TextDocument,
		position: vscode.Position,
		lastChange: { rangeOffset: number; rangeLength: number; text: string },
		token: vscode.CancellationToken,
	): NullableProviderResult<string>; // volar specific
	provideFileRenameEdits?(
		oldUri: URI,
		newUri: URI,
		token: vscode.CancellationToken,
	): NullableProviderResult<vscode.WorkspaceEdit>; // volar specific
	provideDocumentDropEdits?(
		document: TextDocument,
		position: vscode.Position,
		dataTransfer: Map<string, DataTransferItem>,
		token: vscode.CancellationToken,
	): NullableProviderResult<DocumentDropEdit>; // volar specific
	resolveCodeLens?(codeLens: vscode.CodeLens, token: vscode.CancellationToken): ProviderResult<vscode.CodeLens>;
	resolveCodeAction?(codeAction: vscode.CodeAction, token: vscode.CancellationToken): ProviderResult<vscode.CodeAction>;
	resolveCompletionItem?(
		item: vscode.CompletionItem,
		token: vscode.CancellationToken,
	): ProviderResult<vscode.CompletionItem>;
	resolveDocumentLink?(link: vscode.DocumentLink, token: vscode.CancellationToken): ProviderResult<vscode.DocumentLink>;
	resolveInlayHint?(inlayHint: vscode.InlayHint, token: vscode.CancellationToken): ProviderResult<vscode.InlayHint>;
	/** `symbol` has its place in the source file. A new one can be in a generated document, as for `provideWorkspaceSymbols`. */
	resolveWorkspaceSymbol?(
		symbol: vscode.WorkspaceSymbol,
		token: vscode.CancellationToken,
	): ProviderResult<vscode.WorkspaceSymbol>;
	/** Called of a plugin with `documentFormattingProvider`, also for on-type formatting. */
	resolveEmbeddedCodeFormattingOptions?(
		sourceScript: SourceScript,
		embeddedCode: VirtualCode,
		options: EmbeddedCodeFormattingOptions,
		token: vscode.CancellationToken,
	): NullableProviderResult<EmbeddedCodeFormattingOptions>; // volar specific
	transformCompletionItem?(item: vscode.CompletionItem): vscode.CompletionItem | undefined; // volar specific
	transformCodeAction?(item: vscode.CodeAction): vscode.CodeAction | undefined; // volar specific
	dispose?(): void;
}

export interface DocumentDropEdit {
	insertText: string;
	insertTextFormat: vscode.InsertTextFormat;
	additionalEdit?: vscode.WorkspaceEdit;
	createDataTransferFile?: (vscode.CreateFile & { contentsMimeType: string })[];
}

export interface DataTransferItem {
	value: any;
	asString(): Thenable<string>;
	asFile(): DataTransferFile | undefined;
}

export interface DataTransferFile {
	name: string;
	uri?: string;
	data(): Thenable<Uint8Array>;
}
