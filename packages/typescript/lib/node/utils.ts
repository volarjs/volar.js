import type * as ts from 'typescript';

export function fixupImpliedNodeFormatForFile(
	ts: typeof import('typescript'),
	pluginExtensions: string[],
	sourceFile: ts.SourceFile,
	packageJsonInfoCache: ts.PackageJsonInfoCache | undefined,
	host: ts.ModuleResolutionHost,
	options: ts.CompilerOptions,
) {
	if (sourceFile.impliedNodeFormat !== undefined || !pluginExtensions.some(ext => sourceFile.fileName.endsWith(ext))) {
		return;
	}
	// https://github.com/microsoft/TypeScript/blob/669c25c091ad4d32298d0f33b0e4e681d46de3ea/src/compiler/program.ts#L1354
	const validExts = ['.d.ts', '.ts', '.tsx', '.js', '.jsx'];
	if (validExts.some(ext => sourceFile.fileName.endsWith(ext))) {
		return;
	}
	const asTs = sourceFile.fileName + '.ts';
	// Use getImpliedNodeFormatForFileWorker instead of getImpliedNodeFormatForFile for runTsc() compatibility
	const impliedNodeFormat = (ts as any).getImpliedNodeFormatForFileWorker?.(
		asTs,
		packageJsonInfoCache,
		host,
		options,
	)?.impliedNodeFormat;
	if (impliedNodeFormat === undefined) {
		return;
	}
	sourceFile.impliedNodeFormat = impliedNodeFormat;
	return () => sourceFile.impliedNodeFormat = undefined;
}

/**
 * A snapshot that keeps its text only: made here, it keeps no scope of what generated the text.
 */
export function createTextSnapshot(text: string): ts.IScriptSnapshot {
	return {
		getText: (start, end) => text.substring(start, end),
		getLength: () => text.length,
		getChangeRange: oldSnapshot => getChangeRange(oldSnapshot.getText(0, oldSnapshot.getLength()), text),
	};
}

/** The same for the same text. It is not empty: that is the version of a file which does not exist. */
export function getTextVersion(ts: typeof import('typescript'), text: string) {
	// `createHash` is optional in a system, and a browser has none: the text itself is the version then.
	return ts.sys?.createHash?.(text) ?? `text:${text}`;
}

function getChangeRange(oldText: string, newText: string): ts.TextChangeRange {
	const length = Math.min(oldText.length, newText.length);
	let start = 0;
	while (start < length && oldText[start] === newText[start]) {
		start++;
	}
	let end = 0;
	while (end < length - start && oldText[oldText.length - end - 1] === newText[newText.length - end - 1]) {
		end++;
	}
	return {
		span: { start, length: oldText.length - end - start },
		newLength: newText.length - end - start,
	};
}
