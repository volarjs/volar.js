import { expect, test } from 'vitest';
import type * as vscode from 'vscode';
import { addContributedCustomData } from '../lib/customData';

const api = {
	Uri: { joinPath: (folder: URL, file: string) => new URL(file, folder) },
	extensions: {
		all: [
			{ contributes: { html: { customData: ['./html.json'] }, css: { customData: ['data/css.json'] } } },
			{ contributes: { html: { customData: ['https://example.com/html.json'] } } },
			{ contributes: {} },
			{},
		].map((packageJSON, i) => ({ packageJSON, extensionUri: new URL(`file:///extensions/${i}/`) })),
	},
} as unknown as Pick<typeof vscode, 'extensions' | 'Uri'>;

test('the files that extensions contribute come after those of the setting', () => {
	expect(addContributedCustomData('html.customData', ['./mine.json'], api)).toEqual([
		'./mine.json',
		'file:///extensions/0/html.json',
		'https://example.com/html.json',
	]);
	expect(addContributedCustomData('css.customData', null, api)).toEqual(['file:///extensions/0/data/css.json']);
});

test('other settings are not changed', () => {
	const value = { customData: [] };
	expect(addContributedCustomData('html', value, api)).toBe(value);
	expect(addContributedCustomData(undefined, value, api)).toBe(value);
});
