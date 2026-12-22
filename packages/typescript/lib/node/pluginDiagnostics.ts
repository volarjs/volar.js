import { getDiagnosticSource } from '@volar/language-core';
import type * as ts from 'typescript';
import type { TargetScript } from './serviceScripts';

const pluginDiagnostics = new WeakMap<TargetScript, ts.DiagnosticWithLocation[]>();

/**
 * The errors that the language plugin found in a file, as TypeScript has the syntax errors of its own files.
 */
export function getPluginDiagnostics(
	ts: typeof import('typescript'),
	script: TargetScript | undefined,
): ts.DiagnosticWithLocation[] {
	if (!script?.generated?.diagnostics.length) {
		return [];
	}
	let diagnostics = pluginDiagnostics.get(script);
	if (!diagnostics) {
		const { fileName, languageId, snapshot, generated } = script;
		const source = getDiagnosticSource(generated.languagePlugin, languageId);
		// The source file of the program has the generated code, not always after a text with the same lines.
		const file = ts.createSourceFile(
			fileName,
			snapshot.getText(0, snapshot.getLength()),
			99 satisfies ts.ScriptTarget.Latest,
			false,
			6 satisfies ts.ScriptKind.JSON,
		);
		diagnostics = generated.diagnostics.map(diagnostic => ({
			...diagnostic,
			category: 1 satisfies ts.DiagnosticCategory.Error,
			source,
			file,
		}));
		pluginDiagnostics.set(script, diagnostics);
	}
	return diagnostics;
}
