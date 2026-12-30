import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { workspaceFeatureWorker } from '../utils/featureWorkers';
import { transformDiagnostic } from './provideDiagnostics';

export function register(createContext: () => LanguageServiceContext) {
	return async (token = NoneCancellationToken) => {
		const reports: vscode.WorkspaceFullDocumentDiagnosticReport[] = [];

		await workspaceFeatureWorker(
			createContext,
			capabilities => capabilities.diagnosticProvider?.workspaceDiagnostics,
			token,
			plugin => plugin.provideWorkspaceDiagnostics?.(token),
			(embeddedReports, context) => {
				for (const report of embeddedReports) {
					const uri = URI.parse(report.uri);
					const embedded = context.getEmbeddedDocument(uri);

					// of a code that the file does not have any more
					if (!embedded && context.decodeEmbeddedDocumentUri(uri)) {
						continue;
					}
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
			},
		);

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
