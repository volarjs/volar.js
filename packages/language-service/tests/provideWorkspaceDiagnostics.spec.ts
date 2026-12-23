import { type LanguagePlugin, SpanMapKind } from '@volar/language-core';
import { expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { createLanguageService, type LanguageServicePlugin } from '../index';
import { createHost } from './host';

const source = 'first second';
const uri = URI.parse('file:///a.test');
const other = URI.parse('file:///b.test');

function rangeOf(text: string, name: string): vscode.Range {
	const start = text.indexOf(name);
	return { start: { line: 0, character: start }, end: { line: 0, character: start + name.length } };
}

const languagePlugin: LanguagePlugin = {
	createVirtualCode: (_fileName, text) => ({
		id: 'root',
		languageId: 'test',
		text,
		mappings: [],
		embeddedCodes: ['first', 'second'].map(name => ({
			id: name,
			languageId: 'embedded',
			text: `(${name})`,
			mappings: [{
				virtualStart: 1,
				virtualEnd: 1 + name.length,
				originalStart: source.indexOf(name),
				originalEnd: source.indexOf(name) + name.length,
				kind: SpanMapKind.Verbatim,
			}],
		})),
	}),
};

it('makes one report for a file, of all of its embedded documents and all plugins', async () => {
	const createPlugin = (
		getReports: (getUri: (id: string) => string) => vscode.WorkspaceFullDocumentDiagnosticReport[],
	) =>
		({
			capabilities: { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: true } },
			create: context => ({
				provideWorkspaceDiagnostics: () => getReports(id => context.encodeEmbeddedDocumentUri(uri, id).toString()),
			}),
		}) satisfies LanguageServicePlugin;
	const host = createHost(languagePlugin);
	host.set(uri, source);
	const service = createLanguageService(host, [
		createPlugin(getUri =>
			['first', 'second'].map(name => ({
				kind: 'full',
				uri: getUri(name),
				version: 1,
				items: [
					{ range: rangeOf(`(${name})`, name), message: name },
					{ range: rangeOf(`(${name})`, '('), message: 'generated' },
				],
			}))
		),
		createPlugin(() =>
			[uri, other].map(uri => ({
				kind: 'full',
				uri: uri.toString(),
				version: 2,
				items: [{ range: rangeOf(source, source), message: 'whole' }],
			}))
		),
	], { workspaceFolders: [] });

	expect(await service.getWorkspaceDiagnostics()).toEqual([
		{
			kind: 'full',
			uri: uri.toString(),
			// the version of an embedded document is not one that the editor knows
			version: null,
			items: [
				{ range: rangeOf(source, 'first'), message: 'first' },
				{ range: rangeOf(source, 'second'), message: 'second' },
				{ range: rangeOf(source, source), message: 'whole' },
			],
		},
		{
			kind: 'full',
			uri: other.toString(),
			version: 2,
			items: [{ range: rangeOf(source, source), message: 'whole' }],
		},
	]);
});
