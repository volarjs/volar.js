export { SpanMap, SpanMapFeature, SpanMapFidelity, SpanMapKind } from '@volar/source-map';
export * from './lib/editor';
export * from './lib/types';

import { getSegmentError, SpanMap } from '@volar/source-map';
import type { Mapper, VirtualCode } from './lib/types';

/** The map between `virtualCode` and the text that it was generated from, `source`, which is that of the file `sourceName`. */
export function createMapper(virtualCode: VirtualCode, source: string, sourceName: string): Mapper {
	const map = new SpanMap(virtualCode.mappings);
	const error = getSegmentError(map.segments, virtualCode.text, source);
	if (error) {
		throw new Error(`Invalid mappings of the virtual code "${virtualCode.id}" of ${sourceName}: ${error}.`);
	}
	return map;
}

export function* forEachEmbeddedCode(virtualCode: VirtualCode): Generator<VirtualCode> {
	yield virtualCode;
	if (virtualCode.embeddedCodes) {
		for (const embeddedCode of virtualCode.embeddedCodes) {
			yield* forEachEmbeddedCode(embeddedCode);
		}
	}
}
