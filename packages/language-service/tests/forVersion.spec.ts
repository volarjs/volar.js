import { createScriptReader, type IScriptSnapshot, type LanguagePlugin } from '@volar/language-core';
import { setFlagsFromString } from 'v8';
import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'vm';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguageService, createUriMap, type LanguageServicePlugin } from '../index';

// `forVersion` itself is tested with each request in `editBehindRequest.spec.ts` of the language server. This is about what is
// left of the earlier version after it.

function snapshotOf(text: string): IScriptSnapshot {
	return {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	};
}

/** Generates a code of each line, which starts with the language of it. */
const languagePlugin: LanguagePlugin = {
	languages: { lines: ['.lines'] },
	createVirtualCode: (_fileName, _languageId, snapshot) => ({
		id: 'root',
		languageId: 'lines',
		text: snapshot.getText(0, snapshot.getLength()),
		mappings: [],
		embeddedCodes: snapshot.getText(0, snapshot.getLength()).split('\n').map((text, line, lines) => ({
			id: `line-${line}`,
			languageId: text.split(' ')[0],
			text,
			mappings: [{
				sourceOffsets: [lines.slice(0, line).join('\n').length + Math.min(line, 1)],
				generatedOffsets: [0],
				lengths: [text.length],
				data: { completion: true, semantic: true, verification: true },
			}],
		})),
	}),
};

function setup(...plugins: LanguageServicePlugin['create'][]) {
	const uri = URI.parse('file:///a.lines');
	let snapshot = snapshotOf('');
	const service = createLanguageService(
		createScriptReader([languagePlugin], () => ({ id: uri, fileName: uri.path, snapshot }), URI.file, createUriMap()),
		plugins.map(create => ({
			capabilities: { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } },
			create,
		})),
		{ workspaceFolders: [] },
		{},
	);
	return {
		uri,
		service,
		edit: (text: string) => ({ snapshot: snapshot = snapshotOf(text) }),
	};
}

const start = { line: 0, character: 0 };

describe('after a request about an earlier version', () => {
	it.each(['before', 'after'])('nothing holds that version, if the current one is read %s it', async order => {
		setFlagsFromString('--expose-gc');
		const held: WeakRef<object>[] = [];
		const { uri, service, edit } = setup(context => ({
			provideHover(document) {
				const { source, script, ...embedded } = context.getEmbeddedDocument(document)!;
				if (source.getText() === 'css a\nhtml 1') {
					held.push(...[source, script, script.snapshot, embedded.code].map(object => new WeakRef(object)));
				}
				return { contents: source.getText() };
			},
			provideDiagnostics: document => [{ message: document.getText(), range: { start, end: start } }],
			provideCompletionItems: document => ({ isIncomplete: true, items: [{ label: document.getText() }] }),
		}));
		await service.getHover(uri, start);
		await (async () => {
			const version = edit('css a\nhtml 1');
			edit('css a\nhtml 2');
			if (order === 'before') {
				await service.getHover(uri, start);
			}
			const earlier = service.forVersion(uri, version);
			await earlier.getHover(uri, start);
			expect((await earlier.getDiagnostics(uri)).map(({ message }) => message)).toEqual(['css a', 'html 1']);
			expect((await earlier.getCompletionItems(uri, start)).items.map(({ label }) => label)).toEqual(['css a']);
			if (order === 'after') {
				await service.getHover(uri, start);
			}
		})();
		// A `WeakRef` keeps its target until the job that made or read it is over.
		await new Promise(resolve => setTimeout(resolve));
		runInNewContext('gc')();
		expect(held.map(object => object.deref())).toEqual(Array(4).fill(undefined));
	});

	it('the document of a code that did not change leads to the version that a plugin was asked about', async () => {
		const asked: [TextDocument, source: string][] = [];
		const { uri, service, edit } = setup(context => ({
			provideHover(document) {
				asked.push([document, context.getEmbeddedDocument(document)!.source.getText()]);
				return { contents: '' };
			},
		}));
		const version = edit('css a\nhtml 1');
		await service.getHover(uri, start);
		edit('css a\nhtml 2');
		await service.forVersion(uri, version).getHover(uri, start);
		await service.getHover(uri, start);
		await service.forVersion(uri, version).getHover(uri, start);
		await service.getHover(uri, start);
		const [[document], , , [another]] = asked;
		expect(another).not.toBe(document);
		expect(asked).toEqual([
			[document, 'css a\nhtml 1'],
			[document, 'css a\nhtml 1'],
			[document, 'css a\nhtml 2'],
			[another, 'css a\nhtml 1'],
			[document, 'css a\nhtml 2'],
		]);
		expect(asked[4][0]).toBe(document);
	});

	it('the diagnostics of the current version are those that were found in it', async () => {
		const asked: string[] = [];
		const { uri, service, edit } = setup(() => ({
			provideDiagnostics(document) {
				asked.push(document.getText());
				return [{ message: document.getText(), range: { start, end: start } }];
			},
		}));
		const version = edit('css 1');
		edit('css 2');
		const getMessages = async (requests: Pick<typeof service, 'getDiagnostics'>) =>
			(await requests.getDiagnostics(uri)).map(({ message }) => message);
		expect(await getMessages(service)).toEqual(['css 2']);
		expect(await getMessages(service.forVersion(uri, version))).toEqual(['css 1']);
		expect(await getMessages(service)).toEqual(['css 2']);
		expect(asked).toEqual(['css 2', 'css 1']);
	});

	it('the completions that were incomplete are refreshed, and no others', async () => {
		const asked: string[] = [];
		const createPlugin = (label: string, isIncomplete: boolean): LanguageServicePlugin['create'] => () => ({
			isAdditionalCompletion: true,
			provideCompletionItems(document) {
				asked.push(label);
				return { isIncomplete, items: [{ label: `${label} for ${document.getText()}` }] };
			},
		});
		const { uri, service, edit } = setup(createPlugin('incomplete', true), createPlugin('complete', false));
		const version = edit('css 1');
		edit('css 2');
		await service.forVersion(uri, version).getCompletionItems(uri, start, { triggerKind: 1 });
		const { items } = await service.getCompletionItems(uri, start, { triggerKind: 3 });
		expect(items.map(({ label }) => label)).toEqual(['incomplete for css 2', 'complete for css 1']);
		expect(asked).toEqual(['incomplete', 'complete', 'incomplete']);
	});
});
