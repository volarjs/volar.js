import { createScriptReader, type LanguagePlugin } from '@volar/language-core';
import { expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import { createLanguageService, createUriMap, type ProjectContext } from '../index';

// Each `!` in a file is an error of the plugin.
const languagePlugin: LanguagePlugin = {
	languages: { marks: ['.marks'] },
	createVirtualCode: (_fileName, languageId, snapshot) => ({
		id: 'root',
		languageId,
		text: snapshot.getText(0, snapshot.getLength()),
		mappings: [],
		diagnostics: [...snapshot.getText(0, snapshot.getLength()).matchAll(/!/g)].map(({ index }) => ({
			messageText: 'Unexpected !',
			start: index,
			length: 1,
			code: 123,
		})),
	}),
};

async function getDiagnostics(project: ProjectContext, plugin = languagePlugin) {
	const uri = URI.parse('file:///a.marks');
	let snapshot = createSnapshot('a\n !');
	const languageService = createLanguageService(
		createScriptReader([plugin], () => ({ id: uri, fileName: uri.path, snapshot }), URI.file, createUriMap()),
		[],
		{ workspaceFolders: [] },
		project,
	);
	const before = await languageService.getDiagnostics(uri);
	snapshot = createSnapshot('a');
	return { before, after: await languageService.getDiagnostics(uri) };
}

function createSnapshot(text: string) {
	return {
		getText: (start: number, end: number) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

it('reports the errors that the language plugin found in a script of a TypeScript project', async () => {
	expect(await getDiagnostics({ typescript: {} } as ProjectContext)).toEqual({
		before: [{
			range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } },
			severity: 1,
			message: 'Unexpected !',
			code: 123,
			source: 'marks',
		}],
		after: [],
	});
});

it('names the source that the language plugin has for its errors', async () => {
	const project = { typescript: {} } as ProjectContext;
	const { before } = await getDiagnostics(project, { ...languagePlugin, diagnosticSource: 'marks-parser' });
	expect(before.map(({ source }) => source)).toEqual(['marks-parser']);
});

it('leaves them to the TypeScript plugin in a project without TypeScript', async () => {
	expect(await getDiagnostics({})).toEqual({ before: [], after: [] });
});
