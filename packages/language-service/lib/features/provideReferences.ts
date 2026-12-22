import { getLinkedCodeMap, isReferencesEnabled } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import * as dedupe from '../utils/dedupe';
import {
	forEachMappedScript,
	getGeneratedPositions,
	getLinkedCodePositions,
	getSourceRange,
	languageFeatureWorker,
} from '../utils/featureWorkers';

export function register(context: LanguageServiceContext) {
	return (
		uri: URI,
		position: vscode.Position,
		referenceContext: vscode.ReferenceContext,
		token = NoneCancellationToken,
	) => {
		return languageFeatureWorker(
			context,
			uri,
			() => position,
			docs => getGeneratedPositions(docs, position, isReferencesEnabled),
			async (plugin, document, position) => {
				if (token.isCancellationRequested) {
					return;
				}

				const recursiveChecker = dedupe.createLocationSet();
				const result: vscode.Location[] = [];

				await withLinkedCode(document, position);

				return result;

				async function withLinkedCode(document: TextDocument, position: vscode.Position) {
					if (!plugin[1].provideReferences) {
						return;
					}

					if (recursiveChecker.has({ uri: document.uri, range: { start: position, end: position } })) {
						return;
					}

					recursiveChecker.add({ uri: document.uri, range: { start: position, end: position } });

					const references = await plugin[1].provideReferences(document, position, referenceContext, token) ?? [];

					for (const reference of references) {
						let foundMirrorPosition = false;

						recursiveChecker.add({
							uri: reference.uri,
							range: { start: reference.range.start, end: reference.range.start },
						});

						const embedded = context.getEmbeddedDocument(URI.parse(reference.uri));
						const linkedCodeMap = embedded && getLinkedCodeMap(embedded.code);

						if (embedded && linkedCodeMap) {
							const embeddedDocument = embedded.document;
							for (const linkedPos of getLinkedCodePositions(embeddedDocument, linkedCodeMap, reference.range.start)) {
								if (recursiveChecker.has({ uri: embeddedDocument.uri, range: { start: linkedPos, end: linkedPos } })) {
									continue;
								}

								foundMirrorPosition = true;

								await withLinkedCode(embeddedDocument, linkedPos);
							}
						}

						if (!foundMirrorPosition) {
							result.push(reference);
						}
					}
				}
			},
			data => {
				const results: vscode.Location[] = [];

				for (const reference of data) {
					const embedded = context.getEmbeddedDocument(URI.parse(reference.uri));

					if (embedded) {
						for (const docs of forEachMappedScript(context, embedded)) {
							const [sourceDocument] = docs;
							const range = getSourceRange(docs, reference.range, isReferencesEnabled);
							if (range) {
								results.push({
									uri: sourceDocument.uri,
									range,
								});
							}
						}
					}
					else {
						results.push(reference);
					}
				}

				return results;
			},
			arr => dedupe.withLocations(arr.flat()),
		);
	};
}
