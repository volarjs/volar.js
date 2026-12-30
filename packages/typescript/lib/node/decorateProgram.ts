import type { Language } from '@volar/language-core';
import type * as ts from 'typescript';
import { getCheckedFile, getDiagnosticFile, transformDiagnostic } from './transform';
import { getServiceScript } from './utils';

export function decorateProgram(language: Language<string>, program: ts.Program) {
	const emit = program.emit;

	// for tsc --noEmit
	const getSyntacticDiagnostics = program.getSyntacticDiagnostics;
	const getSemanticDiagnostics = program.getSemanticDiagnostics;
	const getGlobalDiagnostics = program.getGlobalDiagnostics;
	const getDeclarationDiagnostics = program.getDeclarationDiagnostics;
	const getSourceFileByPath = program.getSourceFileByPath;

	// for tsc --noEmit --watch
	// @ts-ignore
	const getBindAndCheckDiagnostics = program.getBindAndCheckDiagnostics;

	program.emit = (targetSourceFile, ...rest) => {
		const result = emit(targetSourceFile && getCheckedFile(targetSourceFile), ...rest);
		return {
			...result,
			diagnostics: result.diagnostics
				.map(d => transformDiagnostic(language, d, program, true))
				.filter(d => !!d),
		};
	};
	program.getSyntacticDiagnostics = (sourceFile, cancellationToken) => {
		if (!sourceFile) {
			return getSyntacticDiagnostics(undefined, cancellationToken)
				.map(d => transformDiagnostic(language, d, program, true))
				.filter(d => !!d);
		}
		else {
			const [serviceScript, targetScript, sourceScript] = getServiceScript(language, sourceFile.fileName);
			const actualSourceFile = targetScript ? program.getSourceFile(targetScript.id) : sourceFile;
			return getSyntacticDiagnostics(actualSourceFile, cancellationToken)
				.map(d => transformDiagnostic(language, d, program, true))
				.filter(d => !!d)
				.filter(d => !serviceScript || !d.file || language.scripts.get(d.file.fileName) === sourceScript);
		}
	};
	program.getSemanticDiagnostics = (sourceFile, cancellationToken) => {
		if (!sourceFile) {
			return getSemanticDiagnostics(undefined, cancellationToken)
				.map(d => transformDiagnostic(language, d, program, true))
				.filter(d => !!d);
		}
		else {
			const [serviceScript, targetScript, sourceScript] = getServiceScript(language, sourceFile.fileName);
			const actualSourceFile = targetScript ? program.getSourceFile(targetScript.id) : sourceFile;
			return getSemanticDiagnostics(actualSourceFile, cancellationToken)
				.map(d => transformDiagnostic(language, d, program, true))
				.filter(d => !!d)
				.filter(d => !serviceScript || !d.file || language.scripts.get(d.file.fileName) === sourceScript);
		}
	};
	program.getGlobalDiagnostics = cancellationToken => {
		return getGlobalDiagnostics(cancellationToken)
			.map(d => transformDiagnostic(language, d, program, true))
			.filter(d => !!d);
	};
	// @ts-ignore
	program.getBindAndCheckDiagnostics = (sourceFile, cancellationToken) => {
		if (!sourceFile) {
			return (getBindAndCheckDiagnostics as typeof getSyntacticDiagnostics)(undefined, cancellationToken)
				.map(d => transformDiagnostic(language, d, program, true))
				.filter(d => !!d);
		}
		else {
			const [serviceScript, targetScript, sourceScript] = getServiceScript(language, sourceFile.fileName);
			const actualSourceFile = targetScript ? program.getSourceFile(targetScript.id) : sourceFile;
			return (getBindAndCheckDiagnostics as typeof getSyntacticDiagnostics)(actualSourceFile, cancellationToken)
				.map(d => transformDiagnostic(language, d, program, true))
				.filter(d => !!d)
				.filter(d => !serviceScript || !d.file || language.scripts.get(d.file.fileName) === sourceScript);
		}
	};

	program.getDeclarationDiagnostics = (sourceFile, cancellationToken) =>
		getDeclarationDiagnostics(sourceFile && getCheckedFile(sourceFile), cancellationToken);

	// TypeScript looks up the files of the diagnostics in the build info with this, whose positions are those of the source file.
	// It asks for the files to check and emit in the same way, and gives them to the functions of the program.
	program.getSourceFileByPath = path => {
		const sourceFile = getSourceFileByPath(path);
		return sourceFile && getDiagnosticFile(language, sourceFile);
	};
}
