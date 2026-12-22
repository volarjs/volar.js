import {
	findOverlapCodeRange,
	forEachEmbeddedCode,
	isFormattingEnabled,
	type Mapper,
	SpanMapFeature,
	type VirtualCode,
} from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import { withText } from '../sourceScript';
import type { EmbeddedCodeFormattingOptions, EmbeddedDocument, LanguageServiceContext, SourceScript } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getGeneratedPositions, getSourceRange } from '../utils/featureWorkers';

export function register(context: LanguageServiceContext) {
	return async (
		uri: URI,
		options: vscode.FormattingOptions,
		range: vscode.Range | undefined,
		onTypeParams: {
			ch: string;
			position: vscode.Position;
		} | undefined,
		token = NoneCancellationToken,
	) => {
		const sourceScript = context.getScript(uri);
		if (!sourceScript) {
			return;
		}

		const { document } = sourceScript;

		range ??= {
			start: document.positionAt(0),
			end: document.positionAt(document.getText().length),
		};

		if (!sourceScript.generated) {
			return onTypeParams
				? await tryFormat(document, undefined, 0, onTypeParams.position, onTypeParams.ch)
				: await tryFormat(document, undefined, 0, range);
		}

		const embeddedRanges = new Map<string, { start: number; end: number }>(); // TODO: Formatting of upper-level virtual code may cause offset of lower-level selection range
		const formattedRanges = new Map<string, [start: number, end: number][]>();
		const sourceText = document.getText();
		const startOffset = document.offsetAt(range.start);
		const endOffset = document.offsetAt(range.end);

		for (const [id, { document, map }] of sourceScript.generated.embeddedDocuments) {
			const embeddedRange = findOverlapCodeRange(startOffset, endOffset, map, SpanMapFeature.Formatting);
			if (embeddedRange) {
				if (embeddedRange.start === map.segments[0].virtualStart) {
					embeddedRange.start = 0;
				}
				const lastSegment = map.segments[map.segments.length - 1];
				if (
					embeddedRange.end === lastSegment.virtualEnd
				) {
					embeddedRange.end = document.getText().length;
				}
				embeddedRanges.set(id, embeddedRange);
				formattedRanges.set(id, getFormattedRanges(map, startOffset, endOffset));
			}
		}

		// Each level is formatted in the text that the levels before it left.
		let tempScript = sourceScript;
		let current: EmbeddedDocument[] = [];

		for (
			let depth = 0;
			(current = getEmbeddedDocumentsAt(context, tempScript, depth)).length > 0;
			depth++
		) {
			let edits: vscode.TextEdit[] = [];

			for (const docs of current) {
				const { code } = docs;
				if (!code.mappings.some(segment => isFormattingEnabled(segment.features ?? SpanMapFeature.All))) {
					continue;
				}

				const currentRange = embeddedRanges.get(code.id);
				if (!currentRange) {
					continue;
				}

				const isInsideChild = [...forEachEmbeddedCode(code)].some(child =>
					child !== code
					&& embeddedRanges.has(child.id)
					&& !hasOwnText(sourceText, formattedRanges.get(code.id)!, formattedRanges.get(child.id)!)
				);
				if (isInsideChild) {
					continue;
				}

				let embeddedEdits: vscode.TextEdit[] | undefined;

				if (onTypeParams) {
					for (const embeddedPosition of getGeneratedPositions(docs, onTypeParams.position, SpanMapFeature.All)) {
						embeddedEdits = await tryFormat(docs.document, docs, depth, embeddedPosition, onTypeParams.ch);
						break;
					}
				}
				else if (currentRange) {
					embeddedEdits = await tryFormat(docs.document, docs, depth, {
						start: docs.document.positionAt(currentRange.start),
						end: docs.document.positionAt(currentRange.end),
					});
				}

				if (!embeddedEdits) {
					continue;
				}

				for (const textEdit of embeddedEdits) {
					const range = getSourceRange(docs, textEdit.range);
					// The formatter wrote `newText` for the generated text of the range. Where the source has other text there,
					// like a part that the generator left out or blanked, the edit would delete it. White space may differ:
					// that is what a formatter changes.
					if (
						range
						&& withoutWhiteSpace(docs.source.getText(range))
							=== withoutWhiteSpace(docs.document.getText(textEdit.range))
					) {
						edits.push({
							newText: textEdit.newText,
							range,
						});
					}
				}
			}

			if (edits.length > 0) {
				tempScript = withText(tempScript, TextDocument.applyEdits(tempScript.document, edits));
			}
		}

		const newText = tempScript.document.getText();
		if (newText === document.getText()) {
			return;
		}

		return [{
			range: {
				start: document.positionAt(0),
				end: document.positionAt(document.getText().length),
			},
			newText,
		}];

		async function tryFormat(
			document: TextDocument,
			embedded: EmbeddedDocument | undefined,
			embeddedLevel: number,
			rangeOrPosition: vscode.Range | vscode.Position,
			ch?: string,
		) {
			if (context.disabledEmbeddedDocumentUris.has(document.uri)) {
				return;
			}

			let codeOptions: EmbeddedCodeFormattingOptions | undefined;

			rangeOrPosition ??= {
				start: document.positionAt(0),
				end: document.positionAt(document.getText().length),
			};

			if (embedded) {
				const { script, code, source, map } = embedded;
				const firstSegment = map.segments[0];
				codeOptions = {
					level: embeddedLevel,
					initialIndentLevel: 0,
				};
				if (firstSegment) {
					const startOffset = firstSegment.originalStart;
					const startPosition = source.positionAt(startOffset);
					codeOptions.initialIndentLevel = computeInitialIndent(
						source.getText(),
						source.offsetAt({ line: startPosition.line, character: 0 }),
						options,
					);
				}
				for (const plugin of context.plugins) {
					if (context.disabledServicePlugins.has(plugin[1])) {
						continue;
					}
					codeOptions = await plugin[1].resolveEmbeddedCodeFormattingOptions?.(script, code, codeOptions, token)
						?? codeOptions;
				}
			}

			for (const plugin of context.plugins) {
				if (context.disabledServicePlugins.has(plugin[1])) {
					continue;
				}

				if (token.isCancellationRequested) {
					break;
				}

				let edits: vscode.TextEdit[] | null | undefined;

				try {
					if (ch !== undefined && rangeOrPosition && 'line' in rangeOrPosition && 'character' in rangeOrPosition) {
						if (plugin[0].capabilities.documentOnTypeFormattingProvider?.triggerCharacters?.includes(ch)) {
							edits = await plugin[1].provideOnTypeFormattingEdits?.(
								document,
								rangeOrPosition,
								ch,
								options,
								codeOptions,
								token,
							);
						}
					}
					else if (ch === undefined && rangeOrPosition && 'start' in rangeOrPosition && 'end' in rangeOrPosition) {
						edits = await plugin[1].provideDocumentFormattingEdits?.(
							document,
							rangeOrPosition,
							options,
							codeOptions,
							token,
						);
					}
				}
				catch (err) {
					console.warn(err);
				}

				if (!edits) {
					continue;
				}

				return edits;
			}
		}
	};
}

function withoutWhiteSpace(text: string) {
	return text.replace(/\s+/g, '');
}

function getEmbeddedDocumentsAt(
	context: LanguageServiceContext,
	{ generated }: SourceScript,
	depth: number,
) {
	let codes: readonly VirtualCode[] = [generated!.root];
	while (depth--) {
		codes = codes
			.flatMap(code => code.embeddedCodes ?? [])
			.filter(({ id }) =>
				!context.disabledEmbeddedDocumentUris.has(generated!.embeddedDocuments.get(id)!.document.uri)
			);
	}
	return codes.map(({ id }) => generated!.embeddedDocuments.get(id)!);
}

function computeInitialIndent(content: string, i: number, options: vscode.FormattingOptions) {
	let nChars = 0;
	const tabSize = options.tabSize || 4;
	while (i < content.length) {
		const ch = content.charAt(i);
		if (ch === ' ') {
			nChars++;
		}
		else if (ch === '\t') {
			nChars += tabSize;
		}
		else {
			break;
		}
		i++;
	}
	return Math.floor(nChars / tabSize);
}

/** The parts of the source between `start` and `end` that the formatter of a code sees, in the order of the source. */
function getFormattedRanges(map: Mapper, start: number, end: number) {
	return map.segments
		.filter(segment => isFormattingEnabled(segment.features))
		.map(({ originalStart, originalEnd }): [number, number] => [
			Math.max(start, originalStart),
			Math.min(end, originalEnd),
		])
		.filter(([start, end]) => start < end)
		.sort((a, b) => a[0] - b[0]);
}

/** Whether a formatter sees text in `ranges` that the one of an embedded code, which sees `embeddedRanges`, does not. */
function hasOwnText(text: string, ranges: [number, number][], embeddedRanges: [number, number][]) {
	if (!embeddedRanges.length) {
		return ranges.length > 0;
	}
	return ranges.some(([start, end]) => {
		for (const [embeddedStart, embeddedEnd] of embeddedRanges) {
			if (embeddedStart >= end) {
				break;
			}
			if (/\S/.test(text.slice(start, embeddedStart))) {
				return true;
			}
			start = Math.max(start, embeddedEnd);
		}
		return /\S/.test(text.slice(start, end));
	});
}
