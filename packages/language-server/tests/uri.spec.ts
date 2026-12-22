import { describe, expect, test } from 'vitest';
import { URI } from 'vscode-uri';
import { createUriConverter } from '../lib/utils/uriConverter';

describe('URI', () => {
	test('recoverable', () => {
		const uriConverter = createUriConverter([URI.parse('file:///')]);
		const cases = [
			'file:///a/b/c',
			'test://test/test.html',
			'file:///c:/a/b/c',
			'file:///C:/a/b/c',
			'untitled:Untitled-1',
			'vscode-notebook-cell:///a/b/c.one.ts',
			'vscode-notebook-cell:///a/b/c.one.ts#xdf4Gt6/a',
			'vscode-notebook-cell:///a/b/c.one.ts##a/%/v',
		];

		for (const uri of cases) {
			const a = uriConverter.asUri(uriConverter.asFileName(URI.parse(uri))).toString();
			const b = URI.parse(uri).toString();
			expect(a).toBe(b);
		}
	});

	test('file names', () => {
		const names = (folder: string, uris: string[]) => {
			const { asFileName } = createUriConverter([URI.parse(folder)]);
			return uris.map(uri => asFileName(URI.parse(uri)));
		};

		expect(names('file:///a', [
			'file:///a/b.vue',
			'file:///c%3A/a/b.vue',
			'file:///C:/a/b.vue',
			'untitled:Untitled-1',
			'untitled:/a/New.vue',
			'git:/a/b.vue?%7B%22ref%22%3A%22~%22%7D',
			'vscode-notebook-cell:/a/b.ipynb#W0sZmlsZQ',
		])).toEqual([
			'/a/b.vue',
			'c:/a/b.vue',
			'c:/a/b.vue',
			'/untitled%3A%2F%2FUntitled-1',
			'/untitled%3A%2F%2F/a/New.vue',
			'/git%3A%2F%2F/a/b.vue',
			'/vscode-notebook-cell%3A%2F%2F/a/b.ipynb/%23W0sZmlsZQ',
		]);
		expect(names('vscode-vfs://github/o/r', [
			'vscode-vfs://github/o/r/src/a.vue',
			'untitled:Untitled-1',
		])).toEqual(['/o/r/src/a.vue', '/untitled%3A%2F%2FUntitled-1']);
	});

	test('HTTPs', () => {
		const uriConverter = createUriConverter([URI.parse('http://a')]);

		expect(uriConverter.asFileName(URI.parse('http://a/b'))).toBe('/b');
		expect(uriConverter.asFileName(URI.parse('https://a/b'))).toBe('/https%3A%2F%2Fa/b');
		expect(uriConverter.asFileName(URI.parse('https://a/b/##a/%/v'))).toBe('/https%3A%2F%2Fa/b//%23%23a%2F%25%2Fv');

		expect(uriConverter.asUri('/b').toString()).toBe('http://a/b');
		expect(uriConverter.asUri('/c').toString()).toBe('http://a/c');
		expect(uriConverter.asUri('/https%3A%2F%2Fa/d').toString()).toBe('https://a/d');
	});

	test('Empty Root Folders', () => {
		const uriConverter = createUriConverter([]);

		expect(uriConverter.asFileName(URI.parse('file:///a/b'))).toBe('/a/b');
		expect(uriConverter.asUri('/a/b').toString()).toBe('file:///a/b');

		const untitled = uriConverter.asFileName(URI.parse('untitled:Untitled-1'));
		expect(uriConverter.asUri(untitled).toString()).toBe('untitled:Untitled-1');
	});
});
