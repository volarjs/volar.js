import type * as ts from 'typescript';
import type { ServiceScriptReader } from './serviceScripts';
import { fillSourceFileText, transformDiagnostic } from './transform';

export function decorateProgram(getServiceScript: ServiceScriptReader, program: ts.Program) {
	const emit = program.emit;

	// for tsc --noEmit
	const getSyntacticDiagnostics = program.getSyntacticDiagnostics;
	const getSemanticDiagnostics = program.getSemanticDiagnostics;
	const getGlobalDiagnostics = program.getGlobalDiagnostics;
	const getSourceFileByPath = program.getSourceFileByPath;

	// for tsc --noEmit --watch
	// @ts-ignore
	const getBindAndCheckDiagnostics = program.getBindAndCheckDiagnostics;

	program.emit = (...args) => {
		const result = emit(...args);
		return {
			...result,
			diagnostics: result.diagnostics
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d),
		};
	};
	program.getSyntacticDiagnostics = (sourceFile, cancellationToken) => {
		if (!sourceFile) {
			return getSyntacticDiagnostics(undefined, cancellationToken)
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d);
		}
		else {
			const [serviceScript, targetScript, sourceScript] = getServiceScript(sourceFile.fileName);
			const actualSourceFile = targetScript ? program.getSourceFile(targetScript.id) : sourceFile;
			return getSyntacticDiagnostics(actualSourceFile, cancellationToken)
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d)
				.filter(d => !serviceScript || !d.file || getServiceScript(d.file.fileName)[2] === sourceScript);
		}
	};
	program.getSemanticDiagnostics = (sourceFile, cancellationToken) => {
		if (!sourceFile) {
			return getSemanticDiagnostics(undefined, cancellationToken)
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d);
		}
		else {
			const [serviceScript, targetScript, sourceScript] = getServiceScript(sourceFile.fileName);
			const actualSourceFile = targetScript ? program.getSourceFile(targetScript.id) : sourceFile;
			return getSemanticDiagnostics(actualSourceFile, cancellationToken)
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d)
				.filter(d => !serviceScript || !d.file || getServiceScript(d.file.fileName)[2] === sourceScript);
		}
	};
	program.getGlobalDiagnostics = cancellationToken => {
		return getGlobalDiagnostics(cancellationToken)
			.map(d => transformDiagnostic(getServiceScript, d, program, true))
			.filter(d => !!d);
	};
	// @ts-ignore
	program.getBindAndCheckDiagnostics = (sourceFile, cancellationToken) => {
		if (!sourceFile) {
			return (getBindAndCheckDiagnostics as typeof getSyntacticDiagnostics)(undefined, cancellationToken)
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d);
		}
		else {
			const [serviceScript, targetScript, sourceScript] = getServiceScript(sourceFile.fileName);
			const actualSourceFile = targetScript ? program.getSourceFile(targetScript.id) : sourceFile;
			return (getBindAndCheckDiagnostics as typeof getSyntacticDiagnostics)(actualSourceFile, cancellationToken)
				.map(d => transformDiagnostic(getServiceScript, d, program, true))
				.filter(d => !!d)
				.filter(d => !serviceScript || getServiceScript(d.file.fileName)[2] === sourceScript);
		}
	};

	// fix https://github.com/vuejs/language-tools/issues/4099 with `incremental`
	program.getSourceFileByPath = path => {
		const sourceFile = getSourceFileByPath(path);
		if (sourceFile) {
			fillSourceFileText(getServiceScript, sourceFile);
		}
		return sourceFile;
	};
}
