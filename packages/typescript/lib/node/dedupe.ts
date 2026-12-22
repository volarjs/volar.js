import type * as ts from 'typescript';

export function dedupeDocumentSpans<T extends ts.DocumentSpan>(items: T[]): T[] {
	return dedupe(items, getDocumentSpanKey);
}

/** One symbol for each definition, with the references of all that TypeScript found for it. */
export function dedupeReferencedSymbols(symbols: ts.ReferencedSymbol[]): ts.ReferencedSymbol[] {
	const references = new Map<string, ts.ReferencedSymbolEntry[]>();
	for (const symbol of symbols) {
		const key = getDocumentSpanKey(symbol.definition);
		const found = references.get(key);
		if (found) {
			found.push(...symbol.references);
		}
		else {
			references.set(key, [...symbol.references]);
		}
	}
	return dedupe(symbols, symbol => getDocumentSpanKey(symbol.definition))
		.map(symbol => ({
			...symbol,
			references: dedupeDocumentSpans(references.get(getDocumentSpanKey(symbol.definition))!),
		}));
}

function getDocumentSpanKey({ fileName, textSpan }: ts.DocumentSpan) {
	return [fileName, textSpan.start, textSpan.length].join(':');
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
