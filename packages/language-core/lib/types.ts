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

export type MapperFactory = (segments: readonly SpanMapSegment[]) => Mapper;

export interface Language<T = unknown> {
	mapperFactory: MapperFactory;
	plugins: LanguagePlugin<T>[];
	scripts: {
		get(id: T): SourceScript<T> | undefined;
		/**
		 * `plugins` are the plugins that may map this script, in order; all plugins of the language if omitted.
		 * They are asked for the language ID if there is none, and for the virtual code. A script with generated code keeps the
		 * plugin that made it as long as that has some for the new content; `delete` the script first to hand it to another one.
		 */
		set(
			id: T,
			snapshot: IScriptSnapshot,
			languageId?: string,
			plugins?: LanguagePlugin<T>[],
		): SourceScript<T> | undefined;
		delete(id: T): void;
		fromVirtualCode(virtualCode: VirtualCode): SourceScript<T>;
	};
	maps: {
		/** The map between a virtual code and the script it is generated from, `scripts.fromVirtualCode(virtualCode)`. */
		get(virtualCode: VirtualCode): Mapper;
	};
}

export interface SourceScript<T = unknown> {
	id: T;
	languageId: string;
	snapshot: IScriptSnapshot;
	generated?: {
		root: VirtualCode;
		languagePlugin: LanguagePlugin<T>;
		embeddedCodes: Map<string, VirtualCode>;
	};
}

export interface VirtualCode {
	id: string;
	languageId: string;
	snapshot: IScriptSnapshot;
	/**
	 * In any order, but disjoint in this code, inside both texts, and with the same text on both sides if they are verbatim:
	 * `Language.maps.get` throws if they are not.
	 */
	mappings: SpanMapSegment[];
	embeddedCodes?: VirtualCode[];
}

export interface LanguagePlugin<T = unknown, K extends VirtualCode = VirtualCode> {
	/**
	 * For files that are not opened in the IDE, the language ID will not be synchronized to the language server, so a hook is needed to parse the language ID of files that are known extension but not opened in the IDE.
	 */
	getLanguageId(scriptId: T): string | undefined;
	/**
	 * Generate a virtual code.
	 */
	createVirtualCode?(scriptId: T, languageId: string, snapshot: IScriptSnapshot): K | undefined;
	/**
	 * Incremental update a virtual code. If not provide, call createVirtualCode again.
	 */
	updateVirtualCode?(scriptId: T, virtualCode: K, newSnapshot: IScriptSnapshot): K | undefined;
	/**
	 * Cleanup a virtual code.
	 */
	disposeVirtualCode?(scriptId: T, virtualCode: K): void;
}

export interface IScriptSnapshot {
	/** Gets a portion of the script snapshot specified by [start, end). */
	getText(start: number, end: number): string;
	/** Gets the length of this script snapshot. */
	getLength(): number;
	/**
	 * Gets the TextChangeRange that describe how the text changed between this text and
	 * an older version.  This information is used by the incremental parser to determine
	 * what sections of the script need to be re-parsed.  'undefined' can be returned if the
	 * change range cannot be determined.  However, in that case, incremental parsing will
	 * not happen and the entire document will be re - parsed.
	 */
	getChangeRange(oldSnapshot: IScriptSnapshot): TextChangeRange | undefined;
	/** Releases all resources held by this script snapshot */
	dispose?(): void;
}

export interface TextChangeRange {
	span: TextSpan;
	newLength: number;
}

export interface TextSpan {
	start: number;
	length: number;
}
