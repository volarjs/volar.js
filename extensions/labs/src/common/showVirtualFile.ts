import type { HoverParams, SelectionRangeParams } from '@volar/language-server';
import { SpanMap, SpanMapFeature, SpanMapKind, type SpanMapSegment } from '@volar/source-map';
import { type DocumentDiagnosticParams, type LabsInfo, TextDocument } from '@volar/vscode';
import * as vscode from 'vscode';
import { VOLAR_VIRTUAL_CODE_SCHEME } from '../views/virtualCodesView';

const mappingDecorationType = vscode.window.createTextEditorDecorationType({
	borderWidth: '0.5px',
	borderStyle: 'solid',
});
const mappingSelectionDecorationType = vscode.window.createTextEditorDecorationType({
	borderWidth: '1px',
	borderStyle: 'solid',
	borderColor: 'darkorange',
});
const mappingCursorDecorationType = vscode.window.createTextEditorDecorationType({
	borderWidth: '1px',
	borderStyle: 'solid',
	borderColor: 'darkorange',
	backgroundColor: 'darkorange',
});

export const sourceDocUriToVirtualDocUris = new Map<string, Set<string>>();

export const virtualDocUriToSourceDocUri = new Map<string, { fileUri: string; virtualCodeId?: string }>();

export function activate(extensions: vscode.Extension<LabsInfo>[]) {
	const subscriptions: vscode.Disposable[] = [];
	const docChangeEvent = new vscode.EventEmitter<vscode.Uri>();
	const virtualUriToSourceMap = new Map<string, [sourceUri: string, map: SpanMap]>();
	const virtualDocuments = new Map<string, TextDocument>();
	const diagnosticCollection = vscode.languages.createDiagnosticCollection('volar-labs');

	let updateVirtualDocument: ReturnType<typeof setTimeout> | undefined;
	let updateDecorationsTimeout: ReturnType<typeof setTimeout> | undefined;

	subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(updateDecorations),
		vscode.window.onDidChangeTextEditorSelection(updateDecorations),
		vscode.window.onDidChangeVisibleTextEditors(updateDecorations),
		vscode.workspace.onDidChangeTextDocument(e => {
			if (sourceDocUriToVirtualDocUris.has(e.document.uri.toString())) {
				const virtualUris = sourceDocUriToVirtualDocUris.get(e.document.uri.toString());
				clearTimeout(updateVirtualDocument);
				updateVirtualDocument = setTimeout(() => {
					virtualUris?.forEach(uri => {
						docChangeEvent.fire(vscode.Uri.parse(uri));
					});
				}, 100);
			}
		}),
		vscode.languages.registerHoverProvider({ scheme: VOLAR_VIRTUAL_CODE_SCHEME }, {
			async provideHover(document, position) {
				const clientId = document.uri.authority;
				const info = extensions.find(extension =>
					extension.exports.volarLabs.languageClients.some(client =>
						// @ts-expect-error
						client._id.toLowerCase() === clientId.toLowerCase()
					)
				)?.exports;
				if (info) {
					for (const client of info.volarLabs.languageClients) {
						const result = await client.sendRequest(
							info.volarLabs.languageServerProtocol.HoverRequest.type,
							{
								textDocument: {
									uri: client.code2ProtocolConverter.asUri(getEmbeddedDocumentUri(document.uri)),
								},
								position: client.code2ProtocolConverter.asPosition(position),
							} satisfies HoverParams,
						);
						if (result) {
							return client.protocol2CodeConverter.asHover(result);
						}
					}
				}
			},
		}),
		vscode.languages.registerSelectionRangeProvider({ scheme: VOLAR_VIRTUAL_CODE_SCHEME }, {
			async provideSelectionRanges(document, positions) {
				const clientId = document.uri.authority;
				const info = extensions.find(extension =>
					extension.exports.volarLabs.languageClients.some(client =>
						// @ts-expect-error
						client._id.toLowerCase() === clientId.toLowerCase()
					)
				)?.exports;
				if (info) {
					for (const client of info.volarLabs.languageClients) {
						const result = await client.sendRequest(
							info.volarLabs.languageServerProtocol.SelectionRangeRequest.type,
							{
								textDocument: {
									uri: client.code2ProtocolConverter.asUri(getEmbeddedDocumentUri(document.uri)),
								},
								positions: await client.code2ProtocolConverter.asPositions(positions),
							} satisfies SelectionRangeParams,
						);
						if (result) {
							return client.protocol2CodeConverter.asSelectionRanges(result);
						}
					}
				}
			},
		}),
		vscode.languages.registerHoverProvider({ scheme: VOLAR_VIRTUAL_CODE_SCHEME }, {
			provideHover(document: vscode.TextDocument, position: vscode.Position, _token: vscode.CancellationToken) {
				const source = virtualUriToSourceMap.get(document.uri.toString());
				if (!source) {
					return;
				}
				const [sourceUri, map] = source;
				const offset = document.offsetAt(position);
				const segment = map.segments.find(({ virtualStart, virtualEnd }) =>
					virtualStart <= offset && offset <= virtualEnd
				);
				if (!segment) {
					return;
				}
				return new vscode.Hover(
					[
						sourceUri,
						'',
						'',
						'```json',
						JSON.stringify(
							{ position: map.virtualToOriginalPosition(offset).position, segment: describeSegment(segment) },
							null,
							2,
						),
						'```',
					].join('\n'),
				);
			},
		}),
		vscode.workspace.registerTextDocumentContentProvider(
			VOLAR_VIRTUAL_CODE_SCHEME,
			{
				onDidChange: docChangeEvent.event,
				async provideTextDocumentContent(uri: vscode.Uri): Promise<string | undefined> {
					virtualUriToSourceMap.delete(uri.toString());

					const source = virtualDocUriToSourceDocUri.get(uri.toString());
					if (!source) {
						return;
					}

					const clientId = uri.authority;
					const info = extensions.find(extension =>
						extension.exports.volarLabs.languageClients.some(client =>
							// @ts-expect-error
							client._id.toLowerCase() === clientId.toLowerCase()
						)
					)?.exports;
					if (!info) {
						return;
					}

					const client = info.volarLabs.languageClients.find(
						// @ts-expect-error
						client => client._id.toLowerCase() === clientId.toLowerCase(),
					)!;
					const virtualCode = await client.sendRequest(
						info.volarLabs.languageServerProtocol.GetVirtualCodeRequest.type,
						source,
					);

					virtualUriToSourceMap.set(uri.toString(), [source.fileUri, new SpanMap(virtualCode.mappings)]);
					if (!sourceDocUriToVirtualDocUris.has(source.fileUri)) {
						sourceDocUriToVirtualDocUris.set(source.fileUri, new Set());
					}
					sourceDocUriToVirtualDocUris.get(source.fileUri)?.add(uri.toString());
					virtualDocuments.set(uri.toString(), TextDocument.create('', '', 0, virtualCode.content));

					clearTimeout(updateDecorationsTimeout);
					updateDecorationsTimeout = setTimeout(() => {
						updateDecorations();
						updateDiagnostic(uri, info);
					}, 100);

					return virtualCode.content;
				},
			},
		),
	);

	return vscode.Disposable.from(...subscriptions);

	async function updateDiagnostic(uri: vscode.Uri, info: LabsInfo) {
		const embeddedUri = getEmbeddedDocumentUri(uri);
		for (const client of info.volarLabs.languageClients) {
			const diagnostics = await client.sendRequest(
				info.volarLabs.languageServerProtocol.DocumentDiagnosticRequest.type,
				{
					textDocument: {
						uri: client.code2ProtocolConverter.asUri(embeddedUri),
					},
				} satisfies DocumentDiagnosticParams,
			);
			if (diagnostics.kind === 'full') {
				diagnosticCollection.set(uri, await client.protocol2CodeConverter.asDiagnostics(diagnostics.items));
			}
		}
	}

	function getEmbeddedDocumentUri(uri: vscode.Uri) {
		const { fileUri, virtualCodeId } = virtualDocUriToSourceDocUri.get(uri.toString())!;
		return virtualCodeId === undefined
			? vscode.Uri.parse(fileUri)
			: vscode.Uri.from({
				scheme: 'volar-embedded-content',
				path: `/${encodeURIComponent(virtualCodeId)}/${encodeURIComponent(fileUri)}`,
			});
	}

	function updateDecorations() {
		for (const [_, [sourceUri]] of virtualUriToSourceMap) {
			const sourceEditor = vscode.window.visibleTextEditors.find(editor =>
				editor.document.uri.toString() === sourceUri
			);
			if (sourceEditor) {
				sourceEditor.setDecorations(mappingDecorationType, []);
				sourceEditor.setDecorations(mappingSelectionDecorationType, []);
				sourceEditor.setDecorations(mappingCursorDecorationType, []);
			}
		}
		for (const [virtualUri, [sourceUri, map]] of virtualUriToSourceMap) {
			const virtualEditor = vscode.window.visibleTextEditors.find(editor =>
				editor.document.uri.toString() === virtualUri
			);
			let virtualRanges1: vscode.Range[] = [];
			let virtualRanges2: vscode.Range[] = [];
			let virtualRanges3: vscode.Range[] = [];

			if (virtualEditor) {
				const sourceEditor = vscode.window.visibleTextEditors.find(editor =>
					editor.document.uri.toString() === sourceUri
				);
				if (sourceEditor) {
					const toOriginalRange = (start: number, end: number) =>
						new vscode.Range(
							sourceEditor.document.positionAt(start),
							sourceEditor.document.positionAt(end),
						);
					const toVirtualRange = (start: number, end: number) =>
						new vscode.Range(
							getGeneratedPosition(virtualUri, start),
							getGeneratedPosition(virtualUri, end),
						);
					sourceEditor.setDecorations(
						mappingDecorationType,
						map.segments.map(segment => toOriginalRange(segment.originalStart, segment.originalEnd)),
					);
					virtualRanges1 = map.segments.map(segment => toVirtualRange(segment.virtualStart, segment.virtualEnd));

					/**
					 * selection
					 */
					if (vscode.window.activeTextEditor) {
						const selection = vscode.window.activeTextEditor.selection;
						const startOffset = vscode.window.activeTextEditor.document.offsetAt(selection.start);
						const endOffset = vscode.window.activeTextEditor.document.offsetAt(selection.end);

						const side = vscode.window.activeTextEditor === sourceEditor ? 'original' : 'virtual';
						if (side === 'original' || vscode.window.activeTextEditor === virtualEditor) {
							const selected = map.segments.filter(segment =>
								segment[`${side}Start`] <= startOffset && startOffset <= segment[`${side}End`]
							);
							const originalSegments = selected.map(segment =>
								toOriginalRange(segment.originalStart, segment.originalEnd)
							);
							const mappedRanges = selected.map(segment => mapSelection(segment, side, startOffset, endOffset));

							sourceEditor.setDecorations(mappingSelectionDecorationType, originalSegments);
							virtualRanges2 = selected.map(segment => toVirtualRange(segment.virtualStart, segment.virtualEnd));

							if (side === 'original') {
								virtualRanges3 = mappedRanges.map(([start, end]) => toVirtualRange(start, end));
								if (virtualRanges3.length) {
									virtualEditor.revealRange(virtualRanges3[0]);
								}
							}
							else {
								const originalRanges = mappedRanges.map(([start, end]) => toOriginalRange(start, end));
								sourceEditor.setDecorations(mappingCursorDecorationType, originalRanges);
								if (originalRanges.length) {
									sourceEditor.revealRange(originalRanges[0]);
								}
							}
						}
					}
				}
				virtualEditor.setDecorations(mappingDecorationType, virtualRanges1);
				virtualEditor.setDecorations(mappingSelectionDecorationType, virtualRanges2);
				virtualEditor.setDecorations(mappingCursorDecorationType, virtualRanges3);
			}
		}
	}

	function getGeneratedPosition(virtualUri: string, offset: number) {
		const document = virtualDocuments.get(virtualUri)!;
		const position = document.positionAt(offset);
		return new vscode.Position(position.line, position.character);
	}
}

/** The other side of a selection that starts in `segment`; only its start, if it ends outside of it. */
function mapSelection(segment: SpanMapSegment, side: 'original' | 'virtual', start: number, end: number) {
	const otherSide = side === 'original' ? 'virtual' : 'original';
	const from = segment[`${side}Start`];
	const to = segment[`${side}End`];
	const otherFrom = segment[`${otherSide}Start`];
	const otherTo = segment[`${otherSide}End`];
	const mapOffset = (offset: number) => {
		if (segment.kind === SpanMapKind.Verbatim) {
			return Math.min(otherFrom + offset - from, otherTo);
		}
		return offset === to && offset !== from ? otherTo : otherFrom;
	};
	return [mapOffset(start), mapOffset(end <= to ? end : start)];
}

function describeSegment(segment: SpanMapSegment) {
	return {
		...segment,
		kind: SpanMapKind[segment.kind],
		features: describeFeatures(segment.features ?? SpanMapFeature.All),
	};
}

function describeFeatures(features: SpanMapFeature) {
	if (features === SpanMapFeature.All || features === SpanMapFeature.None) {
		return SpanMapFeature[features];
	}
	const names: string[] = [];
	for (let bit = 1; bit < SpanMapFeature.All; bit <<= 1) {
		if (features & bit) {
			names.push(SpanMapFeature[bit]);
		}
	}
	return names;
}
