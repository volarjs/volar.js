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
