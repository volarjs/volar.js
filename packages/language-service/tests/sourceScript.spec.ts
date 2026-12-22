import type { LanguagePlugin, VirtualCode } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createLanguageService, getFileName, transformMarkdown } from '../index';
import { createHost } from './host';

const uri = URI.parse('file:///a.test');

/** A code for each line, and what it was asked. */
function createLinesPlugin() {
	const calls: { fileName: string; text: string; old: VirtualCode | undefined }[] = [];
	const plugin: LanguagePlugin = {
		createVirtualCode(fileName, text, old) {
			calls.push({ fileName, text, old });
			return {
				id: 'root',
				languageId: 'lines',
				text,
				mappings: [],
				embeddedCodes: text.split('\n').map((line, i) => ({
					id: `line_${i}`,
					languageId: 'line',
					text: line,
					mappings: [],
				})),
			};
		},
	};
	return { plugin, calls };
}

describe('a version of a document', () => {
	it('is the same object until the document changes, and is left as it was by a change', () => {
		const { plugin, calls } = createLinesPlugin();
		const host = createHost(plugin);
		const { context } = createLanguageService(host, [], { workspaceFolders: [] });
		expect(context.getScript(uri)).toBeUndefined();

		host.set(uri, 'a\nb');
		const first = context.getScript(uri)!;
		expect(context.getScript(uri)).toBe(first);
		host.set(uri, 'a\nb');
		expect(context.getScript(uri)).toBe(first);

		host.set(uri, 'a\nc');
		const second = context.getScript(uri)!;
		expect(second).not.toBe(first);
		expect(calls).toEqual([
			{ fileName: getFileName(uri), text: 'a\nb', old: undefined },
			{ fileName: getFileName(uri), text: 'a\nc', old: first.generated!.root },
		]);
		const textsOf = ({ document, generated }: typeof first) => [
			document.getText(),
			...[...generated!.embeddedDocuments.values()].map(({ document }) => document.getText()),
		];
		expect(textsOf(first)).toEqual(['a\nb', 'a', 'b', 'a\nb']);
		expect(textsOf(second)).toEqual(['a\nc', 'a', 'c', 'a\nc']);
	});

	it('shares the documents whose text did not change with the version before, and has a new number for the others', () => {
		const host = createHost(createLinesPlugin().plugin);
		const { context } = createLanguageService(host, [], { workspaceFolders: [] });
		const documentsOf = (text: string) => {
			host.set(uri, text);
			const { generated } = context.getScript(uri)!;
			return ['line_0', 'line_1'].map(id => generated!.embeddedDocuments.get(id)!.document);
		};
		const [a, b] = documentsOf('a\nb');
		const [sameA, c] = documentsOf('a\nc');
		expect(sameA).toBe(a);
		expect(c.uri).toBe(b.uri);
		expect(c.version).toBeGreaterThan(b.version);
		// the plugin that keeps something by the document asks for the code of the version that it is in now
		expect(context.getEmbeddedDocument(a)!.source.getText()).toBe('a\nc');
	});

	it('is not taken for the one of a document that was closed', () => {
		const { plugin, calls } = createLinesPlugin();
		let document = TextDocument.create(uri.toString(), 'test', 0, 'a');
		const { context } = createLanguageService(
			{ getDocument: () => document, getLanguagePlugin: () => plugin },
			[],
			{ workspaceFolders: [] },
		);
		const closed = context.getScript(uri)!;
		document = TextDocument.create(uri.toString(), 'test', 0, 'b');
		expect(context.getScript(uri)!.document.version).toBeGreaterThan(closed.document.version);
		expect(calls.map(({ old }) => old)).toEqual([undefined, undefined]);
	});

	it('has the code of the plugin that the host gives the document to', () => {
		const plugins: Record<string, LanguagePlugin> = { a: createLinesPlugin().plugin, b: createLinesPlugin().plugin };
		const document = { uri: uri.toString(), languageId: 'a', getText: () => 'text' };
		const { context } = createLanguageService(
			{ getDocument: () => document, getLanguagePlugin: ({ languageId }) => plugins[languageId] },
			[],
			{ workspaceFolders: [] },
		);
		expect(context.getScript(uri)!.generated!.languagePlugin).toBe(plugins.a);
		document.languageId = 'b';
		expect(context.getScript(uri)!.generated!.languagePlugin).toBe(plugins.b);
		document.languageId = 'c';
		expect(context.getScript(uri)).toEqual({ uri, document: expect.objectContaining({ languageId: 'c' }) });
	});

	it('is made again after its plugin threw', () => {
		const host = createHost({
			createVirtualCode(_fileName, text) {
				if (text === '!') {
					throw new Error('no virtual code');
				}
				return { id: 'root', languageId: 'x', text, mappings: [] };
			},
		});
		const { context } = createLanguageService(host, [], { workspaceFolders: [] });
		host.set(uri, '!');
		expect(() => context.getScript(uri)).toThrow('no virtual code');
		expect(() => context.getScript(uri)).toThrow('no virtual code');
		host.set(uri, 'a');
		expect(context.getScript(uri)!.generated!.root.text).toBe('a');
	});
});

describe('the ID of a virtual code', () => {
	const serviceFor = (...ids: string[]) => {
		const host = createHost({
			createVirtualCode: (_fileName, text) => ({
				id: 'root',
				languageId: 'root',
				text,
				mappings: [],
				embeddedCodes: ids.map(id => ({ id, languageId: 'x', text: id, mappings: [] })),
			}),
		});
		host.set(uri, '');
		return createLanguageService(host, [], { workspaceFolders: [] });
	};

	it('may be any text, which the URI of its document keeps', () => {
		const ids = ['Style', 'style', 'a b/c?d#e%2F', 'ä'];
		const { context } = serviceFor(...ids);
		for (const id of ids) {
			const { document } = context.getScript(uri)!.generated!.embeddedDocuments.get(id)!;
			expect(document.getText()).toBe(id);
			// as a client sends it back
			const sent = URI.parse(document.uri);
			expect(context.decodeEmbeddedDocumentUri(sent)?.map(String)).toEqual([uri.toString(), id]);
			expect(context.getEmbeddedDocument(sent)!.document).toBe(document);
			// and in a hover
			expect(transformMarkdown(`[link](${document.uri}) (x)`, context)).toBe(`[link](${uri}) (x)`);
		}
	});

	it('is an error if another code of the file has it', () => {
		expect(() => serviceFor('a', 'b', 'a').context.getScript(uri)).toThrow(
			'Two virtual codes of file:///a.test have the ID "a".',
		);
	});
});

it.each([
	['file:///a/B.vue', '/a/B.vue'],
	['untitled:Untitled-1', '^/untitled/ts-nul-authority/Untitled-1'],
	['vscode-vfs://github/o/r/a.vue', '^/vscode-vfs/github/o/r/a.vue'],
	['vscode-notebook-cell:/a/b.ipynb#C1', '^/vscode-notebook-cell/ts-nul-authority/a/b.ipynb#C1'],
])('the file name of %s is %s', (uri, fileName) => {
	expect(getFileName(URI.parse(uri))).toBe(fileName);
});
