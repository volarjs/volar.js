import type { SpanMap, SpanMapSegment } from '@volar/source-map';

export type {
	MappedPosition,
	MappedRange,
	NormalizedSpanMapSegment,
	SpanMapSegment,
	TextRange,
} from '@volar/source-map';

/** Maps between a virtual code and its source. `SpanMap` of `typescript/ast` is one, and so is `SpanMap` of `@volar/source-map`. */
export type Mapper = Pick<
	SpanMap,
	| 'segments'
	| 'virtualToOriginalPosition'
	| 'virtualToOriginalPositionForFeature'
	| 'virtualToOriginalSpan'
	| 'virtualToOriginalSpanForFeature'
	| 'originalToVirtualPositions'
	| 'originalToVirtualSpans'
>;

/**
 * Generates code from the files of a language, as a content mapper of TypeScript 7.1 does. It keeps no state, and knows nothing of
 * the documents of a host: the host decides which plugin a document is given to.
 */
export interface LanguagePlugin<K extends GeneratedCode = GeneratedCode> {
	/**
	 * The code of a file, a pure function of its name and its text.
	 *
	 * `fileName` has slashes on every system. It is absolute for a file. A document that is not a file has a name too, as
	 * `^/untitled/ts-nul-authority/Untitled-1`, in which nothing is found on the disk.
	 *
	 * The result is never changed after it is returned: another text gives another result.
	 *
	 * `old` is a result of this plugin for an earlier text of the same file, if the host kept one. It only saves time: the result
	 * equals the one without it. What others can read of `old` stays as it is, since a request may still read it. State that only
	 * the plugin reads may move from `old` to the result; the same `old` can be passed again after that. The result does not refer
	 * to `old`.
	 */
	createVirtualCode(fileName: string, text: string, old?: K): K;
}

/**
 * What is generated from a file. The file itself is not in here: the service plugins are asked about it too, in the language that
 * the host has for it. A plugin may keep more in this object, such as the syntax tree of the file.
 */
export interface GeneratedCode {
	readonly embeddedCodes: readonly VirtualCode[];
	readonly languageId?: never;
	readonly mappings?: never;
}

/** A text that is generated from a file, in a language of its own. */
export interface VirtualCode {
	/**
	 * Names this code among all codes of the file: two with the same ID are an error. A code that has the same ID after an edit is
	 * taken for the same one.
	 */
	readonly id: string;
	readonly languageId: string;
	readonly text: string;
	/**
	 * In any order, but disjoint in this code, inside both texts, and with the same text on both sides if they are verbatim. The
	 * requests that read the map of a code fail if they are not.
	 */
	readonly mappings: readonly SpanMapSegment[];
	/** Codes that hold a part of this one in another language. */
	readonly embeddedCodes?: readonly VirtualCode[];
}
