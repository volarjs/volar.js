import type * as ts from 'typescript';
import type { ServiceScriptReader } from './serviceScripts';
import { getCheckedFile, getDiagnosticFile, transformDiagnostic } from './transform';

export function decorateProgram(getServiceScript: ServiceScriptReader, program: ts.Program) {
	const emit = program.emit;

	// for tsc --noEmit
	const getSyntacticDiagnostics = program.getSyntacticDiagnostics;
	const getSemanticDiagnostics = program.getSemanticDiagnostics;
	const getGlobalDiagnostics = program.getGlobalDiagnostics;
	const getOptionsDiagnostics = program.getOptionsDiagnostics;
	const getDeclarationDiagnostics = program.getDeclarationDiagnostics;
	const getSourceFileByPath = program.getSourceFileByPath;

	// for tsc --noEmit --watch
	// @ts-ignore
	const getBindAndCheckDiagnostics = program.getBindAndCheckDiagnostics;
	// A builder program asks for the errors about the files of the program itself, such as one that the project does not list.
	// @ts-ignore
	const getProgramDiagnostics = program.getProgramDiagnostics;

	// With `noEmitOnError`, TypeScript emits nothing if a function of this program gives an error, and `emit` gives it again.
	const mappedDiagnostics = new WeakSet<ts.Diagnostic>();

	program.emit = (targetSourceFile, ...rest) => {
		const result = emit(targetSourceFile && getCheckedFile(targetSourceFile), ...rest);
		return {
			...result,
			// The errors of the declaration files. With `noEmitOnError`, those of the check too, which are mapped already.
			diagnostics: mapDiagnostics(result.diagnostics, true),
		};
	};
	program.getSyntacticDiagnostics = decorateGetDiagnostics(getSyntacticDiagnostics);
	program.getSemanticDiagnostics = decorateGetDiagnostics(getSemanticDiagnostics);
	program.getGlobalDiagnostics = cancellationToken => mapDiagnostics(getGlobalDiagnostics(cancellationToken));
	program.getOptionsDiagnostics = cancellationToken => mapDiagnostics(getOptionsDiagnostics(cancellationToken));
	// @ts-ignore
	program.getBindAndCheckDiagnostics = decorateGetDiagnostics(getBindAndCheckDiagnostics);
	// @ts-ignore
	program.getProgramDiagnostics = decorateGetDiagnostics(getProgramDiagnostics, true);
	program.getDeclarationDiagnostics = decorateGetDiagnostics(getDeclarationDiagnostics, true);

	// TypeScript looks up the files of the diagnostics in the build info with this, whose positions are those of the source file.
	// It asks for the files to check and emit in the same way, and gives them to the functions of the program.
	program.getSourceFileByPath = path => {
		const sourceFile = getSourceFileByPath(path);
		return sourceFile && getDiagnosticFile(getServiceScript, sourceFile);
	};

	/**
	 * An error that has a place only in the generated code is left out, or with `atStart` given at the start of the source file: that
	 * no declaration file can be written for it, or that it imports a file which is not in the project, is true for all of it.
	 */
	function mapDiagnostics<T extends ts.Diagnostic>(diagnostics: readonly T[], atStart = false) {
		const result: T[] = [];
		for (const diagnostic of diagnostics) {
			let mapped: T | undefined = mappedDiagnostics.has(diagnostic)
				? diagnostic
				: transformDiagnostic(getServiceScript, diagnostic, program, true);
			if (!mapped && atStart) {
				mapped = {
					// For its related information.
					...transformDiagnostic(getServiceScript, { ...diagnostic, file: undefined }, program, true)!,
					file: getDiagnosticFile(getServiceScript, diagnostic.file!),
					start: 0,
					length: 0,
				};
			}
			if (mapped) {
				mappedDiagnostics.add(mapped);
				result.push(mapped);
			}
		}
		return result;
	}

	function decorateGetDiagnostics<T extends ts.Diagnostic>(
		getDiagnostics: (sourceFile?: ts.SourceFile, cancellationToken?: ts.CancellationToken) => readonly T[],
		atStart?: boolean,
	): typeof getDiagnostics {
		return (sourceFile, cancellationToken) => {
			if (!sourceFile) {
				return mapDiagnostics(getDiagnostics(undefined, cancellationToken), atStart);
			}
			const [serviceScript, targetScript, sourceScript] = getServiceScript(sourceFile.fileName);
			const actualSourceFile = targetScript ? program.getSourceFile(targetScript.id) : sourceFile;
			return mapDiagnostics(getDiagnostics(actualSourceFile, cancellationToken), atStart)
				// An error that belongs to no file, such as a global type that is missing, is found by the check of a file.
				.filter(d => !serviceScript || !d.file || getServiceScript(d.file.fileName)[2] === sourceScript);
		};
	}
}
