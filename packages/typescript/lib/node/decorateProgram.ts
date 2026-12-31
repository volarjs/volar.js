import type * as ts from 'typescript';
import type { ServiceScriptReader } from './serviceScripts';
import { getCheckedFile, getDiagnosticFile, transformDiagnostic } from './transform';

export function decorateProgram(getServiceScript: ServiceScriptReader, program: ts.Program) {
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
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d),
		};
	};
	program.getSyntacticDiagnostics = decorateGetDiagnostics(getSyntacticDiagnostics);
	program.getSemanticDiagnostics = decorateGetDiagnostics(getSemanticDiagnostics);
	program.getGlobalDiagnostics = cancellationToken => {
		return getGlobalDiagnostics(cancellationToken)
			.map(d => transformDiagnostic(getServiceScript, d, program, true))
			.filter(d => !!d);
	};
	// @ts-ignore
	program.getBindAndCheckDiagnostics = decorateGetDiagnostics(getBindAndCheckDiagnostics);

	program.getDeclarationDiagnostics = (sourceFile, cancellationToken) =>
		getDeclarationDiagnostics(sourceFile && getCheckedFile(sourceFile), cancellationToken);

	// TypeScript looks up the files of the diagnostics in the build info with this, whose positions are those of the source file.
	// It asks for the files to check and emit in the same way, and gives them to the functions of the program.
	program.getSourceFileByPath = path => {
		const sourceFile = getSourceFileByPath(path);
		return sourceFile && getDiagnosticFile(getServiceScript, sourceFile);
	};

	function decorateGetDiagnostics<T extends ts.Diagnostic>(
		getDiagnostics: (sourceFile?: ts.SourceFile, cancellationToken?: ts.CancellationToken) => readonly T[],
	): typeof getDiagnostics {
		return (sourceFile, cancellationToken) => {
			if (!sourceFile) {
				return getDiagnostics(undefined, cancellationToken)
					.map(d => transformDiagnostic(getServiceScript, d, program, true))
					.filter(d => !!d);
			}
			const [serviceScript, targetScript, sourceScript] = getServiceScript(sourceFile.fileName);
			const actualSourceFile = targetScript ? program.getSourceFile(targetScript.id) : sourceFile;
			return getDiagnostics(actualSourceFile, cancellationToken)
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d)
				// An error that belongs to no file, such as a global type that is missing, is found by the check of a file.
				.filter(d => !serviceScript || !d.file || getServiceScript(d.file.fileName)[2] === sourceScript);
		};
	}
}
