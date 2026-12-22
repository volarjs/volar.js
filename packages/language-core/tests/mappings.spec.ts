import { expect, it } from 'vitest';
import { createMapper, SpanMapKind, type SpanMapSegment } from '../index';

function getMap(ranges: [virtualStart: number, originalStart: number][]) {
	const mappings = ranges.map(([virtualStart, originalStart]): SpanMapSegment => ({
		virtualStart,
		virtualEnd: virtualStart + 4,
		originalStart,
		originalEnd: originalStart + 4,
		kind: SpanMapKind.Atom,
	}));
	return createMapper({ id: 'template', languageId: 'html', text: '0123456789', mappings }, '01234567', '/a.test');
}

it('takes the mappings of a virtual code in any order', () => {
	expect(getMap([[5, 0], [1, 0]]).segments.map(segment => segment.virtualStart)).toEqual([1, 5]);
});

it('throws for mappings that overlap or leave a text, and names the script, the virtual code and the segment', () => {
	expect(() => getMap([[0, 0], [3, 4]])).toThrow(
		'Invalid mappings of the virtual code "template" of /a.test: '
			+ 'the segment { virtualStart: 3, virtualEnd: 7, originalStart: 4, originalEnd: 8 } overlaps',
	);
	expect(() => getMap([[0, 5]])).toThrow('is outside the source text, which has the length 8');
	expect(() => getMap([[7, 0]])).toThrow('is outside the generated text, which has the length 10');
});
