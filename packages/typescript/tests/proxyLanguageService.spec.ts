import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createProxyLanguageService } from '../lib/node/proxyLanguageService';

describe('proxy language service', () => {
	it('uses an assigned method after caching its proxy', () => {
		const original = () => [];
		let replacementCalled = false;
		const replacement = () => {
			replacementCalled = true;
			return [];
		};
		const languageService = {
			getFileReferences: original,
		} as unknown as ts.LanguageService;
		const { proxy, initialize } = createProxyLanguageService(languageService);
		initialize(() => [undefined, undefined, undefined]);

		proxy.getFileReferences('/a.ts');
		proxy.getFileReferences = replacement as ts.LanguageService['getFileReferences'];

		proxy.getFileReferences('/a.ts');
		expect(replacementCalled).toBe(true);
	});

	it('keeps the order of what TypeScript finds', () => {
		const files = ['/b.ts', '/a.ts', '/b.ts', '/c.ts'];
		const { proxy, initialize } = createProxyLanguageService({
			getFileReferences: () => files.map(fileName => ({ fileName, textSpan: { start: 0, length: 1 } })),
		} as unknown as ts.LanguageService);
		initialize(() => [undefined, undefined, undefined]);
		expect(proxy.getFileReferences('/a.ts').map(({ fileName }) => fileName)).toEqual(['/b.ts', '/a.ts', '/c.ts']);
	});
});
