import { expect, it } from 'vitest';
import { createLanguage, type IScriptSnapshot, type LanguagePlugin, SpanMapKind, type SpanMapSegment } from '../index';

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

function getMap(ranges: [virtualStart: number, originalStart: number][]) {
	const plugin: LanguagePlugin<string> = {
		getLanguageId: () => 'test',
		createVirtualCode: () => ({
			id: 'template',
			languageId: 'html',
			snapshot: snapshotOf('0123456789'),
			mappings: ranges.map(([virtualStart, originalStart]): SpanMapSegment => ({
				virtualStart,
				virtualEnd: virtualStart + 4,
				originalStart,
				originalEnd: originalStart + 4,
				kind: SpanMapKind.Atom,
			})),
		}),
	};
	const language = createLanguage([plugin], new Map(), () => {});
	const script = language.scripts.set('/a.test', snapshotOf('01234567'), 'test')!;
	return language.maps.get(script.generated!.root);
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
