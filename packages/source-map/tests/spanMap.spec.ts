import { expect, test } from 'vitest';
import { SpanMap, SpanMapFeature, SpanMapFidelity, SpanMapKind, type SpanMapSegment } from '../index';

// volar.js installs TS 7.1 as `typescript-7`; language-tools, which has this package as a submodule, as `typescript`
const tsPackage = ['typescript-7', 'typescript'].find(name => {
	try {
		return require(`${name}/package.json`).version.startsWith('7.');
	}
	catch {
		return false;
	}
});

test('the span map enums have the members and values of TS 7.1', () => {
	expect(tsPackage).toBeDefined();
	const ts = require(`${tsPackage}/ast`);
	for (
		const [name, ours] of [['SpanMapKind', SpanMapKind], ['SpanMapFeature', SpanMapFeature], [
			'SpanMapFidelity',
			SpanMapFidelity,
		]] as const
	) {
		expect({ name, members: { ...ours } }).toEqual({ name, members: { ...ts[name] } });
	}
});

test('every lookup answers as SpanMap of TS 7.1', () => {
	const ts = require(`${tsPackage}/ast`);
	const random = createRandom();
	const features = [SpanMapFeature.Hover, SpanMapFeature.Rename, SpanMapFeature.All];

	for (let i = 0; i < 300; i++) {
		const { segments, virtualLength, originalLength } = createSegments(random);
		const ours = new SpanMap(segments);
		const theirs: SpanMap = new ts.SpanMap(segments);
		const compare = (query: string, ask: (map: SpanMap) => unknown) => {
			const [actual, expected] = [ask(ours), ask(theirs)];
			// `toEqual` takes too long for each of the lookups
			if (JSON.stringify(actual) !== JSON.stringify(expected)) {
				expect({ segments, query, result: actual }).toEqual({ segments, query, result: expected });
			}
		};

		compare('segments', map => map.segments);
		for (let pos = 0; pos <= virtualLength + 1; pos++) {
			compare(`virtual ${pos}`, map => map.virtualToOriginalPosition(pos));
			for (const feature of features) {
				compare(`virtual ${pos} for ${feature}`, map => map.virtualToOriginalPositionForFeature(pos, feature));
			}
			for (let end = pos - 1; end <= virtualLength + 1; end++) {
				compare(`virtual ${pos}-${end}`, map => map.virtualToOriginalSpan({ pos, end }));
				for (const feature of features) {
					compare(
						`virtual ${pos}-${end} for ${feature}`,
						map => map.virtualToOriginalSpanForFeature({ pos, end }, feature),
					);
				}
			}
		}
		for (let pos = 0; pos <= originalLength + 1; pos++) {
			for (const feature of features) {
				compare(`original ${pos} for ${feature}`, map => map.originalToVirtualPositions(pos, feature));
				for (let end = pos - 1; end <= originalLength + 1; end++) {
					compare(`original ${pos}-${end} for ${feature}`, map => map.originalToVirtualSpans({ pos, end }, feature));
				}
			}
		}
	}
});

/** Up to five segments in any order, some of them empty, adjacent, or of the same source, disjoint in the virtual text. */
function createSegments(random: (limit: number) => number) {
	const segments: SpanMapSegment[] = [];
	const originalLength = 10;
	let virtualLength = 0;
	for (let count = 1 + random(5); count > 0; count--) {
		const virtualStart = virtualLength + random(3);
		const virtualEnd = virtualStart + random(4);
		const kind = random(3) as SpanMapKind;
		const originalSize = kind === SpanMapKind.Verbatim ? virtualEnd - virtualStart : random(5);
		const originalStart = random(originalLength - originalSize + 1);
		segments.push({
			virtualStart,
			virtualEnd,
			originalStart,
			originalEnd: originalStart + originalSize,
			kind,
			features: [undefined, SpanMapFeature.None, SpanMapFeature.Hover, SpanMapFeature.Rename][random(4)],
		});
		virtualLength = virtualEnd;
	}
	// empty segments keep the place that they have next to one that starts where they are
	if (!random(4) && segments.every(({ virtualStart, virtualEnd }) => virtualStart < virtualEnd)) {
		segments.reverse();
	}
	return { segments, virtualLength, originalLength };
}

/** The same numbers in each run (mulberry32). */
function createRandom() {
	let state = 1;
	return (limit: number) => {
		state = (state + 0x6d2b79f5) | 0;
		let value = Math.imul(state ^ (state >>> 15), 1 | state);
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
		return ((value ^ (value >>> 14)) >>> 0) % limit;
	};
}
