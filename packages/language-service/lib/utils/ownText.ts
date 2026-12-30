import { forEachEmbeddedCode, getMappings, isFormattingEnabled, type VirtualCode } from '@volar/language-core';
import { applyChanges, type TextChange } from './textChanges';

/** What a formatter gets for each character of the codes in its text: a letter, but none that a formatter writes by itself. */
export const placeholder = '\ua78f';

/** What it gets for a blank at an end of such a code: white space for who looks for that, but no place to break the line at. */
const blank = '\v';

/** A code in the text of another one. */
export interface EmbeddedCode {
	code: VirtualCode;
	/** Where it is formatted, or a code in it, without the white space at its ends. */
	ranges: [start: number, end: number][];
	isOneLine: boolean;
	/** The white space at its ends, as it is by now. It has two formatters: each changes what the other one left. */
	margins: [before: TextChange, after: TextChange];
	/** What is changed between them, if that is known before the text around it is formatted. */
	changes?: TextChange[];
}

/** A part of the text of a formatter that it may change: from `start` to `end` there, from `source` to `sourceEnd` in the source. */
export interface TextPart {
	start: number;
	end: number;
	source: number;
	sourceEnd: number;
	margin?: TextChange;
	/** It is the margin of a code in the text. */
	isInner?: boolean;
}

/**
 * `items` without those that have text of an earlier one: what is mapped twice is formatted in one place, the first. `items` are in
 * order, or most of them.
 */
export function withoutRepeatedText<T>(items: T[], getRanges: (item: T) => [start: number, end: number][]) {
	const taken: [start: number, end: number][] = [];
	let lastEnd = 0;
	return items.filter(item => {
		const ranges = getRanges(item);
		const isRepeated = ranges.some(([start, end]) =>
			start < lastEnd && taken.some(range => Math.max(start, range[0]) < Math.min(end, range[1]))
		);
		if (!isRepeated) {
			taken.push(...ranges);
			lastEnd = ranges.reduce((lastEnd, [, end]) => Math.max(lastEnd, end), lastEnd);
		}
		return !isRepeated;
	});
}

/** `margins` are those of the code around `code`: it has the same one where that starts or ends at the same place. */
export function getEmbeddedCode(code: VirtualCode, source: string, margins: TextChange[]): EmbeddedCode | undefined {
	const ranges = [...forEachEmbeddedCode(code)].flatMap(getFormattedMappings).sort((a, b) => a.source - b.source);
	if (ranges.length) {
		const start = ranges[0].source;
		const end = ranges.reduce((end, { sourceEnd }) => Math.max(end, sourceEnd), start);
		const text = source.slice(start, end);
		const getMargin = (start: number, end: number): TextChange =>
			margins.find(margin => margin.start <= start && end <= margin.end && (start < end || margin.start === margin.end))
				?? { start, end, newText: source.slice(start, end) };
		const before = getMargin(start, end - text.trimStart().length);
		const after = text.trim() ? getMargin(start + text.trimEnd().length, end) : before;
		return {
			code,
			ranges: ranges.map(({ source, sourceEnd }) => [Math.max(source, before.end), Math.min(sourceEnd, after.start)]),
			isOneLine: !/[\r\n]/.test(text.trim()),
			margins: [before, after],
		};
	}
}

/**
 * The text of `code` as its formatter gets it, and the parts of it that the formatter may change. `margins` are those of `code`.
 *
 * An embedded code has a formatter of its own. Each line of it is a word without a meaning, as long as it is after its changes.
 */
export function getOwnText(code: VirtualCode, source: string, margins: TextChange[], embeddedCodes: EmbeddedCode[]) {
	const embeddedMargins = new Set(embeddedCodes.flatMap(({ margins }) => margins));
	const blocks = [
		...[...embeddedMargins, ...margins.filter(margin => !embeddedMargins.has(margin))]
			.map(margin => ({ start: margin.start, end: margin.end, text: margin.newText, margin })),
		...embeddedCodes.flatMap(({ ranges, changes = [] }) =>
			ranges.map(([start, end]) => ({
				start,
				end,
				text: applyChanges(source.slice(start, end), changes.filter(c => start <= c.start && c.end <= end), start)
					.split(/((?<!\s)\s*[\r\n]\s*)/)
					.map((line, i) => i % 2 ? line : placeholder.repeat(line.length))
					.join(''),
				margin: undefined,
			}))
		),
	].sort((a, b) => a.start - b.start || a.end - b.end);
	const mappings = withoutRepeatedText(
		getFormattedMappings(code).filter(isSameLength),
		({ source, sourceEnd }) => [[source, sourceEnd]],
	);

	const parts: TextPart[] = [];
	const shownMargins = new Set<TextChange>();
	let text = '';
	let end = 0;

	for (const mapping of mappings) {
		let offset = mapping.source;
		const toGenerated = (offset: number) => offset - mapping.source + mapping.generated;
		const addSource = (sourceEnd: number) => {
			if (offset < sourceEnd || mapping.source === mapping.sourceEnd) {
				addPart(offset, sourceEnd, code.text.slice(toGenerated(offset), toGenerated(sourceEnd)));
			}
		};
		text += code.text.slice(end, mapping.generated);
		end = mapping.generatedEnd;
		for (const { start, end, text: blockText, margin } of blocks) {
			if (!margin && offset < end && start < mapping.sourceEnd) {
				addSource(start);
				text += blockText;
				offset = Math.min(end, mapping.sourceEnd);
			}
			else if (margin && offset <= start && end <= mapping.sourceEnd && !shownMargins.has(margin)) {
				addSource(start);
				// next to other white space, a line can be broken there anyway
				const isInner = embeddedMargins.has(margin);
				const isRaw = !isInner || !blockText || /[\r\n]/.test(blockText)
					|| /\s/.test(code.text.charAt(toGenerated(start) - 1) + code.text.charAt(toGenerated(end)));
				addPart(start, end, isRaw ? blockText : (blockText.length > 1 ? blockText : '') + blank, margin, isInner);
				shownMargins.add(margin);
				offset = end;
			}
		}
		addSource(mapping.sourceEnd);
	}

	return { text: text + code.text.slice(end), parts };

	function addPart(source: number, sourceEnd: number, partText: string, margin?: TextChange, isInner?: boolean) {
		const start = text.length;
		const part: TextPart = { start, end: start + partText.length, source, sourceEnd, margin, isInner };
		const previous = parts[parts.length - 1];
		if (previous && previous.sourceEnd !== source && !text.slice(previous.end).trim()) {
			// White space around what only the source has is one here: nobody can tell on which side it is changed, but for the
			// indentation behind a line break.
			const blanks = previous.end - previous.start - text.slice(previous.start, previous.end).trimEnd().length;
			const nextBlanks = /^\s*[\r\n]|^\s*/.exec(partText)![0].length;
			if (blanks && nextBlanks) {
				previous.end -= blanks;
				previous.sourceEnd -= blanks;
				part.start += nextBlanks;
				part.source += nextBlanks;
			}
		}
		parts.push(part);
		text += partText;
	}
}

interface FormattedMapping {
	source: number;
	sourceEnd: number;
	generated: number;
	generatedEnd: number;
}

function isSameLength({ source, sourceEnd, generated, generatedEnd }: FormattedMapping) {
	return sourceEnd - source === generatedEnd - generated;
}

/** In the order of the text of `code`. Those that follow each other there and in the source are one: they differ in other features only. */
function getFormattedMappings(code: VirtualCode) {
	const mappings: FormattedMapping[] = [];
	const pieces = getMappings(code)
		.filter(({ data }) => isFormattingEnabled(data))
		.flatMap(({ sourceOffsets, generatedOffsets, lengths, generatedLengths = lengths }) =>
			sourceOffsets.map((source, i) => ({
				source,
				sourceEnd: source + lengths[i],
				generated: generatedOffsets[i],
				generatedEnd: generatedOffsets[i] + generatedLengths[i],
			}))
		)
		.sort((a, b) => a.generated - b.generated || a.generatedEnd - b.generatedEnd);
	for (const piece of pieces) {
		const previous = mappings[mappings.length - 1];
		if (
			previous && previous.generatedEnd === piece.generated && previous.sourceEnd === piece.source
			&& isSameLength(previous) && isSameLength(piece)
		) {
			previous.sourceEnd = piece.sourceEnd;
			previous.generatedEnd = piece.generatedEnd;
		}
		else {
			mappings.push(piece);
		}
	}
	return mappings;
}

/** What `changes` of `text`, which is what the formatter got, change in the source. What is not in `parts` is left out. */
export function toSourceChanges(changes: TextChange[], text: string, parts: TextPart[], source: string) {
	const sourceChanges: TextChange[] = [];
	const marginChanges = new Map<TextPart, TextChange[]>();
	let index = 0;

	const isText = (part: TextPart) => !part.margin;

	for (let { start, end, newText } of changes) {
		while (index < parts.length && parts[index].end < start) {
			index++;
		}
		const touched: TextPart[] = [];
		for (let i = index; i < parts.length && parts[i].start <= end; i++) {
			touched.push(parts[i]);
		}
		const changed = touched.filter(part => part.start < end && start < part.end);
		const isOwn = start === end
			? touched.length
			: changed.length && changed[0].start <= start && end <= changed[changed.length - 1].end
				&& changed.every((part, i) =>
					!i || part.start === changed[i - 1].end && part.source === changed[i - 1].sourceEnd
				);
		if (!changed.some(isText) && touched.some(part => part.isInner) && !newText.includes(placeholder)) {
			// at the end of a code in the text, only white space is for this formatter
			newText = newText.replace(/\S+/g, '');
		}
		if (!isOwn || text.slice(start, end) === newText) {
			continue;
		}
		const target = changed.find(isText)
			?? (newText.trim() ? touched.find(isText) : changed[0] ?? touched.find(part => part.margin))
			?? touched[0];
		for (const part of new Set([...changed, target])) {
			const change: TextChange = {
				start: Math.max(start, part.start) - part.start,
				end: Math.min(end, part.end) - part.start,
				newText: part === target ? newText : '',
			};
			if (part.margin) {
				marginChanges.set(part, [...marginChanges.get(part) ?? [], change]);
			}
			// the generator may have blanked what the source has there
			else if (
				source.startsWith(text.slice(part.start + change.start, part.start + change.end), part.source + change.start)
			) {
				sourceChanges.push({ ...change, start: part.source + change.start, end: part.source + change.end });
			}
		}
	}

	return {
		changes: sourceChanges,
		margins: [...marginChanges].map(([{ start, end, margin }, changes]) => ({
			margin: margin!,
			newText: applyChanges(text.slice(start, end), changes).replaceAll(blank, ''),
		})),
	};
}
