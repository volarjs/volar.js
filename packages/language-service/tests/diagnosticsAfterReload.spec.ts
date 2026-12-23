import type { LanguagePlugin } from '@volar/language-core';
import { SpanMapKind } from '@volar/language-core';
import { expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { createLanguageService, type LanguageServicePlugin } from '../index';
import { createHost } from './host';

const languagePlugin: LanguagePlugin = {
	createVirtualCode: (_fileName, text) => ({
		embeddedCodes: [{
			id: 'code',
			languageId: 'generated',
			text,
			mappings: [{
				virtualStart: 0,
				virtualEnd: text.length,
				originalStart: 0,
				originalEnd: text.length,
				kind: SpanMapKind.Verbatim,
			}],
		}],
	}),
};

const range: vscode.Range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };

const servicePlugin: LanguageServicePlugin = {
	capabilities: {
		diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
		codeActionProvider: {},
	},
	create: () => ({
		provideDiagnostics: () => [{ range, message: 'wrong', data: 'fix' }],
		provideCodeActions: (_document, _range, { diagnostics }) =>
			diagnostics.map(({ data }) => ({ title: data as string, command: { title: '', command: '' } })),
	}),
};

it.each([['generated from', languagePlugin], ['without generated code', undefined]])(
	'the editor has a quick fix for the diagnostics of a file %s that it got before a reload of the project',
	async (_title, languagePlugin) => {
		const uri = URI.parse('file:///a.test');
		const host = createHost(languagePlugin);
		const createService = () => createLanguageService(host, [servicePlugin], { workspaceFolders: [] });

		host.set(uri, 'a');
		const before = createService();
		await before.getDiagnostics(uri);
		host.set(uri, 'ab');
		// as they come back from the editor
		const diagnostics: vscode.Diagnostic[] = JSON.parse(JSON.stringify(await before.getDiagnostics(uri)));

		const after = createService();
		const getTitles = async () =>
			(await after.getCodeActions(uri, range, { diagnostics }))?.map(({ title }) => title) ?? [];
		expect(await getTitles()).toEqual(['fix']);

		// not for a text that they are not about
		host.set(uri, 'b');
		expect(await getTitles()).toEqual([]);
		host.set(uri, 'ab');
		expect(await getTitles()).toEqual(['fix']);
	},
);
