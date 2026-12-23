import {
	findOverlapCodeRange,
	forEachEmbeddedCode,
	isFormattingEnabled,
	SpanMapFeature,
	type VirtualCode,
} from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import { withText } from '../sourceScript';
import type { EmbeddedCodeFormattingOptions, EmbeddedDocument, LanguageServiceContext, SourceScript } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getPlugins, getSourceRange } from '../utils/featureWorkers';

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

		// On type, what was typed is formatted: the character in front of the position.
		range = onTypeParams
			? {
				start: document.positionAt(document.offsetAt(onTypeParams.position) - 1),
				end: onTypeParams.position,
			}
			: range ?? {
				start: document.positionAt(0),
				end: document.positionAt(document.getText().length),
			};

		if (!sourceScript.generated) {
			return await tryFormat(document, undefined, undefined, range);
		}

		// Each level is formatted in the text that the levels before it left, and `start` and `end` are offsets in that text.
		let start = document.offsetAt(range.start);
		let end = document.offsetAt(range.end);
		let tempScript = sourceScript;
		let current: EmbeddedDocument[] = [];

		for (
			let depth = 0;
			(current = getEmbeddedDocumentsAt(context, tempScript, depth)).length > 0;
			depth++
		) {
			let edits: vscode.TextEdit[] = [];

			// In the order of the source: a code may start on a line whose indentation is written by the formatter of the one in front.
			for (const docs of current.sort((a, b) => getSourceStart(a) - getSourceStart(b))) {
				const { code } = docs;
				const formattedRanges = getFormattedRanges(code, start, end);
				if (!formattedRanges.length) {
					continue;
				}

				const isInsideChild = [...forEachEmbeddedCode(code)].some(child => {
					if (child === code) {
						return false;
					}
					const childRanges = getFormattedRanges(child, start, end);
					return childRanges.length > 0
						&& !hasOwnText(tempScript.document.getText(), formattedRanges, childRanges);
				});
				if (isInsideChild) {
					continue;
				}

				const { document, map } = docs;
				const embeddedRange = findOverlapCodeRange(start, end, map, SpanMapFeature.Formatting)!;
				if (!onTypeParams) {
					// what is generated around the text of the source is formatted with it
					if (embeddedRange.start === map.segments[0].virtualStart) {
						embeddedRange.start = 0;
					}
					if (embeddedRange.end === map.segments[map.segments.length - 1].virtualEnd) {
						embeddedRange.end = document.getText().length;
					}
				}

				const embeddedEdits = await tryFormat(document, docs, {
					level: depth,
					initialIndentLevel: getIndentLevel(docs.source, getSourceStart(docs), edits, options),
				}, {
					start: document.positionAt(embeddedRange.start),
					end: document.positionAt(embeddedRange.end),
				});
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
				edits.sort((a, b) => docs.source.offsetAt(a.range.start) - docs.source.offsetAt(b.range.start));
			}

			if (edits.length > 0) {
				({ start, end } = getRangeAfterEdits(tempScript.document, start, end, edits));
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
			codeOptions: EmbeddedCodeFormattingOptions | undefined,
			range: vscode.Range,
		) {
			if (context.disabledEmbeddedDocumentUris.has(document.uri)) {
				return;
			}

			if (embedded && codeOptions) {
				const { script, code } = embedded;
				for (const plugin of getPlugins(context, capabilities => capabilities.documentFormattingProvider)) {
					codeOptions = await plugin[1].resolveEmbeddedCodeFormattingOptions?.(script, code, codeOptions, token)
						?? codeOptions;
				}
			}

			const plugins = getPlugins(context, capabilities =>
				onTypeParams
					? capabilities.documentOnTypeFormattingProvider?.triggerCharacters?.includes(onTypeParams.ch)
					: capabilities.documentFormattingProvider);

			for (const plugin of plugins) {
				if (token.isCancellationRequested) {
					break;
				}

				let edits: vscode.TextEdit[] | null | undefined;

				try {
					if (onTypeParams) {
						edits = await plugin[1].provideOnTypeFormattingEdits?.(
							document,
							range.end,
							onTypeParams.ch,
							options,
							codeOptions,
							token,
						);
					}
					else {
						edits = await plugin[1].provideDocumentFormattingEdits?.(
							document,
							range,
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

function isWhiteSpace(text: string) {
	return !/\S/.test(text);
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

function getSourceStart({ map }: EmbeddedDocument) {
	return map.segments[0]?.originalStart ?? 0;
}

/** The indentation of the line that `offset` is on after those of `edits` that are in front of it. The edits are in order. */
function getIndentLevel(
	document: TextDocument,
	offset: number,
	edits: vscode.TextEdit[],
	options: vscode.FormattingOptions,
) {
	const position = document.positionAt(offset);
	let start = position;
	let text = '';
	for (let i = edits.length - 1; i >= 0; i--) {
		const { range, newText } = edits[i];
		if (document.offsetAt(range.end) > offset) {
			continue;
		}
		if (range.end.line < start.line) {
			break;
		}
		text = newText + document.getText({ start: range.end, end: start }) + text;
		start = range.start;
	}
	text = document.getText({ start: { line: start.line, character: 0 }, end: start }) + text;
	return computeInitialIndent(
		text + document.getText({ start: position, end: { line: position.line + 1, character: 0 } }),
		Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1,
		options,
	);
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

/**
 * Where the text between `start` and `end` is after `edits`, which do not overlap.
 *
 * What is put or replaced at one of its ends is outside, but all of the document stays all of it. An edit across an end that
 * changes white space only leaves the end at the same character. Another one is in the range as a whole: the place of the end in
 * its text is not known, and what it wrote is still to be formatted by the levels below.
 */
function getRangeAfterEdits(document: TextDocument, start: number, end: number, edits: vscode.TextEdit[]) {
	const text = document.getText();
	const isBlank = isWhiteSpace(text.slice(start, end));

	const getOffset = (offset: number, isStart: boolean) => {
		const isEndOfText = offset === (isStart ? 0 : text.length);
		let newOffset = offset;
		for (const { range, newText } of edits) {
			const editStart = document.offsetAt(range.start);
			const editEnd = document.offsetAt(range.end);
			if (editStart < offset && offset < editEnd) {
				newOffset += editStart - offset;
				if (withoutWhiteSpace(newText) !== withoutWhiteSpace(text.slice(editStart, editEnd))) {
					newOffset += isStart ? 0 : newText.length;
				}
				else {
					const count = withoutWhiteSpace(text.slice(editStart, offset)).length;
					const characters = [...newText.matchAll(/\S/g)];
					newOffset += isStart !== isBlank
						? characters[count]?.index ?? newText.length
						: count
						? characters[count - 1].index + 1
						: 0;
				}
			}
			else if (editStart < offset || editEnd === offset && isStart !== isEndOfText) {
				newOffset += newText.length - (editEnd - editStart);
			}
		}
		return newOffset;
	};

	const newStart = getOffset(start, true);
	return { start: newStart, end: Math.max(newStart, getOffset(end, false)) };
}

/**
 * The parts of the source between `start` and `end` that the formatter of a code sees, in the order of the source. One without
 * text counts only if there is no text in the range or in that part of the code: a range does not ask a code that it touches.
 */
function getFormattedRanges({ mappings }: VirtualCode, start: number, end: number) {
	return mappings
		.filter(({ features = SpanMapFeature.All, originalStart, originalEnd }) =>
			isFormattingEnabled(features)
			&& (start === end || originalStart === originalEnd
				? start <= originalEnd && originalStart <= end
				: start < originalEnd && originalStart < end)
		)
		.map(({ originalStart, originalEnd }): [number, number] => [
			Math.max(start, originalStart),
			Math.min(end, originalEnd),
		])
		.sort((a, b) => a[0] - b[0]);
}

/** Whether a formatter sees text in `ranges` that the one of an embedded code, which sees `embeddedRanges`, does not. */
function hasOwnText(text: string, ranges: [number, number][], embeddedRanges: [number, number][]) {
	return ranges.some(([start, end]) => {
		for (const [embeddedStart, embeddedEnd] of embeddedRanges) {
			if (embeddedStart >= end) {
				break;
			}
			if (!isWhiteSpace(text.slice(start, embeddedStart))) {
				return true;
			}
			start = Math.max(start, embeddedEnd);
		}
		return !isWhiteSpace(text.slice(start, end));
	});
}
