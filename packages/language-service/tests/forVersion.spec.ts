import { type LanguagePlugin, SpanMapFeature, SpanMapKind } from '@volar/language-core';
import { setFlagsFromString } from 'v8';
import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'vm';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguageService, type HostDocument, type LanguageServicePlugin } from '../index';
import { createHost } from './host';

// `forVersion` itself is tested with each request in `editBehindRequest.spec.ts` of the language server. This is about what is
// left of the earlier version after it.

/** Generates a code of each line, which starts with the language of it. */
const languagePlugin: LanguagePlugin = {
	createVirtualCode: (_fileName, source) => ({
		embeddedCodes: source.split('\n').map((text, line, lines) => {
			const start = lines.slice(0, line).join('\n').length + Math.min(line, 1);
			return {
				id: `line-${line}`,
				languageId: text.split(' ')[0],
				text,
				mappings: [{
					originalStart: start,
					originalEnd: start + text.length,
					virtualStart: 0,
					virtualEnd: text.length,
					kind: SpanMapKind.Verbatim,
					features: SpanMapFeature.All,
				}],
			};
		}),
	}),
};

function setup(...plugins: LanguageServicePlugin['create'][]) {
	const uri = URI.parse('file:///a.lines');
	const generated: (string | undefined)[][] = [];
	const host = createHost({
		createVirtualCode(fileName, source, old) {
			generated.push([source, old?.embeddedCodes?.map(({ text }) => text).join('\n')]);
			return languagePlugin.createVirtualCode(fileName, source);
		},
	}, 'lines');
	host.set(uri, '');
	const service = createLanguageService(
		host,
		plugins.map(create => ({
			capabilities: {
				completionProvider: {},
				diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
				hoverProvider: true,
			},
			create,
		})),
		{ workspaceFolders: [] },
	);
	return {
		uri,
		service,
		/** The versions that were generated, each with the one that was given for it. */
		generated,
		/** The document after the edit, for a request about it. */
		edit(text: string): HostDocument {
			host.set(uri, text);
			return { uri: uri.toString(), languageId: 'lines', getText: () => text };
		},
	};
}

/** The file itself is asked about too, after its codes. */
const isCode = (document: TextDocument) => document.languageId !== 'lines';

const start = { line: 0, character: 0 };

it('each version is generated once, with the one before it', async () => {
	const { uri, service, edit, generated } = setup(() => ({}));
	const versions = [edit('css 1'), edit('css 2')];
	edit('css 3');
	for (const requests of [...versions, ...versions].map(version => service.forVersion(uri, version))) {
		await requests.getHover(uri, start);
	}
	await service.getHover(uri, start);
	await service.forVersion(uri, versions[0]).getHover(uri, start);
	expect(generated).toEqual([['css 1', undefined], ['css 2', 'css 1'], ['css 3', 'css 2']]);
});

it('a version with the text of the current one is not generated again', async () => {
	const { uri, service, edit, generated } = setup(() => ({}));
	const version = edit('css 1');
	await service.getHover(uri, start);
	await service.forVersion(uri, version).getHover(uri, start);
	await service.forVersion(uri, { ...version }).getHover(uri, start);
	expect(generated).toEqual([['css 1', undefined]]);
});

describe('after a request about an earlier version', () => {
	it.each(['before', 'after'])('nothing holds that version, if the current one is read %s it', async order => {
		setFlagsFromString('--expose-gc');
		const held: WeakRef<object>[] = [];
		const { uri, service, edit } = setup(context => ({
			provideHover(document) {
				const { source, script, code } = context.getEmbeddedDocument(document)!;
				if (code && source.getText() === 'css a\nhtml 1') {
					held.push(...[source, script, code].map(object => new WeakRef(object)));
				}
				return code && { contents: source.getText() };
			},
			provideDiagnostics: document =>
				isCode(document) ? [{ message: document.getText(), range: { start, end: start } }] : [],
			provideCompletionItems: document =>
				isCode(document) ? { isIncomplete: true, items: [{ label: document.getText() }] } : undefined,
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
		expect(held.map(object => object.deref())).toEqual(Array(3).fill(undefined));
	});

	it('the document of a code that did not change leads to the version that a plugin was asked about', async () => {
		const asked: [TextDocument, source: string][] = [];
		const { uri, service, edit, generated } = setup(context => ({
			provideHover(document) {
				if (!isCode(document)) {
					return;
				}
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
		expect(generated.map(([source]) => source)).toEqual(['css a\nhtml 1', 'css a\nhtml 2']);
	});

	it('the diagnostics of the current version are those that were found in it', async () => {
		const asked: string[] = [];
		const { uri, service, edit } = setup(() => ({
			provideDiagnostics(document) {
				if (!isCode(document)) {
					return;
				}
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
				if (!isCode(document)) {
					return;
				}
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
