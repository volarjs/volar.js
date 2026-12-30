import { getMappings, type VirtualCode } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import type { EmbeddedCodeFormattingOptions, EmbeddedDocument, LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { leadToVersion, toEmbeddedDocumentWithText } from '../utils/embeddedDocument';
import { hasEmbeddedDocument } from '../utils/featureWorkers';
import {
	type EmbeddedCode,
	getEmbeddedCode,
	getOwnText,
	placeholder,
	type TextPart,
	toSourceChanges,
	withoutRepeatedText,
} from '../utils/ownText';
import { applyChanges, getTextChanges, type TextChange } from '../utils/textChanges';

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

		const document = context.documents.get(uri, sourceScript.languageId, sourceScript.snapshot);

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
			return await tryFormat(document, undefined, range);
		}

		const { root } = sourceScript.generated;
		const text = document.getText();
		// Formatters write `\n`, and one that has a text without line breaks cannot know better.
		const isWithCarriageReturns = text.includes('\r\n');
		let start = document.offsetAt(range.start);
		let end = document.offsetAt(range.end);
		if (!onTypeParams) {
			// The indentation of the first line is selected with it. A selection of lines ends at the start of the next one.
			const indent = document.getText({ start: { ...range.start, character: 0 }, end: range.start });
			start -= indent.trim() ? 0 : indent.length;
			end -= end < text.length ? /(?:\r?\n)?$/.exec(text.slice(start, end))![0].length : 0;
		}

		const isSelected = (change: TextChange) => start <= change.start && change.end <= end;

		// All of them are changes of the file as it is: each character has one formatter, that of the innermost code that it is formatted
		// in. Only the white space at the ends of a code has two, which change it one after the other.
		const changes = new Set<TextChange>();

		await formatCode(root, [], 0, changes);

		const edits = sortChanges(changes).flatMap(({ start, end, newText }) =>
			getTextChanges(text.slice(start, end), newText, start).map(({ start, end, newText }) => ({
				range: { start: document.positionAt(start), end: document.positionAt(end) },
				newText,
			}))
		);
		return edits.length ? edits : undefined;

		/** Adds the changes of `code` and of the codes in it to `changes`, which has those of the text around it. */
		async function formatCode(code: VirtualCode, margins: TextChange[], level: number, changes: Set<TextChange>) {
			// In the order of the source: a code may start on a line whose indentation is written by the formatter of the one in front.
			const embeddedCodes = withoutRepeatedText(
				(code.embeddedCodes ?? [])
					.filter(embedded => hasEmbeddedDocument(context, uri, root, embedded))
					.sort((a, b) => getSourceStart(a) - getSourceStart(b))
					.map(code => getEmbeddedCode(code, text, margins))
					.filter(embedded => !!embedded),
				embedded => embedded.ranges,
			);

			// One that is on one line, and stays on it, needs no indentation. It is formatted first, for the width of the line around it.
			for (const embedded of embeddedCodes) {
				if (embedded.isOneLine && !hasLineBreak(embedded.margins)) {
					const embeddedChanges = new Set<TextChange>();
					const reset = keepMargins(embedded);
					await formatCode(embedded.code, embedded.margins, level + 1, embeddedChanges);
					if (hasLineBreak([...embeddedChanges, ...embedded.margins])) {
						reset();
					}
					else {
						embedded.changes = sortChanges(embeddedChanges);
					}
				}
			}
			await formatText(code, margins, embeddedCodes, level, changes);
			for (const embedded of embeddedCodes) {
				const [before, after] = embedded.margins;
				// The lines of a code stay as they are below each other, until its own formatter indents them.
				const indent = /[\r\n]([ \t]*)$/.exec(text.slice(before.start, before.end));
				if (indent && !embedded.isOneLine && !margins.includes(before)) {
					before.newText = before.newText.replace(/([\r\n])[ \t]*$/, `$1${indent[1]}`);
				}
				changes.add(before);
				const isOneLine = embedded.isOneLine && !hasLineBreak(embedded.margins);
				if (isOneLine && embedded.changes) {
					embedded.changes.forEach(change => changes.add(change));
				}
				else {
					const reset = keepMargins(embedded);
					await formatCode(embedded.code, embedded.margins, level + 1, changes);
					// The formatter of the text around it has put it on one line, with the blanks that it wants.
					if (isOneLine && !hasLineBreak(embedded.margins)) {
						reset();
					}
				}
				changes.add(after);
			}
		}

		function keepMargins({ margins }: EmbeddedCode) {
			const newTexts = margins.map(({ newText }) => newText);
			return () => margins.forEach((margin, i) => margin.newText = newTexts[i]);
		}

		/** Adds the changes of `code` itself. */
		async function formatText(
			code: VirtualCode,
			margins: TextChange[],
			embeddedCodes: EmbeddedCode[],
			level: number,
			changes: Set<TextChange>,
		) {
			const { text: ownText, parts } = getOwnText(code, text, margins, embeddedCodes);
			const range = getSelectedRange(parts, margins);
			if (!range) {
				return;
			}
			const embedded = toEmbeddedDocumentWithText(context, sourceScript!, code, ownText);
			const { document } = embedded;
			const edits = await tryFormat(document, await getCodeOptions(code, margins, level, changes), {
				start: document.positionAt(range[0]),
				end: document.positionAt(range[1] ?? ownText.length),
			}, embedded);
			const ownChanges = (edits ?? []).flatMap(({ range, newText }) =>
				getTextChanges(document.getText(range), newText, document.offsetAt(range.start))
			);
			if (isWithCarriageReturns) {
				ownChanges.forEach(change => change.newText = change.newText.replace(/\r?\n/g, '\r\n'));
			}
			const sourceChanges = toSourceChanges(sortChanges(ownChanges), ownText, parts, text);
			if ([...sourceChanges.changes, ...sourceChanges.margins].some(({ newText }) => newText.includes(placeholder))) {
				console.warn(`The formatter of ${document.uri} moves a code that is in it: what it changes is left out.`);
				return;
			}

			// Only white space can be left as it is for a part of the changes. Who changes more has to keep to the range by itself.
			const isWhole = onTypeParams || sourceChanges.changes.some(change =>
				!isSelected(change)
				&& withoutWhiteSpace(change.newText) !== withoutWhiteSpace(text.slice(change.start, change.end))
			);
			sourceChanges.changes.filter(change => isWhole || isSelected(change)).forEach(change => changes.add(change));
			for (const { margin, newText } of sourceChanges.margins) {
				const { start, end } = margin;
				// Many a formatter leaves out the white space around its text. A line break between two codes is not its own.
				if (!newText && hasLineBreak([margin]) && margins.includes(margin) && start && end < text.length) {
					continue;
				}
				const oldText = text.slice(start, end);
				margin.newText = isWhole
					? newText
					: applyChanges(oldText, getTextChanges(oldText, newText, start).filter(isSelected), start);
			}
		}

		/** The range in the text of a formatter of what is selected in the source, up to its end if that has none. */
		function getSelectedRange(parts: TextPart[], margins: TextChange[]): [start: number, end?: number] | undefined {
			const selected = parts.filter(({ source, sourceEnd, margin }) =>
				(!margin || source < sourceEnd && margins.includes(margin)) && (
					start === end || source === sourceEnd
						? start <= sourceEnd && source <= end
						: start < sourceEnd && source < end
				)
			);
			if (selected.length) {
				const first = selected[0];
				const last = selected[selected.length - 1];
				// what is generated around the text of the source is formatted with it
				const isStart = !onTypeParams && start <= parts[0].source;
				const isEnd = !onTypeParams && parts[parts.length - 1].sourceEnd <= end;
				return [
					isStart ? 0 : Math.min(first.start + Math.max(start - first.source, 0), first.end),
					isEnd ? undefined : Math.min(last.start + Math.max(end - last.source, 0), last.end),
				];
			}
		}

		async function getCodeOptions(code: VirtualCode, margins: TextChange[], level: number, changes: Set<TextChange>) {
			const changesAround = sortChanges(changes).filter(change => !margins.includes(change));
			let codeOptions: EmbeddedCodeFormattingOptions = {
				level,
				initialIndentLevel: getIndentLevel(text, getSourceStart(code), changesAround, options.tabSize || 4),
			};
			for (const [, plugin] of getPlugins()) {
				codeOptions = await plugin.resolveEmbeddedCodeFormattingOptions?.(sourceScript!, code, codeOptions, token)
					?? codeOptions;
			}
			return codeOptions;
		}

		async function tryFormat(
			document: TextDocument,
			codeOptions: EmbeddedCodeFormattingOptions | undefined,
			range: vscode.Range,
			embedded?: EmbeddedDocument,
		) {
			if (context.disabledEmbeddedDocumentUris.get(URI.parse(document.uri))) {
				return;
			}
			for (const [{ capabilities }, plugin] of getPlugins()) {
				if (token.isCancellationRequested) {
					break;
				}
				leadToVersion(embedded);
				let edits: vscode.TextEdit[] | null | undefined;
				try {
					if (!onTypeParams) {
						edits = await plugin.provideDocumentFormattingEdits?.(document, range, options, codeOptions, token);
					}
					else if (capabilities.documentOnTypeFormattingProvider?.triggerCharacters?.includes(onTypeParams.ch)) {
						edits = await plugin.provideOnTypeFormattingEdits?.(
							document,
							range.end,
							onTypeParams.ch,
							options,
							codeOptions,
							token,
						);
					}
				}
				catch (err) {
					console.warn(err);
				}
				if (edits) {
					return edits;
				}
			}
		}

		function getPlugins() {
			return context.plugins.filter(([, plugin]) => !context.disabledServicePlugins.has(plugin));
		}
	};
}

function hasLineBreak(changes: { newText: string }[]) {
	return changes.some(({ newText }) => /[\r\n]/.test(newText));
}

function withoutWhiteSpace(text: string) {
	return text.replace(/\s+/g, '');
}

function sortChanges(changes: Iterable<TextChange>) {
	return [...changes].sort((a, b) => a.start - b.start || a.end - b.end);
}

function getSourceStart(code: VirtualCode) {
	return getMappings(code)[0]?.sourceOffsets[0] ?? 0;
}

/** How far the line is indented that `offset` is on after `changes`, which are in order. */
function getIndentLevel(text: string, offset: number, changes: TextChange[], tabSize: number) {
	let start = offset;
	let line = '';
	let i = changes.length - 1;
	while (i >= 0 && changes[i].end > offset) {
		i--;
	}
	for (; start && !/[\r\n]/.test(line); i--) {
		const change = changes[i] ?? { start: 0, end: 0, newText: '' };
		line = change.newText + text.slice(Math.max(change.end, text.lastIndexOf('\n', start - 1)), start) + line;
		start = change.start;
	}
	line = line.replace(/^[^]*[\r\n]/, '');
	// the code may start in the indentation
	const indent = /^[ \t]*/.exec(line)![0] + (/\S/.test(line) ? '' : /^[ \t]*/.exec(text.slice(offset))![0]);
	return Math.floor(indent.replace(/\t/g, ' '.repeat(tabSize)).length / tabSize);
}
