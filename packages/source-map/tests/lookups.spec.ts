import { describe, expect, test } from 'vitest';
import { getSegmentError, SpanMap, SpanMapFeature, SpanMapFidelity, SpanMapKind, type SpanMapSegment } from '../index';

const { Verbatim, Atom, Alias } = SpanMapKind;
const { All, Hover, Rename, None } = SpanMapFeature;

function segment(
	virtual: [start: number, end: number],
	original: [start: number, end: number],
	kind = Verbatim,
	features?: SpanMapFeature,
): SpanMapSegment {
	return {
		virtualStart: virtual[0],
		virtualEnd: virtual[1],
		originalStart: original[0],
		originalEnd: original[1],
		kind,
		features,
	};
}

describe('SpanMap', () => {
	test('sorts the segments, and takes omitted features as all of them', () => {
		const map = new SpanMap([segment([10, 13], [5, 8], Verbatim, Hover), segment([0, 3], [0, 3])]);
		expect(map.segments.map(({ virtualStart, features }) => [virtualStart, features])).toEqual([[0, All], [10, Hover]]);
	});

	test('maps a gap to the end of the segment before it, as None', () => {
		const map = new SpanMap([segment([2, 5], [0, 3]), segment([10, 13], [5, 8])]);
		expect(map.virtualToOriginalPosition(1)).toEqual({ position: 0, fidelity: SpanMapFidelity.None });
		expect(map.virtualToOriginalPosition(7)).toEqual({ position: 3, fidelity: SpanMapFidelity.None });
		expect(map.virtualToOriginalSpan({ pos: 6, end: 8 })).toEqual({
			range: { pos: 3, end: 3 },
			fidelity: SpanMapFidelity.None,
		});
		expect(map.originalToVirtualPositions(4, All)).toEqual([]);
		expect(new SpanMap([]).originalToVirtualPositions(0, All)).toEqual([]);
	});

	test('maps an atom or an alias as a whole', () => {
		for (const kind of [Atom, Alias]) {
			const map = new SpanMap([segment([10, 16], [0, 7], kind)]);
			expect(map.originalToVirtualPositions(3, All)).toEqual([{ position: 10, fidelity: SpanMapFidelity.Atom }]);
			expect(map.originalToVirtualPositions(7, All)).toEqual([{ position: 16, fidelity: SpanMapFidelity.Atom }]);
			expect(map.virtualToOriginalSpan({ pos: 11, end: 13 })).toEqual({
				range: { pos: 0, end: 7 },
				fidelity: SpanMapFidelity.Atom,
			});
		}
	});

	test('maps through the segments that take part in the feature', () => {
		const map = new SpanMap([
			segment([0, 5], [0, 5], Verbatim, Hover),
			segment([10, 15], [0, 5], Verbatim, Rename),
			segment([20, 25], [0, 5]),
			segment([30, 35], [0, 5], Verbatim, None),
		]);
		const positions = (feature: SpanMapFeature) =>
			map.originalToVirtualPositions(2, feature).map(({ position }) => position);
		expect(positions(Rename)).toEqual([12, 22]);
		expect(positions(All)).toEqual([2, 12, 22]);
		expect(map.virtualToOriginalPositionForFeature(12, Hover).fidelity).toBe(SpanMapFidelity.None);
		expect(map.virtualToOriginalPositionForFeature(12, Rename).fidelity).toBe(SpanMapFidelity.Exact);
	});
});

describe('getSegmentError', () => {
	const text = '0123456789';

	test('accepts segments in virtual order that map any part of the source, more than once too', () => {
		const segments = [
			segment([0, 3], [5, 8]),
			segment([3, 6], [5, 8]),
			segment([6, 6], [0, 0]),
			segment([6, 9], [0, 1], Atom),
		];
		expect(getSegmentError(segments, '567567any', text)).toBeUndefined();
	});

	test('names a segment that overlaps another one', () => {
		expect(getSegmentError([segment([0, 5], [0, 5]), segment([4, 6], [5, 7])], text, text)).toBe(
			'the segment { virtualStart: 4, virtualEnd: 6, originalStart: 5, originalEnd: 7 } overlaps '
				+ 'the segment { virtualStart: 0, virtualEnd: 5, originalStart: 0, originalEnd: 5 } in the generated text',
		);
	});

	test('names a segment outside one of the texts', () => {
		expect(getSegmentError([segment([0, 11], [0, 5])], text, text)).toContain('is outside the generated text');
		expect(getSegmentError([segment([0, 5], [0, 11])], text, text)).toContain('is outside the source text');
		expect(getSegmentError([segment([0, 5], [-1, 4])], text, text)).toContain('is outside the source text');
		expect(getSegmentError([segment([3, 2], [0, 1])], text, text)).toContain('is outside the generated text');
		expect(getSegmentError([segment([0, 5], [NaN, 5])], text, text)).toContain('is outside the source text');
	});

	test('names a verbatim segment whose texts differ, in length or only in content, and where', () => {
		expect(getSegmentError([segment([1, 4], [1, 4])], '01x3', text)).toBe(
			'the segment { virtualStart: 1, virtualEnd: 4, originalStart: 1, originalEnd: 4 } is verbatim, '
				+ 'but the generated text has "x3" where the source has "23"',
		);
		expect(getSegmentError([segment([0, 5], [0, 1])], '01234', text)).toContain('has "1234" where the source has ""');
		expect(getSegmentError([segment([0, 5], [0, 1], Atom)], '01234', text)).toBeUndefined();
	});
});
