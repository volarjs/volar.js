import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import { transformDiagnostic } from './provideDiagnostics';

export function register(context: LanguageServiceContext) {
	return async (token = NoneCancellationToken) => {
		const reports: vscode.WorkspaceDocumentDiagnosticReport[] = [];

		for (const plugin of context.plugins) {
			if (context.disabledServicePlugins.has(plugin[1])) {
				continue;
			}
			if (token.isCancellationRequested) {
				break;
			}
			for (const report of await plugin[1].provideWorkspaceDiagnostics?.(token) ?? []) {
				const embedded = context.getEmbeddedDocument(URI.parse(report.uri));
				const file = {
					uri: embedded?.source.uri ?? report.uri,
					// the version of an embedded document is not one that the editor knows
					version: embedded ? null : report.version,
				};
				reports.push(
					report.kind === 'unchanged'
						? { ...report, ...file }
						: {
							...report,
							...file,
							items: report.items
								.map(error =>
									transformDiagnostic(context, error, embedded && [embedded.source, embedded.document, embedded.map])
								)
								.filter(error => !!error),
						},
				);
			}
		}

		return mergeWorkspaceDiagnostics(reports);
	};
}

/** One report for each file: of two reports for the same file, an editor shows the last one only. */
export function mergeWorkspaceDiagnostics(reports: vscode.WorkspaceDocumentDiagnosticReport[]) {
	const merged = new Map<string, vscode.WorkspaceDocumentDiagnosticReport>();
	for (const report of reports) {
		const other = merged.get(report.uri);
		if (other?.kind !== 'full') {
			merged.set(report.uri, report);
		}
		// one that is unchanged has nothing to add
		else if (report.kind === 'full') {
			merged.set(report.uri, { ...other, items: dedupe.withDiagnostics([...other.items, ...report.items]) });
		}
	}
	return [...merged.values()];
}
