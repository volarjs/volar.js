export enum SpanMapKind {
	Verbatim = 0,
	Atom = 1,
	Alias = 2,
}

export enum SpanMapFeature {
	Hover = 1 << 0,
	SignatureHelp = 1 << 1,
	Completion = 1 << 2,
	Definition = 1 << 3,
	TypeDefinition = 1 << 4,
	Implementation = 1 << 5,
	References = 1 << 6,
	DocumentHighlights = 1 << 7,
	Rename = 1 << 8,
	CallHierarchy = 1 << 9,
	CodeActions = 1 << 10,
	Formatting = 1 << 11,
	InlayHints = 1 << 12,
	SemanticTokens = 1 << 13,
	FoldingRanges = 1 << 14,
	SelectionRanges = 1 << 15,
	LinkedEditing = 1 << 16,
	AutoInsert = 1 << 17,
	DocumentSymbols = 1 << 18,
	CodeLens = 1 << 19,
	None = 0,
	All = (1 << 20) - 1,
}

export enum SpanMapFidelity {
	Exact = 0,
	Atom = 1,
	Approximate = 2,
	None = 3,
}

/**
 * A half-open virtual range mapped to a half-open original range, as `SpanMapSegment` of TS 7.1. The segments of one map
 * are disjoint in the virtual text and lie inside both texts, and a verbatim one has the same text in both.
 */
export interface SpanMapSegment {
	readonly virtualStart: number;
	readonly virtualEnd: number;
	readonly originalStart: number;
	readonly originalEnd: number;
	readonly kind: SpanMapKind;
	/** `SpanMapFeature.All` if omitted. */
	readonly features?: SpanMapFeature;
}

/** A segment of a `SpanMap`, its omitted `features` as `SpanMapFeature.All`. */
export type NormalizedSpanMapSegment = SpanMapSegment & { readonly features: SpanMapFeature };

export interface TextRange {
	readonly pos: number;
	readonly end: number;
}

export interface MappedPosition {
	readonly position: number;
	readonly fidelity: SpanMapFidelity;
}

export interface MappedRange {
	readonly range: TextRange;
	readonly fidelity: SpanMapFidelity;
}

interface VirtualLocation {
	/** The segment that contains a position, or the last one before it. */
	segment: NormalizedSpanMapSegment | undefined;
	index: number;
	inside: boolean;
}

/** Maps between virtual and original text with the methods and the results of `SpanMap` of `typescript/ast`. */
export class SpanMap {
	/** Sorted by virtual start. */
	readonly segments: readonly NormalizedSpanMapSegment[];
	private originalIndex: OriginalIndex | undefined;

	constructor(segments: readonly SpanMapSegment[]) {
		this.segments = segments
			.map(segment => ({ ...segment, features: segment.features ?? SpanMapFeature.All }))
			.sort((a, b) => a.virtualStart - b.virtualStart);
	}

	/** The place of a virtual position. Text outside every segment has the end of the segment before it, and `None`. */
	virtualToOriginalPosition(position: number): MappedPosition {
		const { range, fidelity } = this.virtualToOriginalSpan({ pos: position, end: position });
		return { position: range.pos, fidelity };
	}

	/** As `virtualToOriginalPosition`, with `None` if the segment does not take part in `feature`. */
	virtualToOriginalPositionForFeature(position: number, feature: SpanMapFeature): MappedPosition {
		const { segment, inside } = this.locate(position);
		const mapped = this.virtualToOriginalPosition(position);
		return inside && segment!.features & feature ? mapped : { ...mapped, fidelity: SpanMapFidelity.None };
	}

	/**
	 * The place of a virtual range: `Exact` or `Atom` inside one segment, `None` inside one gap, else `Approximate`,
	 * where an edge in a gap has the end of the segment before it.
	 */
	virtualToOriginalSpan(range: TextRange): MappedRange {
		const pos = range.pos;
		const end = Math.max(range.end, pos);
		const first = this.locate(pos);
		if (pos === end) {
			const position = toOriginal(pos, first, false);
			return { range: { pos: position, end: position }, fidelity: fidelityOf(first) };
		}
		const last = this.locate(end - 1);
		const mappedPos = toOriginal(pos, first, false);
		return {
			range: { pos: mappedPos, end: Math.max(mappedPos, toOriginal(end, last, true)) },
			fidelity: first.index === last.index && first.inside === last.inside
				? fidelityOf(first)
				: SpanMapFidelity.Approximate,
		};
	}

	/** As `virtualToOriginalSpan`, with `None` unless segments that take part in `feature` cover the range without a gap. */
	virtualToOriginalSpanForFeature(range: TextRange, feature: SpanMapFeature): MappedRange {
		const mapped = this.virtualToOriginalSpan(range);
		return this.isCovered(range, feature) ? mapped : { ...mapped, fidelity: SpanMapFidelity.None };
	}

	/**
	 * Every virtual place of an original position, in virtual order, through the segments that take part in `feature`.
	 * The end of a segment belongs to it.
	 */
	originalToVirtualPositions(position: number, feature: SpanMapFeature): readonly MappedPosition[] {
		const results: MappedPosition[] = [];
		for (const segment of this.segmentsAtOriginal(position, true)) {
			if (!(segment.features & feature)) {
				continue;
			}
			const atEnd = position === segment.originalEnd && position !== segment.originalStart;
			const mapped = {
				position: toVirtual(position, segment, atEnd),
				fidelity: segment.kind === SpanMapKind.Verbatim ? SpanMapFidelity.Exact : SpanMapFidelity.Atom,
			};
			if (!results.some(other => other.position === mapped.position && other.fidelity === mapped.fidelity)) {
				results.push(mapped);
			}
		}
		return results.sort((a, b) => a.position - b.position);
	}

	/**
	 * Every virtual place of an original range, in virtual order. If no segment that takes part in `feature` contains the
	 * whole range, the smallest ranges from a segment of its start to a segment of its last character, as `Approximate`.
	 */
	originalToVirtualSpans(range: TextRange, feature: SpanMapFeature): readonly MappedRange[] {
		const pos = range.pos;
		const end = Math.max(range.end, pos);
		if (pos === end) {
			return this.originalToVirtualPositions(pos, feature)
				.map(({ position, fidelity }) => ({ range: { pos: position, end: position }, fidelity }));
		}
		const firsts = this.segmentsAtOriginal(pos, false).filter(segment => segment.features & feature);
		const whole = firsts.filter(segment => end <= segment.originalEnd);
		if (whole.length) {
			return whole
				.map(segment => ({
					range: { pos: toVirtual(pos, segment, false), end: toVirtual(end, segment, true) },
					fidelity: segment.kind === SpanMapKind.Verbatim ? SpanMapFidelity.Exact : SpanMapFidelity.Atom,
				}))
				.sort((a, b) => a.range.pos - b.range.pos);
		}
		const starts = firsts.map(segment => toVirtual(pos, segment, false)).sort((a, b) => a - b);
		const ends = this.segmentsAtOriginal(end - 1, false)
			.filter(segment => segment.features & feature)
			.map(segment => toVirtual(end, segment, true))
			.sort((a, b) => a - b);
		const results: MappedRange[] = [];
		starts.forEach((start, i) => {
			const nearestEnd = ends.find(end => end >= start);
			if (nearestEnd !== undefined && !(starts[i + 1] <= nearestEnd)) {
				results.push({ range: { pos: start, end: nearestEnd }, fidelity: SpanMapFidelity.Approximate });
			}
		});
		return results;
	}

	/** The end of the last segment belongs to it, as no text follows; the end of another one does not. */
	private locate(position: number): VirtualLocation {
		const { segments } = this;
		let index = partitionPoint(segments, segment => segment.virtualStart < position);
		if (segments[index]?.virtualStart !== position) {
			index--;
		}
		const segment = segments[index];
		const inside = !!segment && (
			segment.virtualStart === position
			|| position < segment.virtualEnd
			|| position === segment.virtualEnd && index === segments.length - 1
		);
		return { segment, index, inside };
	}

	private isCovered({ pos, end }: TextRange, feature: SpanMapFeature) {
		let { segment, index, inside } = this.locate(pos);
		if (!inside || !(segment!.features & feature)) {
			return false;
		}
		while (pos < end) {
			segment = this.segments[index++];
			if (!segment || segment.virtualStart > pos || segment.virtualEnd <= pos || !(segment.features & feature)) {
				return false;
			}
			pos = segment.virtualEnd;
		}
		return true;
	}

	/** The segments that contain an original position, and those that start at it, in original order. */
	private segmentsAtOriginal(position: number, includeEnd: boolean) {
		const { segments, maxEnds } = this.originalIndex ??= createOriginalIndex(this.segments);
		const results: NormalizedSpanMapSegment[] = [];
		for (
			let i = partitionPoint(segments, segment => segment.originalStart <= position) - 1;
			i >= 0 && maxEnds[i] >= position;
			i--
		) {
			const { originalStart, originalEnd } = segments[i];
			if (position < originalEnd || position === originalStart || includeEnd && position === originalEnd) {
				results.push(segments[i]);
			}
		}
		return results.reverse();
	}
}

interface OriginalIndex {
	segments: readonly NormalizedSpanMapSegment[];
	/** The largest original end up to each segment, which tells a search backwards when to stop. */
	maxEnds: readonly number[];
}

function createOriginalIndex(segments: readonly NormalizedSpanMapSegment[]): OriginalIndex {
	const sorted = [...segments].sort((a, b) =>
		a.originalStart - b.originalStart || a.originalEnd - b.originalEnd || a.virtualStart - b.virtualStart
	);
	let maxEnd = 0;
	return { segments: sorted, maxEnds: sorted.map(segment => maxEnd = Math.max(maxEnd, segment.originalEnd)) };
}

/** The number of leading items that `test` is true for. */
function partitionPoint<T>(items: readonly T[], test: (item: T) => boolean) {
	let low = 0;
	let high = items.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (test(items[middle])) {
			low = middle + 1;
		}
		else {
			high = middle;
		}
	}
	return low;
}

function fidelityOf({ segment, inside }: VirtualLocation) {
	if (!inside) {
		return SpanMapFidelity.None;
	}
	return segment!.kind === SpanMapKind.Verbatim ? SpanMapFidelity.Exact : SpanMapFidelity.Atom;
}

function toOriginal(position: number, { segment, inside }: VirtualLocation, isEnd: boolean) {
	if (!segment || !inside) {
		return segment?.originalEnd ?? 0;
	}
	const { virtualStart, originalStart, originalEnd } = segment;
	if (segment.kind === SpanMapKind.Verbatim) {
		return Math.min(originalStart + position - virtualStart, originalEnd);
	}
	return isEnd ? originalEnd : originalStart;
}

function toVirtual(position: number, segment: SpanMapSegment, isEnd: boolean) {
	const { originalStart, virtualStart, virtualEnd } = segment;
	if (segment.kind === SpanMapKind.Verbatim) {
		return Math.min(virtualStart + position - originalStart, virtualEnd);
	}
	return isEnd ? virtualEnd : virtualStart;
}

/** What is wrong with the `segments` of a `SpanMap` between two texts; undefined if nothing is. */
export function getSegmentError(
	segments: readonly SpanMapSegment[],
	virtualText: string,
	originalText: string,
): string | undefined {
	let previous: SpanMapSegment | undefined;
	for (const segment of segments) {
		const { virtualStart, virtualEnd, originalStart, originalEnd, kind } = segment;
		if (!(0 <= virtualStart && virtualStart <= virtualEnd && virtualEnd <= virtualText.length)) {
			return `${describe(segment)} is outside the generated text, which has the length ${virtualText.length}`;
		}
		if (!(0 <= originalStart && originalStart <= originalEnd && originalEnd <= originalText.length)) {
			return `${describe(segment)} is outside the source text, which has the length ${originalText.length}`;
		}
		if (previous && virtualStart < previous.virtualEnd) {
			return `${describe(segment)} overlaps ${describe(previous)} in the generated text`;
		}
		if (kind === SpanMapKind.Verbatim) {
			const generated = virtualText.slice(virtualStart, virtualEnd);
			const source = originalText.slice(originalStart, originalEnd);
			if (generated !== source) {
				let i = 0;
				while (generated[i] === source[i]) {
					i++;
				}
				const [actual, expected] = [generated, source].map(text => JSON.stringify(text.slice(i, i + 20)));
				return `${
					describe(segment)
				} is verbatim, but the generated text has ${actual} where the source has ${expected}`;
			}
		}
		previous = segment;
	}
}

function describe({ virtualStart, virtualEnd, originalStart, originalEnd }: SpanMapSegment) {
	return `the segment { virtualStart: ${virtualStart}, virtualEnd: ${virtualEnd}, originalStart: ${originalStart}, originalEnd: ${originalEnd} }`;
}
