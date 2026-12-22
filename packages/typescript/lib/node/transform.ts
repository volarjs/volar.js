import type { CodeInformation, ScriptVersion } from '@volar/language-core';
import { getMapper, getMappers, shouldReportDiagnostics } from '@volar/language-core';
import type * as ts from 'typescript';
import type { TextChange } from 'typescript';
import type { TypeScriptServiceScript } from '../..';
import type { ServiceScriptReader, TargetScript } from './serviceScripts';

// By the function that gives the scripts: each plugin of a project maps the files of its own.
const transformedDiagnostics = new WeakMap<ServiceScriptReader, WeakMap<ts.Diagnostic, ts.Diagnostic | undefined>>();
const transformedSourceFile = new WeakSet<ts.SourceFile>();

/**
 * This file contains a number of facilities for transforming `ts.Diagnostic`s returned
 * from the  base TypeScript LanguageService, which reference locations in generated
 * TS code (e.g. the TypeScript codegen'd from the script portion of a .vue file) into locations
 * in the script portion of the .vue file.
 */
export function transformCallHierarchyItem(
	getServiceScript: ServiceScriptReader,
	item: ts.CallHierarchyItem,
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
): ts.CallHierarchyItem {
	const span = transformSpan(getServiceScript, item.file, item.span, fallbackToAnyMatch, filter);
	const selectionSpan = transformSpan(getServiceScript, item.file, item.selectionSpan, fallbackToAnyMatch, filter);
	return {
		...item,
		file: span?.fileName ?? item.file,
		span: span?.textSpan ?? { start: 0, length: 0 },
		selectionSpan: selectionSpan?.textSpan ?? { start: 0, length: 0 },
	};
}

export function transformDiagnostic<T extends ts.Diagnostic>(
	getServiceScript: ServiceScriptReader,
	diagnostic: T,
	program: ts.Program | undefined,
	isTsc: boolean,
): T | undefined {
	let transformed = transformedDiagnostics.get(getServiceScript);
	if (!transformed) {
		transformedDiagnostics.set(getServiceScript, transformed = new WeakMap());
	}
	if (!transformed.has(diagnostic)) {
		// What refers to it from its own related information leaves it out.
		transformed.set(diagnostic, undefined);
		transformed.set(diagnostic, transform());
	}
	return transformed.get(diagnostic) as T | undefined;

	function transform(): ts.Diagnostic | undefined {
		const relatedInformation = diagnostic.relatedInformation
			?.map(d => transformDiagnostic(getServiceScript, d, program, isTsc))
			.filter(d => !!d);
		// TypeScript keeps the diagnostic, and gives it again: it stays as it is.
		const result = relatedInformation ? { ...diagnostic, relatedInformation } : diagnostic;
		if (
			diagnostic.file === undefined
			|| diagnostic.start === undefined
			|| diagnostic.length === undefined
		) {
			return result;
		}
		const [serviceScript, targetScript] = getServiceScript(diagnostic.file.fileName);
		if (!serviceScript) {
			return result;
		}
		const [sourceSpanFileName, sourceSpan] = transformTextSpan(
			undefined,
			serviceScript,
			targetScript,
			{
				start: diagnostic.start,
				length: diagnostic.length,
			},
			true,
			data => shouldReportDiagnostics(data, String(diagnostic.source), String(diagnostic.code)),
		) ?? [];
		const actualDiagnosticFile = sourceSpanFileName
			? diagnostic.file.fileName === sourceSpanFileName
				? diagnostic.file
				: program?.getSourceFile(sourceSpanFileName)
			: undefined;
		if (sourceSpan && actualDiagnosticFile) {
			if (isTsc) {
				fillSourceFileText(getServiceScript, diagnostic.file);
			}
			return {
				...result,
				file: actualDiagnosticFile,
				start: sourceSpan.start,
				length: sourceSpan.length,
			};
		}
	}
}

// fix https://github.com/vuejs/language-tools/issues/4099 without `incremental`
export function fillSourceFileText(getServiceScript: ServiceScriptReader, sourceFile: ts.SourceFile) {
	if (transformedSourceFile.has(sourceFile)) {
		return;
	}
	transformedSourceFile.add(sourceFile);
	const [serviceScript, targetScript] = getServiceScript(sourceFile.fileName);
	if (serviceScript && !serviceScript.preventLeadingOffset) {
		const { snapshot } = targetScript;
		sourceFile.text = snapshot.getText(0, snapshot.getLength())
			+ sourceFile.text.substring(snapshot.getLength());
	}
}

export function transformFileTextChanges(
	getServiceScript: ServiceScriptReader,
	changes: readonly ts.FileTextChanges[],
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
): ts.FileTextChanges[];
/**
 * With `allOrNothing`, returns `undefined` when any change cannot be mapped to a source file.
 */
export function transformFileTextChanges(
	getServiceScript: ServiceScriptReader,
	changes: readonly ts.FileTextChanges[],
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
	allOrNothing: true,
): ts.FileTextChanges[] | undefined;
export function transformFileTextChanges(
	getServiceScript: ServiceScriptReader,
	changes: readonly ts.FileTextChanges[],
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
	allOrNothing = false,
): ts.FileTextChanges[] | undefined {
	const changesPerFile: { [fileName: string]: TextChange[] } = {};
	const newFiles = new Set<string>();
	for (const fileChanges of changes) {
		const [_, source] = getServiceScript(fileChanges.fileName);
		if (source) {
			for (const c of fileChanges.textChanges) {
				const { fileName, textSpan } =
					transformSpan(getServiceScript, fileChanges.fileName, c.span, fallbackToAnyMatch, filter)
						?? {};
				if (fileName && textSpan) {
					(changesPerFile[fileName] ?? (changesPerFile[fileName] = [])).push({ ...c, span: textSpan });
				}
				else if (allOrNothing) {
					return;
				}
			}
		}
		else {
			const list = changesPerFile[fileChanges.fileName] ?? (changesPerFile[fileChanges.fileName] = []);
			fileChanges.textChanges.forEach(c => {
				list.push(c);
			});
			if (fileChanges.isNewFile) {
				newFiles.add(fileChanges.fileName);
			}
		}
	}
	const result: ts.FileTextChanges[] = [];
	for (const fileName in changesPerFile) {
		result.push({
			fileName,
			isNewFile: newFiles.has(fileName),
			textChanges: changesPerFile[fileName],
		});
	}
	return result;
}

export function transformDocumentSpan<T extends ts.DocumentSpan>(
	getServiceScript: ServiceScriptReader,
	documentSpan: T,
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
	shouldFallback?: boolean,
): T | undefined {
	let textSpan = transformSpan(
		getServiceScript,
		documentSpan.fileName,
		documentSpan.textSpan,
		fallbackToAnyMatch,
		filter,
	);
	if (!textSpan && shouldFallback) {
		textSpan = {
			fileName: documentSpan.fileName,
			textSpan: { start: 0, length: 0 },
		};
	}
	if (!textSpan) {
		return;
	}
	const contextSpan = transformSpan(
		getServiceScript,
		documentSpan.fileName,
		documentSpan.contextSpan,
		fallbackToAnyMatch,
		filter,
	);
	const originalTextSpan = transformSpan(
		getServiceScript,
		documentSpan.originalFileName,
		documentSpan.originalTextSpan,
		fallbackToAnyMatch,
		filter,
	);
	const originalContextSpan = transformSpan(
		getServiceScript,
		documentSpan.originalFileName,
		documentSpan.originalContextSpan,
		fallbackToAnyMatch,
		filter,
	);
	return {
		...documentSpan,
		fileName: textSpan.fileName,
		textSpan: textSpan.textSpan,
		contextSpan: contextSpan?.textSpan,
		originalFileName: originalTextSpan?.fileName,
		originalTextSpan: originalTextSpan?.textSpan,
		originalContextSpan: originalContextSpan?.textSpan,
	};
}

export function transformSpan(
	getServiceScript: ServiceScriptReader,
	fileName: string | undefined,
	textSpan: ts.TextSpan | undefined,
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
): {
	fileName: string;
	textSpan: ts.TextSpan;
} | undefined {
	if (!fileName || !textSpan) {
		return;
	}
	const [serviceScript, targetScript] = getServiceScript(fileName);
	if (serviceScript) {
		const [sourceSpanFileName, sourceSpan] =
			transformTextSpan(undefined, serviceScript, targetScript, textSpan, fallbackToAnyMatch, filter) ?? [];
		if (sourceSpan && sourceSpanFileName) {
			return {
				fileName: sourceSpanFileName,
				textSpan: sourceSpan,
			};
		}
	}
	else {
		return {
			fileName,
			textSpan,
		};
	}
}

export function transformTextChange(
	sourceScript: ScriptVersion<string> | undefined,
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	textChange: ts.TextChange,
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
): [string, ts.TextChange] | undefined {
	const [sourceSpanFileName, sourceSpan] =
		transformTextSpan(sourceScript, serviceScript, targetScript, textChange.span, fallbackToAnyMatch, filter)
			?? [];
	if (sourceSpan && sourceSpanFileName) {
		return [sourceSpanFileName, {
			newText: textChange.newText,
			span: sourceSpan,
		}];
	}
	return undefined;
}

export function transformTextSpan(
	sourceScript: ScriptVersion<string> | undefined,
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	textSpan: ts.TextSpan,
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
): [string, ts.TextSpan] | undefined {
	const start = textSpan.start;
	const end = textSpan.start + textSpan.length;
	for (
		const [fileName, sourceStart, sourceEnd] of toSourceRanges(
			sourceScript,
			serviceScript,
			targetScript,
			start,
			end,
			fallbackToAnyMatch,
			filter,
		)
	) {
		return [fileName, {
			start: sourceStart,
			length: sourceEnd - sourceStart,
		}];
	}
}

export function toSourceOffset(
	sourceScript: ScriptVersion<string> | undefined,
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	position: number,
	filter: (data: CodeInformation) => boolean,
) {
	for (const source of toSourceOffsets(sourceScript, serviceScript, targetScript, position, filter)) {
		return source;
	}
}

export function* toSourceRanges(
	sourceScript: ScriptVersion<string> | undefined,
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	start: number,
	end: number,
	fallbackToAnyMatch: boolean,
	filter: (data: CodeInformation) => boolean,
): Generator<[fileName: string, start: number, end: number]> {
	if (sourceScript) {
		const map = getMapper(targetScript, serviceScript.code, sourceScript.fileName);
		for (
			const [sourceStart, sourceEnd] of map.toSourceRange(
				toCodeOffset(serviceScript, targetScript, start),
				toCodeOffset(serviceScript, targetScript, end),
				fallbackToAnyMatch,
				filter,
			)
		) {
			yield [sourceScript.fileName, sourceStart, sourceEnd];
		}
	}
	else {
		for (const [fileName, map] of getMappers(targetScript, serviceScript.code)) {
			for (
				const [sourceStart, sourceEnd] of map.toSourceRange(
					toCodeOffset(serviceScript, targetScript, start),
					toCodeOffset(serviceScript, targetScript, end),
					fallbackToAnyMatch,
					filter,
				)
			) {
				yield [fileName, sourceStart, sourceEnd];
			}
		}
	}
}

export function* toSourceOffsets(
	sourceScript: ScriptVersion<string> | undefined,
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	position: number,
	filter: (data: CodeInformation) => boolean,
): Generator<[fileName: string, offset: number]> {
	if (sourceScript) {
		const map = getMapper(targetScript, serviceScript.code, sourceScript.fileName);
		for (
			const [sourceOffset, mapping] of map.toSourceLocation(toCodeOffset(serviceScript, targetScript, position))
		) {
			if (filter(mapping.data)) {
				yield [sourceScript.fileName, sourceOffset];
			}
		}
	}
	else {
		for (const [fileName, map] of getMappers(targetScript, serviceScript.code)) {
			for (
				const [sourceOffset, mapping] of map.toSourceLocation(toCodeOffset(serviceScript, targetScript, position))
			) {
				if (filter(mapping.data)) {
					yield [fileName, sourceOffset];
				}
			}
		}
	}
}

export function toGeneratedRange(
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	sourceScript: ScriptVersion<string>,
	start: number,
	end: number,
	filter: (data: CodeInformation) => boolean,
) {
	for (const result of toGeneratedRanges(serviceScript, targetScript, sourceScript, start, end, filter)) {
		return result;
	}
}

export function* toGeneratedRanges(
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	sourceScript: ScriptVersion<string>,
	start: number,
	end: number,
	filter: (data: CodeInformation) => boolean,
) {
	const map = getMapper(targetScript, serviceScript.code, sourceScript.fileName);
	for (const [generateStart, generateEnd] of map.toGeneratedRange(start, end, true, filter)) {
		yield [
			generateStart + getMappingOffset(serviceScript, targetScript),
			generateEnd + getMappingOffset(serviceScript, targetScript),
		] as const;
	}
}

export function toGeneratedOffset(
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	sourceScript: ScriptVersion<string>,
	position: number,
	filter: (data: CodeInformation) => boolean,
) {
	for (
		const [generateOffset] of toGeneratedOffsets(serviceScript, targetScript, sourceScript, position, filter)
	) {
		return generateOffset;
	}
}

export function* toGeneratedOffsets(
	serviceScript: TypeScriptServiceScript,
	targetScript: TargetScript,
	sourceScript: ScriptVersion<string>,
	position: number,
	filter: (data: CodeInformation) => boolean,
) {
	const map = getMapper(targetScript, serviceScript.code, sourceScript.fileName);
	for (const [generateOffset, mapping] of map.toGeneratedLocation(position)) {
		if (filter(mapping.data)) {
			yield [generateOffset + getMappingOffset(serviceScript, targetScript), mapping] as const;
		}
	}
}

/** `targetScript` is the script that `serviceScript` was read from. */
export function getMappingOffset(serviceScript: TypeScriptServiceScript, targetScript: TargetScript) {
	if (serviceScript.preventLeadingOffset) {
		return 0;
	}
	return targetScript.snapshot.getLength();
}

/**
 * The offset in the code of `serviceScript` of a position in the text that TypeScript has for it.
 *
 * In that text, blank text as long as the source file comes before the code, unless the plugin prevents it. A position in
 * the blank text is the start of the code: TypeScript adds the first import of a file at offset 0.
 */
export function toCodeOffset(serviceScript: TypeScriptServiceScript, targetScript: TargetScript, position: number) {
	return Math.max(position - getMappingOffset(serviceScript, targetScript), 0);
}
