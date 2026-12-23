import {
	type CodeInformation,
	type CodeMapping,
	findOverlapCodeRange,
	getLinkedCodeMap,
	getMapper,
	isAutoInsertEnabled,
	isCallHierarchyEnabled,
	isCodeActionsEnabled,
	isCompletionEnabled,
	isDefinitionEnabled,
	isDiagnosticsEnabled,
	isFormattingEnabled,
	isHighlightEnabled,
	isHoverEnabled,
	isImplementationEnabled,
	isInlayHintsEnabled,
	isLinkedEditingEnabled,
	isReferencesEnabled,
	isRenameEnabled,
	isSelectionRangesEnabled,
	isSemanticTokensEnabled,
	isSignatureHelpEnabled,
	isTypeDefinitionEnabled,
} from '@volar/language-core';
import type * as ts from 'typescript';
import type { TypeScriptServiceScript } from '../..';
import { dedupeDocumentSpans, dedupeReferencedSymbols } from './dedupe';
import type { ServiceScriptReader, TargetScript } from './serviceScripts';
import {
	getMappingOffset,
	toCodeOffset,
	toGeneratedOffset,
	toGeneratedOffsets,
	toGeneratedRange,
	toGeneratedRanges,
	toSourceOffset,
	toSourceRanges,
	transformCallHierarchyItem,
	transformDiagnostic,
	transformDocumentSpan,
	transformFileTextChanges,
	transformSpan,
	transformTextChange,
	transformTextSpan,
} from './transform';

const windowsPathReg = /\\/g;

/**
 * Creates and returns a Proxy around the base TypeScript LanguageService.
 *
 * This is used by the Volar TypeScript Plugin (which can be created by `createLanguageServicePlugin`)
 * as an adapter layer between the TypeScript Language Service plugin API
 * (see https://github.com/microsoft/TypeScript/wiki/Writing-a-Language-Service-Plugin)
 * and the scripts of the plugin.
 *
 * Once the `initialize` method is called, the proxy will begin intercepting requests and
 * enhancing the default behavior of the LanguageService with enhancements based on
 * the scripts given by the function that has been passed to `initialize`. Calling it again
 * replaces that function.
 */
export function createProxyLanguageService(languageService: ts.LanguageService) {
	const proxyCache = new Map<string | symbol, Function | undefined>();
	let getProxyMethod: ((target: ts.LanguageService, p: string | symbol) => Function | undefined) | undefined;

	return {
		/** `getPluginDiagnostics` gives the errors that language plugins found in a file. */
		initialize(
			getServiceScript: ServiceScriptReader,
			getPluginDiagnostics: (fileName: string) => ts.DiagnosticWithLocation[] = () => [],
		) {
			proxyCache.clear();
			getProxyMethod = (target, p) => {
				switch (p) {
					case 'getNavigationTree':
						return getNavigationTree(getServiceScript, target[p]);
					case 'getNavigationBarItems':
					case 'getOutliningSpans':
					case 'getSyntacticClassifications':
					case 'getSemanticClassifications':
						return withhold(getServiceScript, target[p] as FileMethod<unknown[]>, () => []);
					case 'getRegionSemanticDiagnostics' as any:
						// What it leaves out is in the errors of the whole file, which tsserver sends next.
						return withhold(getServiceScript, (target as any)[p], () => undefined);
					case 'getFormattingEditsForDocument':
						return getFormattingEditsForDocument(getServiceScript, target[p]);
					case 'getFormattingEditsForRange':
						return getFormattingEditsForRange(getServiceScript, target[p]);
					case 'getFormattingEditsAfterKeystroke':
						return getFormattingEditsAfterKeystroke(getServiceScript, target[p]);
					case 'getEditsForFileRename':
						return getEditsForFileRename(getServiceScript, target[p]);
					case 'getDocCommentTemplateAtPosition':
						return getDocCommentTemplateAtPosition(getServiceScript, target[p]);
					case 'getJsxClosingTagAtPosition':
						return getJsxClosingTagAtPosition(getServiceScript, target[p]);
					case 'isValidBraceCompletionAtPosition':
						return isValidBraceCompletionAtPosition(getServiceScript, target[p]);
					case 'getIndentationAtPosition':
						return getIndentationAtPosition(getServiceScript, target[p]);
					case 'getSmartSelectionRange':
						return getSmartSelectionRange(getServiceScript, target[p]);
					case 'getBraceMatchingAtPosition':
						return getBraceMatchingAtPosition(getServiceScript, target[p]);
					case 'getSpanOfEnclosingComment':
						return getSpanOfEnclosingComment(getServiceScript, target[p]);
					case 'getNameOrDottedNameSpan':
						return getNameOrDottedNameSpan(getServiceScript, target[p]);
					case 'getBreakpointStatementAtPosition':
						return getBreakpointStatementAtPosition(getServiceScript, target[p]);
					case 'getTodoComments':
						return getTodoComments(getServiceScript, target[p]);
					case 'toggleLineComment':
					case 'toggleMultilineComment':
					case 'commentSelection':
					case 'uncommentSelection':
						return editComments(getServiceScript, target[p]);
					case 'toLineColumnOffset':
						return toLineColumnOffset(getServiceScript, target[p]!);
					case 'getLinkedEditingRangeAtPosition':
						return getLinkedEditingRangeAtPosition(getServiceScript, target[p]);
					case 'prepareCallHierarchy':
						return prepareCallHierarchy(getServiceScript, target[p]);
					case 'provideCallHierarchyIncomingCalls':
						return provideCallHierarchyIncomingCalls(getServiceScript, target[p]);
					case 'provideCallHierarchyOutgoingCalls':
						return provideCallHierarchyOutgoingCalls(getServiceScript, target[p]);
					case 'organizeImports':
						return organizeImports(getServiceScript, target[p]);
					case 'getQuickInfoAtPosition':
						return getQuickInfoAtPosition(getServiceScript, target[p]);
					case 'getSignatureHelpItems':
						return getSignatureHelpItems(getServiceScript, target[p]);
					case 'getDocumentHighlights':
						return getDocumentHighlights(getServiceScript, languageService, target[p]);
					case 'getApplicableRefactors':
						return getApplicableRefactors(getServiceScript, target[p]);
					case 'getEditsForRefactor':
						return getEditsForRefactor(getServiceScript, target[p]);
					case 'getMoveToRefactoringFileSuggestions':
						return getMoveToRefactoringFileSuggestions(getServiceScript, target[p]);
					case 'preparePasteEditsForFile':
						return preparePasteEditsForFile(getServiceScript, target[p]);
					case 'getPasteEdits':
						return getPasteEdits(getServiceScript, target[p]);
					case 'mapCode' as any:
						return mapCode(getServiceScript, (target as any)[p]);
					case 'getCombinedCodeFix':
						return getCombinedCodeFix(getServiceScript, target[p]);
					case 'getRenameInfo':
						return getRenameInfo(getServiceScript, target[p]);
					case 'getCodeFixesAtPosition':
						return getCodeFixesAtPosition(getServiceScript, target[p]);
					case 'getEncodedSemanticClassifications':
						return getEncodedClassifications(getServiceScript, target[p]);
					case 'getEncodedSyntacticClassifications':
						return getEncodedClassifications(getServiceScript, target[p]);
					case 'getSyntacticDiagnostics':
						return getSyntacticDiagnostics(getServiceScript, getPluginDiagnostics, languageService, target[p]);
					case 'getSemanticDiagnostics':
						return getSemanticDiagnostics(getServiceScript, languageService, target[p]);
					case 'getSuggestionDiagnostics':
						return getSuggestionDiagnostics(getServiceScript, languageService, target[p]);
					case 'getDefinitionAndBoundSpan':
						return getDefinitionAndBoundSpan(getServiceScript, languageService, target[p]);
					case 'findReferences':
						return findReferences(getServiceScript, languageService, target[p]);
					case 'getDefinitionAtPosition':
						return getDefinitionAtPosition(getServiceScript, languageService, target[p]);
					case 'getTypeDefinitionAtPosition':
						return getTypeDefinitionAtPosition(getServiceScript, languageService, target[p]);
					case 'getImplementationAtPosition':
						return getImplementationAtPosition(getServiceScript, languageService, target[p]);
					case 'findRenameLocations':
						return findRenameLocations(getServiceScript, languageService, target[p]);
					case 'getReferencesAtPosition':
						return getReferencesAtPosition(getServiceScript, languageService, target[p]);
					case 'updateIsDefinitionOfReferencedSymbols' as any:
						return updateIsDefinitionOfReferencedSymbols(getServiceScript, (target as any)[p]);
					case 'getCompletionsAtPosition':
						return getCompletionsAtPosition(getServiceScript, target[p]);
					case 'getCompletionEntryDetails':
						return getCompletionEntryDetails(getServiceScript, target[p]);
					case 'getCompletionEntrySymbol':
						return getCompletionEntrySymbol(getServiceScript, target[p]);
					case 'provideInlayHints':
						return provideInlayHints(getServiceScript, target[p]);
					case 'getFileReferences':
						return getFileReferences(getServiceScript, target[p]);
					case 'getNavigateToItems':
						return getNavigateToItems(getServiceScript, target[p]);
				}
			};
		},
		proxy: new Proxy(languageService, {
			get(target, p, receiver) {
				if (getProxyMethod) {
					if (!proxyCache.has(p)) {
						// Older versions of TypeScript do not have all of them.
						proxyCache.set(p, p in target ? getProxyMethod(target, p) : undefined);
					}
					const proxyMethod = proxyCache.get(p);
					if (proxyMethod) {
						return proxyMethod;
					}
				}
				return Reflect.get(target, p, receiver);
			},
			set(target, p, value, receiver) {
				proxyCache.delete(p);
				return Reflect.set(target, p, value, receiver);
			},
		}),
	};
}

// ignored methods

function getNavigationTree(
	getServiceScript: ServiceScriptReader,
	getNavigationTree: ts.LanguageService['getNavigationTree'],
): ts.LanguageService['getNavigationTree'] {
	return filePath => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript] = getServiceScript(fileName);
		if (serviceScript || targetScript?.associatedOnly) {
			const tree = getNavigationTree(targetScript.id);
			tree.childItems = undefined;
			return tree;
		}
		else {
			return getNavigationTree(fileName);
		}
	};
}
type FileMethod<T> = (fileName: string, ...args: unknown[]) => T;

/** `getAnswer` for a file with generated code: one that says nothing about it. */
function withhold<T>(
	getServiceScript: ServiceScriptReader,
	method: FileMethod<T>,
	getAnswer: () => T,
): FileMethod<T> {
	return (filePath, ...args) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		return getServiceScript(fileName)[1] ? getAnswer() : method(fileName, ...args);
	};
}

// proxy methods

function getFormattingEditsForDocument(
	getServiceScript: ServiceScriptReader,
	getFormattingEditsForDocument: ts.LanguageService['getFormattingEditsForDocument'],
): ts.LanguageService['getFormattingEditsForDocument'] {
	return (filePath, options) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (serviceScript) {
			const map = getMapper(targetScript, serviceScript.code);
			if (!map.mappings.some(mapping => isFormattingEnabled(mapping.data))) {
				return [];
			}
			const edits = getFormattingEditsForDocument(targetScript.id, options);
			return edits
				.map(edit =>
					transformTextChange(sourceScript, serviceScript, targetScript, edit, false, isFormattingEnabled)
						?.[1]
				)
				.filter(edit => !!edit);
		}
		else {
			return getFormattingEditsForDocument(fileName, options);
		}
	};
}
function getFormattingEditsForRange(
	getServiceScript: ServiceScriptReader,
	getFormattingEditsForRange: ts.LanguageService['getFormattingEditsForRange'],
): ts.LanguageService['getFormattingEditsForRange'] {
	return (filePath, start, end, options) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (serviceScript) {
			const generatedRange = toGeneratedRange(
				serviceScript,
				targetScript,
				sourceScript,
				start,
				end,
				isFormattingEnabled,
			);
			if (generatedRange !== undefined) {
				const edits = getFormattingEditsForRange(targetScript.id, generatedRange[0], generatedRange[1], options);
				return edits
					.map(edit =>
						transformTextChange(sourceScript, serviceScript, targetScript, edit, false, isFormattingEnabled)
							?.[1]
					)
					.filter(edit => !!edit);
			}
			return [];
		}
		else {
			return getFormattingEditsForRange(fileName, start, end, options);
		}
	};
}
function getFormattingEditsAfterKeystroke(
	getServiceScript: ServiceScriptReader,
	getFormattingEditsAfterKeystroke: ts.LanguageService['getFormattingEditsAfterKeystroke'],
): ts.LanguageService['getFormattingEditsAfterKeystroke'] {
	return (filePath, position, key, options) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (serviceScript) {
			const generatePosition = toGeneratedOffset(
				serviceScript,
				targetScript,
				sourceScript,
				position,
				isFormattingEnabled,
			);
			if (generatePosition !== undefined) {
				const edits = getFormattingEditsAfterKeystroke(targetScript.id, generatePosition, key, options);
				return edits
					.map(edit =>
						transformTextChange(sourceScript, serviceScript, targetScript, edit, false, isFormattingEnabled)
							?.[1]
					)
					.filter(edit => !!edit);
			}
			return [];
		}
		else {
			return getFormattingEditsAfterKeystroke(fileName, position, key, options);
		}
	};
}
function getEditsForFileRename(
	getServiceScript: ServiceScriptReader,
	getEditsForFileRename: ts.LanguageService['getEditsForFileRename'],
): ts.LanguageService['getEditsForFileRename'] {
	return (oldFilePath, newFilePath, formatOptions, preferences) => {
		const edits = getEditsForFileRename(oldFilePath, newFilePath, formatOptions, preferences);
		return transformFileTextChanges(getServiceScript, edits, false, isRenameEnabled);
	};
}
function getDocCommentTemplateAtPosition(
	getServiceScript: ServiceScriptReader,
	getDocCommentTemplateAtPosition: ts.LanguageService['getDocCommentTemplateAtPosition'],
): ts.LanguageService['getDocCommentTemplateAtPosition'] {
	return (filePath, position, ...rest) =>
		insertionWorker(
			getServiceScript,
			filePath,
			position,
			(fileName, position) => getDocCommentTemplateAtPosition(fileName, position, ...rest),
		);
}
function getJsxClosingTagAtPosition(
	getServiceScript: ServiceScriptReader,
	getJsxClosingTagAtPosition: ts.LanguageService['getJsxClosingTagAtPosition'],
): ts.LanguageService['getJsxClosingTagAtPosition'] {
	return (filePath, position) => insertionWorker(getServiceScript, filePath, position, getJsxClosingTagAtPosition);
}
/** For the text to insert at a position, which has no positions itself. */
function insertionWorker<T>(
	getServiceScript: ServiceScriptReader,
	filePath: string,
	position: number,
	worker: (fileName: string, position: number) => T | undefined,
): T | undefined {
	return rangeWorker(
		getServiceScript,
		filePath,
		position,
		position,
		isAutoInsertEnabled,
		(fileName, position) => worker(fileName, position),
	);
}
/**
 * Asks about a range of a file: that of the generated code, if it has any. There is no answer when the range has no place in
 * it. `toSourceSpan` maps back what the answer has.
 */
function rangeWorker<T>(
	getServiceScript: ServiceScriptReader,
	filePath: string,
	start: number,
	end: number,
	filter: (data: CodeInformation) => boolean,
	worker: (
		fileName: string,
		start: number,
		end: number,
		toSourceSpan: (span: ts.TextSpan, fallbackToAnyMatch: boolean) => ts.TextSpan | undefined,
	) => T | undefined,
): T | undefined {
	const fileName = filePath.replace(windowsPathReg, '/');
	const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
	if (targetScript?.associatedOnly) {
		return;
	}
	if (!serviceScript) {
		return worker(fileName, start, end, span => span);
	}
	const range = toGeneratedRange(serviceScript, targetScript, sourceScript, start, end, filter);
	return range && worker(
		targetScript.id,
		...range,
		(span, fallbackToAnyMatch) =>
			transformTextSpan(sourceScript, serviceScript, targetScript, span, fallbackToAnyMatch, filter)?.[1],
	);
}
function isValidBraceCompletionAtPosition(
	getServiceScript: ServiceScriptReader,
	isValidBraceCompletionAtPosition: ts.LanguageService['isValidBraceCompletionAtPosition'],
): ts.LanguageService['isValidBraceCompletionAtPosition'] {
	return (filePath, position, openingBrace) =>
		insertionWorker(
			getServiceScript,
			filePath,
			position,
			(fileName, position) => isValidBraceCompletionAtPosition(fileName, position, openingBrace),
		) ?? false;
}
function getIndentationAtPosition(
	getServiceScript: ServiceScriptReader,
	getIndentationAtPosition: ts.LanguageService['getIndentationAtPosition'],
): ts.LanguageService['getIndentationAtPosition'] {
	return (filePath, position, options) =>
		rangeWorker(
			getServiceScript,
			filePath,
			position,
			position,
			isFormattingEnabled,
			(fileName, position) => getIndentationAtPosition(fileName, position, options),
		) ?? 0;
}
function getSmartSelectionRange(
	getServiceScript: ServiceScriptReader,
	getSmartSelectionRange: ts.LanguageService['getSmartSelectionRange'],
): ts.LanguageService['getSmartSelectionRange'] {
	return (filePath, position) =>
		rangeWorker(
			getServiceScript,
			filePath,
			position,
			position,
			isSelectionRangesEnabled,
			(fileName, generatedPosition, _end, toSourceSpan) => {
				// VS Code refuses a range that does not contain the one before it. A mapped one may not.
				const spans: ts.TextSpan[] = [{ start: position, length: 0 }];
				let range: ts.SelectionRange | undefined = getSmartSelectionRange(fileName, generatedPosition);
				for (; range; range = range.parent) {
					const span = toSourceSpan(range.textSpan, true);
					const inner = spans[spans.length - 1];
					if (
						span && span.length > inner.length && span.start <= inner.start
						&& span.start + span.length >= inner.start + inner.length
					) {
						spans.push(span);
					}
				}
				return spans.slice(1).reduceRight<ts.SelectionRange | undefined>(
					(parent, textSpan) => ({ textSpan, parent }),
					undefined,
				);
			},
		) ?? { textSpan: { start: position, length: 0 } };
}
function getBraceMatchingAtPosition(
	getServiceScript: ServiceScriptReader,
	getBraceMatchingAtPosition: ts.LanguageService['getBraceMatchingAtPosition'],
): ts.LanguageService['getBraceMatchingAtPosition'] {
	return (filePath, position) =>
		rangeWorker(
			getServiceScript,
			filePath,
			position,
			position,
			isSelectionRangesEnabled,
			(fileName, position, _end, toSourceSpan) => {
				const spans = getBraceMatchingAtPosition(fileName, position).map(span => toSourceSpan(span, false));
				return spans.every(span => !!span) ? spans : undefined;
			},
		) ?? [];
}
function getSpanOfEnclosingComment(
	getServiceScript: ServiceScriptReader,
	getSpanOfEnclosingComment: ts.LanguageService['getSpanOfEnclosingComment'],
): ts.LanguageService['getSpanOfEnclosingComment'] {
	return (filePath, position, onlyMultiLine) =>
		spanWorker(
			getServiceScript,
			filePath,
			position,
			position,
			(fileName, position) => getSpanOfEnclosingComment(fileName, position, onlyMultiLine),
		);
}
function getNameOrDottedNameSpan(
	getServiceScript: ServiceScriptReader,
	getNameOrDottedNameSpan: ts.LanguageService['getNameOrDottedNameSpan'],
): ts.LanguageService['getNameOrDottedNameSpan'] {
	return (filePath, start, end) => spanWorker(getServiceScript, filePath, start, end, getNameOrDottedNameSpan);
}
function getBreakpointStatementAtPosition(
	getServiceScript: ServiceScriptReader,
	getBreakpointStatementAtPosition: ts.LanguageService['getBreakpointStatementAtPosition'],
): ts.LanguageService['getBreakpointStatementAtPosition'] {
	return (filePath, position) =>
		spanWorker(getServiceScript, filePath, position, position, getBreakpointStatementAtPosition);
}
/** For the span around a position. */
function spanWorker(
	getServiceScript: ServiceScriptReader,
	filePath: string,
	start: number,
	end: number,
	worker: (fileName: string, start: number, end: number) => ts.TextSpan | undefined,
) {
	return rangeWorker(
		getServiceScript,
		filePath,
		start,
		end,
		isSelectionRangesEnabled,
		(fileName, start, end, toSourceSpan) => {
			const span = worker(fileName, start, end);
			return span && toSourceSpan(span, true);
		},
	);
}
function getTodoComments(
	getServiceScript: ServiceScriptReader,
	getTodoComments: ts.LanguageService['getTodoComments'],
): ts.LanguageService['getTodoComments'] {
	return (filePath, descriptors) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (!serviceScript) {
			return getTodoComments(fileName, descriptors);
		}
		return getTodoComments(targetScript.id, descriptors)
			.map(comment => {
				const span = transformTextSpan(
					sourceScript,
					serviceScript,
					targetScript,
					{ start: comment.position, length: comment.message.length },
					false,
					isDiagnosticsEnabled,
				)?.[1];
				return span && { ...comment, position: span.start };
			})
			.filter(comment => !!comment);
	};
}
function editComments(
	getServiceScript: ServiceScriptReader,
	editComments: (fileName: string, textRange: ts.TextRange) => ts.TextChange[],
): (fileName: string, textRange: ts.TextRange) => ts.TextChange[] {
	return (filePath, { pos, end }) =>
		rangeWorker(getServiceScript, filePath, pos, end, isCodeActionsEnabled, (fileName, pos, end, toSourceSpan) => {
			const changes = editComments(fileName, { pos, end }).map(({ newText, span }) => {
				const sourceSpan = toSourceSpan(span, false);
				return sourceSpan && { newText, span: sourceSpan };
			});
			return changes.every(change => !!change) ? changes : undefined;
		}) ?? [];
}
function toLineColumnOffset(
	getServiceScript: ServiceScriptReader,
	toLineColumnOffset: NonNullable<ts.LanguageService['toLineColumnOffset']>,
): NonNullable<ts.LanguageService['toLineColumnOffset']> {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const sourceScript = getServiceScript(fileName)[2];
		if (!sourceScript) {
			return toLineColumnOffset(fileName, position);
		}
		const lines = sourceScript.snapshot.getText(0, position).split(/\r\n|[\r\n\u2028\u2029]/);
		return { line: lines.length - 1, character: lines[lines.length - 1].length };
	};
}
function getLinkedEditingRangeAtPosition(
	getServiceScript: ServiceScriptReader,
	getLinkedEditingRangeAtPosition: ts.LanguageService['getLinkedEditingRangeAtPosition'],
): ts.LanguageService['getLinkedEditingRangeAtPosition'] {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return undefined;
		}
		if (serviceScript) {
			const generatePosition = toGeneratedOffset(
				serviceScript,
				targetScript,
				sourceScript,
				position,
				isLinkedEditingEnabled,
			);
			if (generatePosition !== undefined) {
				const info = getLinkedEditingRangeAtPosition(targetScript.id, generatePosition);
				if (info) {
					return {
						ranges: info.ranges
							.map(span =>
								transformTextSpan(
									sourceScript,
									serviceScript,
									targetScript,
									span,
									false,
									isLinkedEditingEnabled,
								)?.[1]
							)
							.filter(span => !!span),
						wordPattern: info.wordPattern,
					};
				}
			}
		}
		else {
			return getLinkedEditingRangeAtPosition(fileName, position);
		}
	};
}
function prepareCallHierarchy(
	getServiceScript: ServiceScriptReader,
	prepareCallHierarchy: ts.LanguageService['prepareCallHierarchy'],
): ts.LanguageService['prepareCallHierarchy'] {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return undefined;
		}
		if (serviceScript) {
			const generatePosition = toGeneratedOffset(
				serviceScript,
				targetScript,
				sourceScript,
				position,
				isCallHierarchyEnabled,
			);
			if (generatePosition !== undefined) {
				const item = prepareCallHierarchy(targetScript.id, generatePosition);
				if (Array.isArray(item)) {
					return item.map(item => transformCallHierarchyItem(getServiceScript, item, true, isCallHierarchyEnabled));
				}
				else if (item) {
					return transformCallHierarchyItem(getServiceScript, item, true, isCallHierarchyEnabled);
				}
			}
		}
		else {
			return prepareCallHierarchy(fileName, position);
		}
	};
}
function provideCallHierarchyIncomingCalls(
	getServiceScript: ServiceScriptReader,
	provideCallHierarchyIncomingCalls: ts.LanguageService['provideCallHierarchyIncomingCalls'],
): ts.LanguageService['provideCallHierarchyIncomingCalls'] {
	return (filePath, position) => {
		let calls: ts.CallHierarchyIncomingCall[] = [];
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (serviceScript) {
			const generatePosition = toGeneratedOffset(
				serviceScript,
				targetScript,
				sourceScript,
				position,
				isCallHierarchyEnabled,
			);
			if (generatePosition !== undefined) {
				calls = provideCallHierarchyIncomingCalls(targetScript.id, generatePosition);
			}
		}
		else {
			calls = provideCallHierarchyIncomingCalls(fileName, position);
		}
		return calls
			.map(call => {
				const from = transformCallHierarchyItem(getServiceScript, call.from, true, isCallHierarchyEnabled);
				const fromSpans = call.fromSpans
					.map(span => transformSpan(getServiceScript, call.from.file, span, true, isCallHierarchyEnabled)?.textSpan)
					.filter(span => !!span);
				return {
					from,
					fromSpans,
				};
			});
	};
}
function provideCallHierarchyOutgoingCalls(
	getServiceScript: ServiceScriptReader,
	provideCallHierarchyOutgoingCalls: ts.LanguageService['provideCallHierarchyOutgoingCalls'],
): ts.LanguageService['provideCallHierarchyOutgoingCalls'] {
	return (filePath, position) => {
		let calls: ts.CallHierarchyOutgoingCall[] = [];
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (serviceScript) {
			const generatePosition = toGeneratedOffset(
				serviceScript,
				targetScript,
				sourceScript,
				position,
				isCallHierarchyEnabled,
			);
			if (generatePosition !== undefined) {
				calls = provideCallHierarchyOutgoingCalls(targetScript.id, generatePosition);
			}
		}
		else {
			calls = provideCallHierarchyOutgoingCalls(fileName, position);
		}
		return calls
			.map(call => {
				const to = transformCallHierarchyItem(getServiceScript, call.to, true, isCallHierarchyEnabled);
				const fromSpans = call.fromSpans
					.map(span =>
						serviceScript
							? transformTextSpan(
								sourceScript,
								serviceScript,
								targetScript,
								span,
								true,
								isCallHierarchyEnabled,
							)?.[1]
							: span
					)
					.filter(span => !!span);
				return {
					to,
					fromSpans,
				};
			});
	};
}
function organizeImports(
	getServiceScript: ServiceScriptReader,
	organizeImports: ts.LanguageService['organizeImports'],
): ts.LanguageService['organizeImports'] {
	return (args, formatOptions, preferences) => {
		const unresolved = organizeImports(args, formatOptions, preferences);
		return transformFileTextChanges(getServiceScript, unresolved, false, isCodeActionsEnabled, true) ?? [];
	};
}
function getQuickInfoAtPosition(
	getServiceScript: ServiceScriptReader,
	getQuickInfoAtPosition: ts.LanguageService['getQuickInfoAtPosition'],
): ts.LanguageService['getQuickInfoAtPosition'] {
	/**
	 * Using `...args` for pass through rest params (including internal `verbosityLevel` param).
	 * https://github.com/microsoft/TypeScript/blob/dd830711041b7b0cfd3da7937755996b1e1b1c7e/src/services/types.ts#L588
	 */
	return (filePath, position, ...args) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return undefined;
		}
		if (serviceScript) {
			const infos: ts.QuickInfo[] = [];
			for (
				const [generatePosition] of toGeneratedOffsets(
					serviceScript,
					targetScript,
					sourceScript,
					position,
					isHoverEnabled,
				)
			) {
				const info = getQuickInfoAtPosition(targetScript.id, generatePosition, ...args);
				if (info) {
					const textSpan = transformTextSpan(
						sourceScript,
						serviceScript,
						targetScript,
						info.textSpan,
						true,
						isHoverEnabled,
					)
						?.[1];
					if (textSpan) {
						infos.push({
							...info,
							textSpan: textSpan,
						});
					}
				}
			}
			if (infos.length === 1) {
				return infos[0];
			}
			else if (infos.length >= 2) {
				const combine = { ...infos[0] };
				combine.displayParts = combine.displayParts?.slice();
				combine.documentation = combine.documentation?.slice();
				combine.tags = combine.tags?.slice();
				const displayPartsStrs = new Set([displayPartsToString(infos[0].displayParts)]);
				const documentationStrs = new Set([displayPartsToString(infos[0].documentation)]);
				const tagsStrs = new Set<string>();
				for (const tag of infos[0].tags ?? []) {
					tagsStrs.add(tag.name + '__volar__' + displayPartsToString(tag.text));
				}
				for (let i = 1; i < infos.length; i++) {
					const { displayParts, documentation, tags } = infos[i];
					if (displayParts?.length && !displayPartsStrs.has(displayPartsToString(displayParts))) {
						displayPartsStrs.add(displayPartsToString(displayParts));
						combine.displayParts ??= [];
						combine.displayParts.push({ ...displayParts[0], text: '\n\n' + displayParts[0].text });
						combine.displayParts.push(...displayParts.slice(1));
					}
					if (documentation?.length && !documentationStrs.has(displayPartsToString(documentation))) {
						documentationStrs.add(displayPartsToString(documentation));
						combine.documentation ??= [];
						combine.documentation.push({ ...documentation[0], text: '\n\n' + documentation[0].text });
						combine.documentation.push(...documentation.slice(1));
					}
					for (const tag of tags ?? []) {
						if (!tagsStrs.has(tag.name + '__volar__' + displayPartsToString(tag.text))) {
							tagsStrs.add(tag.name + '__volar__' + displayPartsToString(tag.text));
							combine.tags ??= [];
							combine.tags.push(tag);
						}
					}
				}
				return combine;
			}
		}
		else {
			return getQuickInfoAtPosition(fileName, position, ...args);
		}
	};
}
function getSignatureHelpItems(
	getServiceScript: ServiceScriptReader,
	getSignatureHelpItems: ts.LanguageService['getSignatureHelpItems'],
): ts.LanguageService['getSignatureHelpItems'] {
	return (filePath, position, options) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return undefined;
		}
		if (serviceScript) {
			const generatePosition = toGeneratedOffset(
				serviceScript,
				targetScript,
				sourceScript,
				position,
				isSignatureHelpEnabled,
			);
			if (generatePosition !== undefined) {
				const result = getSignatureHelpItems(targetScript.id, generatePosition, options);
				if (result) {
					const applicableSpan = transformTextSpan(
						sourceScript,
						serviceScript,
						targetScript,
						result.applicableSpan,
						true,
						isSignatureHelpEnabled,
					)?.[1];
					if (applicableSpan) {
						return {
							...result,
							applicableSpan,
						};
					}
				}
			}
		}
		else {
			return getSignatureHelpItems(fileName, position, options);
		}
	};
}
function getDocumentHighlights(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	getDocumentHighlights: ts.LanguageService['getDocumentHighlights'],
): ts.LanguageService['getDocumentHighlights'] {
	return (filePath, position, filesToSearch) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = linkedCodeFeatureWorker(
			getServiceScript,
			languageService,
			fileName,
			position,
			isHighlightEnabled,
			(fileName, position) => getDocumentHighlights(fileName, position, filesToSearch),
			function*(result) {
				for (const ref of result) {
					for (const reference of ref.highlightSpans) {
						yield [reference.fileName ?? ref.fileName, reference.textSpan.start];
					}
				}
			},
		);
		const resolved = unresolved
			.flat()
			.map(highlights => {
				return {
					...highlights,
					highlightSpans: highlights.highlightSpans
						.map(span => {
							const { textSpan } = transformSpan(
								getServiceScript,
								span.fileName ?? highlights.fileName,
								span.textSpan,
								false,
								isHighlightEnabled,
							)
								?? {};
							if (textSpan) {
								return {
									...span,
									contextSpan: transformSpan(
										getServiceScript,
										span.fileName ?? highlights.fileName,
										span.contextSpan,
										false,
										isHighlightEnabled,
									)?.textSpan,
									textSpan,
								};
							}
						})
						.filter(span => !!span),
				};
			});
		return resolved;
	};
}
function getApplicableRefactors(
	getServiceScript: ServiceScriptReader,
	getApplicableRefactors: ts.LanguageService['getApplicableRefactors'],
): ts.LanguageService['getApplicableRefactors'] {
	return (filePath, positionOrRange, preferences, triggerReason, kind, includeInteractiveActions) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (serviceScript) {
			if (typeof positionOrRange === 'number') {
				const generatePosition = toGeneratedOffset(
					serviceScript,
					targetScript,
					sourceScript,
					positionOrRange,
					isCodeActionsEnabled,
				);
				if (generatePosition !== undefined) {
					return getApplicableRefactors(
						targetScript.id,
						generatePosition,
						preferences,
						triggerReason,
						kind,
						includeInteractiveActions,
					);
				}
			}
			else {
				for (
					const [generatedStart, generatedEnd] of toGeneratedRanges(
						serviceScript,
						targetScript,
						sourceScript,
						positionOrRange.pos,
						positionOrRange.end,
						isCodeActionsEnabled,
					)
				) {
					return getApplicableRefactors(
						targetScript.id,
						{ pos: generatedStart, end: generatedEnd },
						preferences,
						triggerReason,
						kind,
						includeInteractiveActions,
					);
				}
			}
			return [];
		}
		else {
			return getApplicableRefactors(
				fileName,
				positionOrRange,
				preferences,
				triggerReason,
				kind,
				includeInteractiveActions,
			);
		}
	};
}
function getEditsForRefactor(
	getServiceScript: ServiceScriptReader,
	getEditsForRefactor: ts.LanguageService['getEditsForRefactor'],
): ts.LanguageService['getEditsForRefactor'] {
	return (
		filePath,
		formatOptions,
		positionOrRange,
		refactorName,
		actionName,
		preferences,
		interactiveRefactorArguments,
	) => {
		let edits: ts.RefactorEditInfo | undefined;
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return undefined;
		}
		if (serviceScript) {
			if (typeof positionOrRange === 'number') {
				const generatePosition = toGeneratedOffset(
					serviceScript,
					targetScript,
					sourceScript,
					positionOrRange,
					isCodeActionsEnabled,
				);
				if (generatePosition !== undefined) {
					edits = getEditsForRefactor(
						targetScript.id,
						formatOptions,
						generatePosition,
						refactorName,
						actionName,
						preferences,
						interactiveRefactorArguments,
					);
				}
			}
			else {
				for (
					const [generatedStart, generatedEnd] of toGeneratedRanges(
						serviceScript,
						targetScript,
						sourceScript,
						positionOrRange.pos,
						positionOrRange.end,
						isCodeActionsEnabled,
					)
				) {
					edits = getEditsForRefactor(
						targetScript.id,
						formatOptions,
						{ pos: generatedStart, end: generatedEnd },
						refactorName,
						actionName,
						preferences,
						interactiveRefactorArguments,
					);
				}
			}
		}
		else {
			edits = getEditsForRefactor(
				fileName,
				formatOptions,
				positionOrRange,
				refactorName,
				actionName,
				preferences,
				interactiveRefactorArguments,
			);
		}
		if (edits) {
			const transformed = transformFileTextChanges(getServiceScript, edits.edits, false, isCodeActionsEnabled, true);
			if (transformed) {
				edits.edits = transformed;
				return edits;
			}
		}
	};
}
function getMoveToRefactoringFileSuggestions(
	getServiceScript: ServiceScriptReader,
	getMoveToRefactoringFileSuggestions: ts.LanguageService['getMoveToRefactoringFileSuggestions'],
): ts.LanguageService['getMoveToRefactoringFileSuggestions'] {
	return (filePath, positionOrRange, ...args) => {
		const [start, end] = typeof positionOrRange === 'number'
			? [positionOrRange, positionOrRange]
			: [positionOrRange.pos, positionOrRange.end];
		return rangeWorker(
			getServiceScript,
			filePath,
			start,
			end,
			isCodeActionsEnabled,
			(fileName, pos, end) =>
				getMoveToRefactoringFileSuggestions(
					fileName,
					typeof positionOrRange === 'number' ? pos : { pos, end },
					...args,
				),
		) ?? { newFileName: '', files: [] };
	};
}
function preparePasteEditsForFile(
	getServiceScript: ServiceScriptReader,
	preparePasteEditsForFile: ts.LanguageService['preparePasteEditsForFile'],
): ts.LanguageService['preparePasteEditsForFile'] {
	return (filePath, ranges) => {
		const copied = toGeneratedTextRanges(getServiceScript, filePath, ranges);
		return !!copied && preparePasteEditsForFile(copied.file, copied.range);
	};
}
function getPasteEdits(
	getServiceScript: ServiceScriptReader,
	getPasteEdits: ts.LanguageService['getPasteEdits'],
): ts.LanguageService['getPasteEdits'] {
	return (args, formatOptions) => {
		// TypeScript would put its text of the file with what is pasted into the project, and the plugin generate code from that.
		if (getServiceScript(args.targetFile.replace(windowsPathReg, '/'))[1]) {
			return { edits: [] };
		}
		const { copiedFrom } = args;
		const result = getPasteEdits(
			{
				...args,
				// Without the place that it is from, it is taken as text from anywhere.
				copiedFrom: copiedFrom && toGeneratedTextRanges(getServiceScript, copiedFrom.file, copiedFrom.range),
			},
			formatOptions,
		);
		return {
			...result,
			edits: transformFileTextChanges(getServiceScript, result.edits, false, isCodeActionsEnabled, true) ?? [],
		};
	};
}
function toGeneratedTextRanges(getServiceScript: ServiceScriptReader, filePath: string, ranges: ts.TextRange[]) {
	const range: ts.TextRange[] = [];
	let file = filePath;
	for (const { pos, end } of ranges) {
		const generated = rangeWorker(
			getServiceScript,
			filePath,
			pos,
			end,
			isCodeActionsEnabled,
			(fileName, pos, end) => ({ fileName, pos, end }),
		);
		if (!generated) {
			return;
		}
		file = generated.fileName;
		range.push({ pos: generated.pos, end: generated.end });
	}
	return { file, range };
}
type MapCode = (
	fileName: string,
	contents: string[],
	focusLocations: ts.TextSpan[][] | undefined,
	...args: unknown[]
) => readonly ts.FileTextChanges[];
function mapCode(getServiceScript: ServiceScriptReader, mapCode: MapCode): MapCode {
	return (filePath, contents, focusLocations, ...args) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const generatedLocations = focusLocations?.map(spans =>
			spans
				.map(({ start, length }) =>
					rangeWorker(
						getServiceScript,
						fileName,
						start,
						start + length,
						isCodeActionsEnabled,
						(_fileName, start, end) => ({ start, length: end - start }),
					)
				)
				.filter(span => !!span)
		);
		const changes = mapCode(getServiceScript(fileName)[1]?.id ?? fileName, contents, generatedLocations, ...args);
		return transformFileTextChanges(getServiceScript, changes, false, isCodeActionsEnabled, true) ?? [];
	};
}
function getCombinedCodeFix(
	getServiceScript: ServiceScriptReader,
	getCombinedCodeFix: ts.LanguageService['getCombinedCodeFix'],
): ts.LanguageService['getCombinedCodeFix'] {
	return (...args) => {
		const codeActions = getCombinedCodeFix(...args);
		codeActions.changes =
			transformFileTextChanges(getServiceScript, codeActions.changes, false, isCodeActionsEnabled, true)
				?? [];
		return codeActions;
	};
}
function getRenameInfo(
	getServiceScript: ServiceScriptReader,
	getRenameInfo: ts.LanguageService['getRenameInfo'],
): ts.LanguageService['getRenameInfo'] {
	return (filePath, position, options) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return {
				canRename: false,
				localizedErrorMessage: 'Cannot rename',
			};
		}
		if (serviceScript) {
			let failed: ts.RenameInfoFailure | undefined;
			for (
				const [generateOffset] of toGeneratedOffsets(
					serviceScript,
					targetScript,
					sourceScript,
					position,
					isRenameEnabled,
				)
			) {
				const info = getRenameInfo(targetScript.id, generateOffset, options);
				if (info.canRename) {
					const span = transformTextSpan(
						sourceScript,
						serviceScript,
						targetScript,
						info.triggerSpan,
						false,
						isRenameEnabled,
					)?.[1];
					if (span) {
						info.triggerSpan = span;
						return info;
					}
				}
				else {
					failed = info;
				}
			}
			if (failed) {
				return failed;
			}
			return {
				canRename: false,
				localizedErrorMessage: 'Failed to get rename locations',
			};
		}
		else {
			return getRenameInfo(fileName, position, options);
		}
	};
}
function getCodeFixesAtPosition(
	getServiceScript: ServiceScriptReader,
	getCodeFixesAtPosition: ts.LanguageService['getCodeFixesAtPosition'],
): ts.LanguageService['getCodeFixesAtPosition'] {
	return (filePath, start, end, errorCodes, formatOptions, preferences) => {
		let fixes: readonly ts.CodeFixAction[] = [];
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (serviceScript) {
			const generateRange = toGeneratedRange(
				serviceScript,
				targetScript,
				sourceScript,
				start,
				end,
				isCodeActionsEnabled,
			);
			if (generateRange !== undefined) {
				fixes = getCodeFixesAtPosition(
					targetScript.id,
					generateRange[0],
					generateRange[1],
					errorCodes,
					formatOptions,
					preferences,
				);
			}
		}
		else {
			fixes = getCodeFixesAtPosition(fileName, start, end, errorCodes, formatOptions, preferences);
		}
		return fixes.filter(fix => {
			const changes = transformFileTextChanges(getServiceScript, fix.changes, false, isCodeActionsEnabled, true);
			if (changes) {
				fix.changes = changes;
				return true;
			}
			return false;
		});
	};
}
function getEncodedClassifications<T extends unknown[]>(
	getServiceScript: ServiceScriptReader,
	getEncodedClassifications: (fileName: string, span: ts.TextSpan, ...args: T) => ts.Classifications,
): (fileName: string, span: ts.TextSpan, ...args: T) => ts.Classifications {
	return (filePath, span, ...args) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return {
				spans: [],
				endOfLineState: 0,
			};
		}
		if (serviceScript) {
			const map = getMapper(targetScript, serviceScript.code);
			const mapped = findOverlapCodeRange(span.start, span.start + span.length, map, isSemanticTokensEnabled);
			if (!mapped) {
				return {
					spans: [],
					endOfLineState: 0,
				};
			}
			const mappingOffset = getMappingOffset(serviceScript, targetScript);
			const start = mapped.start + mappingOffset;
			const end = mapped.end + mappingOffset;
			const result = getEncodedClassifications(targetScript.id, { start, length: end - start }, ...args);
			const spans: number[] = [];
			for (let i = 0; i < result.spans.length; i += 3) {
				for (
					const [_, sourceStart, sourceEnd] of toSourceRanges(
						sourceScript,
						serviceScript,
						targetScript,
						result.spans[i],
						result.spans[i] + result.spans[i + 1],
						false,
						isSemanticTokensEnabled,
					)
				) {
					spans.push(
						sourceStart,
						sourceEnd - sourceStart,
						result.spans[i + 2],
					);
					break;
				}
			}
			result.spans = spans;
			return result;
		}
		else {
			return getEncodedClassifications(fileName, span, ...args);
		}
	};
}
function getSyntacticDiagnostics(
	getServiceScript: ServiceScriptReader,
	getPluginDiagnostics: (fileName: string) => ts.DiagnosticWithLocation[],
	languageService: ts.LanguageService,
	getSyntacticDiagnostics: ts.LanguageService['getSyntacticDiagnostics'],
): ts.LanguageService['getSyntacticDiagnostics'] {
	return filePath => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		return getSyntacticDiagnostics(targetScript?.id ?? fileName)
			.map(d => transformDiagnostic(getServiceScript, d, languageService.getProgram(), false))
			.filter(d => !!d)
			.filter(d => !serviceScript || getServiceScript(d.file.fileName)[2] === sourceScript)
			.concat(getPluginDiagnostics(fileName));
	};
}
function getSemanticDiagnostics(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	getSemanticDiagnostics: ts.LanguageService['getSemanticDiagnostics'],
): ts.LanguageService['getSemanticDiagnostics'] {
	return filePath => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		return getSemanticDiagnostics(targetScript?.id ?? fileName)
			.map(d => transformDiagnostic(getServiceScript, d, languageService.getProgram(), false))
			.filter(d => !!d)
			.filter(d => !serviceScript || !d.file || getServiceScript(d.file.fileName)[2] === sourceScript);
	};
}
function getSuggestionDiagnostics(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	getSuggestionDiagnostics: ts.LanguageService['getSuggestionDiagnostics'],
): ts.LanguageService['getSuggestionDiagnostics'] {
	return filePath => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		return getSuggestionDiagnostics(targetScript?.id ?? fileName)
			.map(d => transformDiagnostic(getServiceScript, d, languageService.getProgram(), false))
			.filter(d => !!d)
			.filter(d => !serviceScript || !d.file || getServiceScript(d.file.fileName)[2] === sourceScript);
	};
}
function getDefinitionAndBoundSpan(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	getDefinitionAndBoundSpan: ts.LanguageService['getDefinitionAndBoundSpan'],
): ts.LanguageService['getDefinitionAndBoundSpan'] {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = linkedCodeFeatureWorker(
			getServiceScript,
			languageService,
			fileName,
			position,
			isDefinitionEnabled,
			(fileName, position) => getDefinitionAndBoundSpan(fileName, position),
			function*(result) {
				for (const ref of result.definitions ?? []) {
					yield [ref.fileName, ref.textSpan.start];
				}
			},
		);
		const textSpan = unresolved
			.map(s => transformSpan(getServiceScript, fileName, s.textSpan, true, isDefinitionEnabled)?.textSpan)
			.filter(s => !!s)[0];
		if (!textSpan) {
			return;
		}
		const definitions = unresolved
			.map(s =>
				s.definitions
					?.map(s => transformDocumentSpan(getServiceScript, s, true, isDefinitionEnabled, s.fileName !== fileName))
					.filter(s => !!s)
					?? []
			)
			.flat();
		return {
			textSpan,
			definitions: dedupeDocumentSpans(definitions),
		};
	};
}
function findReferences(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	findReferences: ts.LanguageService['findReferences'],
): ts.LanguageService['findReferences'] {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = linkedCodeFeatureWorker(
			getServiceScript,
			languageService,
			fileName,
			position,
			isReferencesEnabled,
			(fileName, position) => findReferences(fileName, position),
			function*(result) {
				for (const ref of result) {
					for (const reference of ref.references) {
						yield [reference.fileName, reference.textSpan.start];
					}
				}
			},
		);
		const resolved: ts.ReferencedSymbol[] = unresolved
			.flat()
			.map(symbol => {
				const definition = transformDocumentSpan(getServiceScript, symbol.definition, true, isDefinitionEnabled, true)!;
				return {
					definition,
					references: symbol.references
						.map(generated => {
							const reference = transformDocumentSpan(getServiceScript, generated, true, isReferencesEnabled);
							if (reference) {
								generatedReferences.set(reference, generated);
							}
							return reference;
						})
						.filter(r => !!r),
				};
			});
		return dedupeReferencedSymbols(resolved);
	};
}
function getDefinitionAtPosition(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	getDefinitionAtPosition: ts.LanguageService['getDefinitionAtPosition'],
): ts.LanguageService['getDefinitionAtPosition'] {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = linkedCodeFeatureWorker(
			getServiceScript,
			languageService,
			fileName,
			position,
			isDefinitionEnabled,
			(fileName, position) => getDefinitionAtPosition(fileName, position),
			function*(result) {
				for (const ref of result) {
					yield [ref.fileName, ref.textSpan.start];
				}
			},
		);
		const resolved = unresolved
			.flat()
			.map(s => transformDocumentSpan(getServiceScript, s, true, isDefinitionEnabled, s.fileName !== fileName))
			.filter(s => !!s);
		return dedupeDocumentSpans(resolved);
	};
}
function getTypeDefinitionAtPosition(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	getTypeDefinitionAtPosition: ts.LanguageService['getTypeDefinitionAtPosition'],
): ts.LanguageService['getTypeDefinitionAtPosition'] {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = linkedCodeFeatureWorker(
			getServiceScript,
			languageService,
			fileName,
			position,
			isTypeDefinitionEnabled,
			(fileName, position) => getTypeDefinitionAtPosition(fileName, position),
			function*(result) {
				for (const ref of result) {
					yield [ref.fileName, ref.textSpan.start];
				}
			},
		);
		const resolved = unresolved
			.flat()
			.map(s => transformDocumentSpan(getServiceScript, s, true, isTypeDefinitionEnabled))
			.filter(s => !!s);
		return dedupeDocumentSpans(resolved);
	};
}
function getImplementationAtPosition(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	getImplementationAtPosition: ts.LanguageService['getImplementationAtPosition'],
): ts.LanguageService['getImplementationAtPosition'] {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = linkedCodeFeatureWorker(
			getServiceScript,
			languageService,
			fileName,
			position,
			isImplementationEnabled,
			(fileName, position) => getImplementationAtPosition(fileName, position),
			function*(result) {
				for (const ref of result) {
					yield [ref.fileName, ref.textSpan.start];
				}
			},
		);
		const resolved = unresolved
			.flat()
			.map(s => transformDocumentSpan(getServiceScript, s, true, isImplementationEnabled))
			.filter(s => !!s);
		return dedupeDocumentSpans(resolved);
	};
}
function findRenameLocations(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	findRenameLocations: ts.LanguageService['findRenameLocations'],
): ts.LanguageService['findRenameLocations'] {
	return (filePath, position, findInStrings, findInComments, preferences) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = linkedCodeFeatureWorker(
			getServiceScript,
			languageService,
			fileName,
			position,
			isRenameEnabled,
			(fileName, position) =>
				findRenameLocations(fileName, position, findInStrings, findInComments, preferences as ts.UserPreferences),
			function*(result) {
				for (const ref of result) {
					yield [ref.fileName, ref.textSpan.start];
				}
			},
		);
		const resolved = unresolved
			.flat()
			.map(s => transformDocumentSpan(getServiceScript, s, false, isRenameEnabled))
			.filter(s => !!s);
		return dedupeDocumentSpans(resolved);
	};
}
function getReferencesAtPosition(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	getReferencesAtPosition: ts.LanguageService['getReferencesAtPosition'],
): ts.LanguageService['getReferencesAtPosition'] {
	return (filePath, position) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = linkedCodeFeatureWorker(
			getServiceScript,
			languageService,
			fileName,
			position,
			isReferencesEnabled,
			(fileName, position) => getReferencesAtPosition(fileName, position),
			function*(result) {
				for (const ref of result) {
					yield [ref.fileName, ref.textSpan.start];
				}
			},
		);
		const resolved = unresolved
			.flat()
			.map(s => transformDocumentSpan(getServiceScript, s, true, isReferencesEnabled))
			.filter(s => !!s);
		return dedupeDocumentSpans(resolved);
	};
}
/** The entries that TypeScript gave, by those that were made from them with the place in the source file. */
const generatedReferences = new WeakMap<ts.ReferencedSymbolEntry, ts.ReferencedSymbolEntry>();
type UpdateIsDefinition = (
	referencedSymbols: readonly ts.ReferencedSymbol[],
	knownSymbolSpans: { has(span: ts.DocumentSpan): boolean; add(span: ts.DocumentSpan): unknown },
) => boolean;
/**
 * Says for the references that each of several projects found which of them are definitions: `knownSymbolSpans` has the
 * definitions that are known from the other projects. TypeScript looks at the nodes at the places of the references, so it
 * gets them as it gave them, and `knownSymbolSpans` stays with the places in the source files, which all projects share.
 */
function updateIsDefinitionOfReferencedSymbols(
	getServiceScript: ServiceScriptReader,
	updateIsDefinition: UpdateIsDefinition,
): UpdateIsDefinition {
	return (referencedSymbols, knownSymbolSpans) => {
		const sourceReferences = new Map<ts.DocumentSpan, ts.ReferencedSymbolEntry>();
		const generatedSymbols = referencedSymbols.map(symbol => ({
			...symbol,
			references: symbol.references.flatMap(reference => {
				const generated = generatedReferences.get(reference);
				if (generated) {
					sourceReferences.set(generated, reference);
					return generated;
				}
				// Another plugin made this one. TypeScript would look at a wrong place in a file with generated code.
				return getServiceScript(reference.fileName)[1] ? [] : reference;
			}),
		}));
		const updated = updateIsDefinition(generatedSymbols, {
			has: span => knownSymbolSpans.has(sourceReferences.get(span) ?? span),
			add: span => knownSymbolSpans.add(sourceReferences.get(span) ?? span),
		});
		for (const [generated, reference] of sourceReferences) {
			reference.isDefinition = (generated as ts.ReferencedSymbolEntry).isDefinition;
		}
		return updated;
	};
}
function getCompletionsAtPosition(
	getServiceScript: ServiceScriptReader,
	getCompletionsAtPosition: ts.LanguageService['getCompletionsAtPosition'],
): ts.LanguageService['getCompletionsAtPosition'] {
	return (filePath, position, options, formattingSettings) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return undefined;
		}
		if (serviceScript) {
			let mainResult: ts.CompletionInfo | undefined;
			const additionalResults: ts.CompletionInfo[] = [];

			for (
				const [generatedOffset, mapping] of toGeneratedOffsets(
					serviceScript,
					targetScript,
					sourceScript,
					position,
					isCompletionEnabled,
				)
			) {
				const isAdditional = typeof mapping.data.completion === 'object' && mapping.data.completion.isAdditional;
				if (!isAdditional && mainResult?.entries.length) {
					continue;
				}
				const result = getCompletionsAtPosition(targetScript.id, generatedOffset, options, formattingSettings);
				if (!result) {
					continue;
				}
				if (typeof mapping.data.completion === 'object' && mapping.data.completion.onlyImport) {
					result.entries = result.entries.filter(entry => !!entry.sourceDisplay);
				}
				for (const entry of result.entries) {
					entry.replacementSpan = entry.replacementSpan
						&& transformTextSpan(
							sourceScript,
							serviceScript,
							targetScript,
							entry.replacementSpan,
							false,
							isCompletionEnabled,
						)?.[1];
				}
				result.optionalReplacementSpan = result.optionalReplacementSpan
					&& transformTextSpan(
						sourceScript,
						serviceScript,
						targetScript,
						result.optionalReplacementSpan,
						false,
						isCompletionEnabled,
					)?.[1];
				if (isAdditional) {
					additionalResults.push(result);
				}
				else {
					mainResult = result;
				}
			}
			const results = additionalResults;
			if (mainResult) {
				results.unshift(mainResult);
			}
			if (results.length) {
				return {
					...results[0],
					entries: results
						.map(additionalResult => additionalResult.entries)
						.flat(),
				};
			}
		}
		else {
			return getCompletionsAtPosition(fileName, position, options, formattingSettings);
		}
	};
}
function getCompletionEntryDetails(
	getServiceScript: ServiceScriptReader,
	getCompletionEntryDetails: ts.LanguageService['getCompletionEntryDetails'],
): ts.LanguageService['getCompletionEntryDetails'] {
	return (filePath, position, entryName, formatOptions, source, preferences, data) => {
		let details: ts.CompletionEntryDetails | undefined;

		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return undefined;
		}
		if (serviceScript) {
			const generatePosition = toGeneratedOffset(
				serviceScript,
				targetScript,
				sourceScript,
				position,
				isCompletionEnabled,
			);
			if (generatePosition !== undefined) {
				details = getCompletionEntryDetails(
					targetScript.id,
					generatePosition,
					entryName,
					formatOptions,
					source,
					preferences,
					data,
				);
			}
		}
		else {
			return getCompletionEntryDetails(fileName, position, entryName, formatOptions, source, preferences, data);
		}

		if (details?.codeActions) {
			for (const codeAction of details.codeActions) {
				codeAction.changes = transformFileTextChanges(getServiceScript, codeAction.changes, false, isCompletionEnabled);
			}
		}

		return details;
	};
}
function getCompletionEntrySymbol(
	getServiceScript: ServiceScriptReader,
	getCompletionEntrySymbol: ts.LanguageService['getCompletionEntrySymbol'],
): ts.LanguageService['getCompletionEntrySymbol'] {
	return (filePath, position, name, source) =>
		rangeWorker(
			getServiceScript,
			filePath,
			position,
			position,
			isCompletionEnabled,
			(fileName, position) => getCompletionEntrySymbol(fileName, position, name, source),
		);
}
function provideInlayHints(
	getServiceScript: ServiceScriptReader,
	provideInlayHints: ts.LanguageService['provideInlayHints'],
): ts.LanguageService['provideInlayHints'] {
	return (filePath, span, preferences) => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
		if (targetScript?.associatedOnly) {
			return [];
		}
		if (serviceScript) {
			const map = getMapper(targetScript, serviceScript.code, sourceScript.fileName);
			const mapped = findOverlapCodeRange(span.start, span.start + span.length, map, isSemanticTokensEnabled);
			if (!mapped) {
				return [];
			}
			const mappingOffset = getMappingOffset(serviceScript, targetScript);
			const start = mapped.start + mappingOffset;
			const end = mapped.end + mappingOffset;
			const result = provideInlayHints(targetScript.id, { start, length: end - start }, preferences);
			const hints: ts.InlayHint[] = [];
			for (const hint of result) {
				const sourcePosition = toSourceOffset(
					sourceScript,
					serviceScript,
					targetScript,
					hint.position,
					isInlayHintsEnabled,
				);
				if (sourcePosition !== undefined) {
					hints.push({
						...hint,
						position: sourcePosition[1],
					});
				}
			}
			return hints;
		}
		else {
			return provideInlayHints(fileName, span, preferences);
		}
	};
}
function getFileReferences(
	getServiceScript: ServiceScriptReader,
	getFileReferences: ts.LanguageService['getFileReferences'],
): ts.LanguageService['getFileReferences'] {
	return filePath => {
		const fileName = filePath.replace(windowsPathReg, '/');
		const unresolved = getFileReferences(fileName);
		const resolved = unresolved
			.map(s => transformDocumentSpan(getServiceScript, s, true, isReferencesEnabled))
			.filter(s => !!s);
		return dedupeDocumentSpans(resolved);
	};
}
function getNavigateToItems(
	getServiceScript: ServiceScriptReader,
	getNavigateToItems: ts.LanguageService['getNavigateToItems'],
): ts.LanguageService['getNavigateToItems'] {
	return (...args) => {
		const unresolved = getNavigateToItems(...args);
		const resolved = unresolved
			.map(s => transformDocumentSpan(getServiceScript, s, true, isReferencesEnabled))
			.filter(s => !!s);
		return dedupeDocumentSpans(resolved);
	};
}

function linkedCodeFeatureWorker<T>(
	getServiceScript: ServiceScriptReader,
	languageService: ts.LanguageService,
	fileName: string,
	position: number,
	filter: (data: CodeInformation) => boolean,
	worker: (fileName: string, position: number) => T | undefined,
	getLinkedCodes: (result: T) => Generator<[fileName: string, position: number]>,
) {
	const results: T[] = [];
	const processedFilePositions = new Set<string>();
	const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
	if (serviceScript) {
		for (
			const [generatedOffset, mapping] of toGeneratedOffsets(
				serviceScript,
				targetScript,
				sourceScript,
				position,
				filter,
			)
		) {
			if (isNameInMappedCode(languageService, serviceScript, targetScript, targetScript.id, generatedOffset, mapping)) {
				process(targetScript.id, generatedOffset);
			}
		}
	}
	else {
		process(fileName, position);
	}

	return results;

	function process(fileName: string, position: number) {
		if (processedFilePositions.has(fileName + ':' + position)) {
			return;
		}
		processedFilePositions.add(fileName + ':' + position);
		const result = worker(fileName, position);
		if (!result) {
			return;
		}
		results.push(result);
		for (const ref of getLinkedCodes(result)) {
			processedFilePositions.add(ref[0] + ':' + ref[1]);

			const [serviceScript, targetScript] = getServiceScript(ref[0]);
			if (!serviceScript) {
				continue;
			}

			const linkedCodeMap = getLinkedCodeMap(serviceScript.code);
			if (!linkedCodeMap) {
				continue;
			}

			const mappingOffset = getMappingOffset(serviceScript, targetScript);
			for (
				const linkedCodeOffset of linkedCodeMap.getLinkedOffsets(toCodeOffset(serviceScript, targetScript, ref[1]))
			) {
				process(ref[0], linkedCodeOffset + mappingOffset);
			}
		}
	}
}

/**
 * Whether the name TypeScript acts on at `generatedOffset` (the name or dotted
 * name touching it) lies in the generated code of `mapping`, which put the
 * position there.
 *
 * Mappings are closed intervals: where two mapped chunks meet in the source,
 * the end of one and the start of the other both claim the offset between them.
 * When generated code without a mapping sits between the two chunks, the claims
 * land on two generated positions, and at each one TypeScript may take the name
 * on the far side, in code that does not come from the source. A mapping
 * vouches only for its own code, so only a position in its interior, or a name
 * that reaches into its code, is the source position's.
 */
function isNameInMappedCode(
	languageService: ts.LanguageService,
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	fileName: string,
	generatedOffset: number,
	mapping: CodeMapping,
) {
	const offset = toCodeOffset(serviceScript, targetScript, generatedOffset);
	const lengths = mapping.generatedLengths ?? mapping.lengths;
	const edges: [start: number, end: number][] = [];
	for (let i = 0; i < mapping.generatedOffsets.length; i++) {
		const start = mapping.generatedOffsets[i];
		const end = start + lengths[i];
		if (start < offset && offset < end) {
			return true;
		}
		if (offset === start || offset === end) {
			edges.push([start, end]);
		}
	}
	const name = languageService.getNameOrDottedNameSpan(fileName, generatedOffset, generatedOffset);
	if (!name) {
		return true;
	}
	const nameStart = toCodeOffset(serviceScript, targetScript, name.start);
	const nameEnd = toCodeOffset(serviceScript, targetScript, name.start + name.length);
	return edges.some(([start, end]) => start === end || Math.max(start, nameStart) < Math.min(end, nameEnd));
}

function displayPartsToString(displayParts: ts.SymbolDisplayPart[] | undefined) {
	if (displayParts) {
		return displayParts.map(displayPart => displayPart.text).join('');
	}
	return '';
}
