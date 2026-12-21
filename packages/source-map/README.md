# @volar/source-map

Maps positions and ranges between virtual (generated) and original (source) text, in the span map model of
TypeScript 7.1: `SpanMapSegment`, `SpanMapKind`, `SpanMapFeature` and `SpanMapFidelity` have the shape and values
of their counterparts in `typescript/ast`.

## `SpanMapSegment`

```ts
interface SpanMapSegment {
	virtualStart: number;
	virtualEnd: number;
	originalStart: number;
	originalEnd: number;
	kind: SpanMapKind;
	features?: SpanMapFeature; // SpanMapFeature.All if omitted
}
```

Ranges are half-open (`[start, end)`). The segments of one map are disjoint in the virtual text and lie inside both texts, in
any order, and a verbatim segment has the same text in both; `getSegmentError(segments, virtualText, originalText)` says what
is wrong if they are not. One original range
can have several virtual ranges.

- `SpanMapKind.Verbatim`: the spans hold the same text, and offsets inside map 1:1.
- `SpanMapKind.Atom`: the spans map as a whole. An offset inside maps to the start, a range inside to the whole other span.
- `SpanMapKind.Alias`: maps as `Atom`. It exists for parity with TS.
- `features`: the `SpanMapFeature` bits of the language features that the segment takes part in.

Some language features of `@volar/language-service` have no bit of their own and use another one:

| Bit | Also for |
|---|---|
| `DocumentSymbols` | document colors, document links |
| `Hover` | inline values |
| `References` | monikers, file references |
| `CallHierarchy` | type hierarchy |
| `Definition` | declaration |

```ts
const segment: SpanMapSegment = {
	virtualStart: 30,
	virtualEnd: 40,
	originalStart: 10,
	originalEnd: 20,
	kind: SpanMapKind.Verbatim,
	features: SpanMapFeature.Hover | SpanMapFeature.Completion,
};
```

## `SpanMap`

```ts
const map = new SpanMap(segments);
map.virtualToOriginalPosition(position): MappedPosition;
map.virtualToOriginalPositionForFeature(position, feature): MappedPosition;
map.virtualToOriginalSpan({ pos, end }): MappedRange;
map.virtualToOriginalSpanForFeature({ pos, end }, feature): MappedRange;
map.originalToVirtualPositions(position, feature): readonly MappedPosition[];
map.originalToVirtualSpans({ pos, end }, feature): readonly MappedRange[];

interface MappedPosition { position: number; fidelity: SpanMapFidelity }
interface MappedRange { range: { pos: number; end: number }; fidelity: SpanMapFidelity }
```

Every method answers as the one of the same name of `SpanMap` of `typescript/ast`; a test compares the two. This package does
not depend on `typescript`.

From virtual to original there is one result, and its `fidelity` says what it is worth:

| `SpanMapFidelity` | |
|---|---|
| `Exact` | inside one verbatim segment |
| `Atom` | inside one atom or alias |
| `Approximate` | a range over several segments, or partly outside of them |
| `None` | outside of every segment: the end of the segment before it, or 0. `...ForFeature` gives it too, if the text is not covered by segments that take part in `feature` |

- The end of a segment does not belong to it, except for the last segment.

From original to virtual there are any number of results, in virtual order; none if no segment that takes part in `feature`
has the place.

- The end of a segment belongs to it.
- A range that no single segment contains maps from a segment of its start to the nearest segment of its last character, as
  `Approximate`. If one of these ranges contains another, only the smaller one is a result.

`map.segments` are the segments sorted by virtual start, with omitted `features` as `SpanMapFeature.All`.

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for more details.
