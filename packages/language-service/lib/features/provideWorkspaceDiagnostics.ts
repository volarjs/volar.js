import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { getPlugins } from '../utils/featureWorkers';
import { transformDiagnostic } from './provideDiagnostics';

export function register(context: LanguageServiceContext) {
	return async (token = NoneCancellationToken) => {
		const reports: vscode.WorkspaceFullDocumentDiagnosticReport[] = [];

		for (const plugin of getPlugins(context, capabilities => capabilities.diagnosticProvider?.workspaceDiagnostics)) {
			if (token.isCancellationRequested) {
				break;
			}
			for (const report of await plugin[1].provideWorkspaceDiagnostics?.(token) ?? []) {
				const embedded = context.getEmbeddedDocument(URI.parse(report.uri));
				reports.push({
					...report,
					uri: embedded?.source.uri ?? report.uri,
					// the version of an embedded document is not one that the editor knows
					version: embedded ? null : report.version,
					items: report.items
						.map(error => transformDiagnostic(context, error, embedded))
						.filter(error => !!error),
				});
			}
		}

		return mergeWorkspaceDiagnostics(reports);
	};
}

/** One report for each file: of two reports for the same file, an editor shows the last one only. */
export function mergeWorkspaceDiagnostics(reports: vscode.WorkspaceFullDocumentDiagnosticReport[]) {
	const merged = new Map<string, vscode.WorkspaceFullDocumentDiagnosticReport>();
	for (const report of reports) {
		const other = merged.get(report.uri);
		merged.set(
			report.uri,
			other
				? { ...other, items: dedupe.withDiagnostics([...other.items, ...report.items]) }
				: report,
		);
	}
	return [...merged.values()];
}
