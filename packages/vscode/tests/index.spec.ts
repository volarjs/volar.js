import { describe, expect, test } from 'vitest';

describe('vscode', () => {
	test('vscode versions should be consistent ', () => {
		const languageClientVersion = require('vscode-languageclient/package.json').engines.vscode;
		const typesVersion = require('../package.json').devDependencies['@types/vscode'];

		expect(typesVersion).toBe(languageClientVersion);
	});

	// An extension chooses the client, so the oldest that it may choose is the one to compile with.
	test('compiles with the oldest `vscode-languageclient` that it supports', () => {
		const { peerDependencies, devDependencies } = require('../package.json');

		expect(devDependencies['vscode-languageclient'])
			.toBe(peerDependencies['vscode-languageclient'].split(' || ')[0]);
	});
});
