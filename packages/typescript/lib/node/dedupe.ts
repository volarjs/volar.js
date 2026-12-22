import type * as ts from 'typescript';

export function dedupeDocumentSpans<T extends ts.DocumentSpan>(items: T[]): T[] {
	return dedupe(items, item =>
		[
			item.fileName,
			item.textSpan.start,
			item.textSpan.length,
		].join(':'));
}

/** Keeps the first of the items with the same key, and the order that TypeScript gave them. */
function dedupe<T>(items: T[], getKey: (item: T) => string): T[] {
	const map = new Map<string, T>();
	for (const item of items) {
		const key = getKey(item);
		if (!map.has(key)) {
			map.set(key, item);
		}
	}
	return [...map.values()];
}
