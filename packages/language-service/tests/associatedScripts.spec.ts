import type { IScriptSnapshot, LanguagePlugin, SourceScript } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import { createLanguageService, createScriptReader, createUriMap, type LanguageServicePlugin } from '../index';

const page = URI.parse('test://host/a.page');
const template = URI.parse('test://host/a.tpl');

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

const getText = ({ snapshot }: { snapshot: IScriptSnapshot }) => snapshot.getText(0, snapshot.getLength());

/** The code of a `.page` is its text and that of the `.tpl` of the same name, asked for in capitals: see `setup`. */
const languagePlugin: LanguagePlugin = {
	languages: { page: ['.page'] },
	createVirtualCode(fileName, _languageId, snapshot, { getAssociatedScript }) {
		const text = getText({ snapshot });
		const template = getAssociatedScript(fileName.replace('.page', '.tpl').toUpperCase())!;
		const templateText = getText(template);
		const createMappings = (generatedOffset: number, length: number) => [
			{
				sourceOffsets: [0],
				generatedOffsets: [generatedOffset],
				lengths: [length],
				data: { navigation: true, format: true },
			},
		];
		return {
			id: 'root',
			languageId: 'page',
			snapshot: snapshotOf(text + templateText),
			mappings: createMappings(0, text.length),
			associatedScriptMappings: new Map([[template.fileName, createMappings(text.length, templateText.length)]]),
		};
	},
};

function setup(servicePlugin: LanguageServicePlugin) {
	const files = createUriMap<IScriptSnapshot>();
	files.set(page, snapshotOf('page'));
	files.set(template, snapshotOf('tpl'));
	const scripts = createUriMap<SourceScript<URI>>();
	const getScript = createScriptReader<URI>(
		[languagePlugin],
		id => files.has(id) ? { id, fileName: id.path, snapshot: files.get(id)! } : undefined,
		// as a drive letter, of which `URI.fsPath` gives the small one
		fileName => page.with({ path: fileName.toLowerCase() }),
		scripts,
	);
	return createLanguageService(getScript, [servicePlugin], { workspaceFolders: [] }, {});
}

describe('a script associated by file name', () => {
	it('is found by its URI for a location in the generated code', async () => {
		const service = setup({
			capabilities: { definitionProvider: true },
			create: () => ({
				// the text of the template
				provideDefinition: document => {
					const range = { start: document.positionAt(4), end: document.positionAt(7) };
					return [{ targetUri: document.uri, targetRange: range, targetSelectionRange: range }];
				},
			}),
		});

		const [definition] = (await service.getDefinition(page, { line: 0, character: 1 }))!;
		expect([definition.targetUri, definition.targetSelectionRange]).toEqual([
			template.toString(),
			{ start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
		]);
	});

	it('is there for the copies of a document that is being formatted', async () => {
		const texts: string[] = [];
		const service = setup({
			capabilities: { documentFormattingProvider: true },
			create: () => ({
				provideDocumentFormattingEdits: document => {
					texts.push(document.getText());
					return [{ range: { start: document.positionAt(0), end: document.positionAt(4) }, newText: 'PAGE' }];
				},
			}),
		});

		await service.getDocumentFormattingEdits(page, { tabSize: 4, insertSpaces: true }, undefined, undefined);
		expect(texts).toEqual(['pagetpl']);
	});
});
