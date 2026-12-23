import { type LanguagePlugin, SpanMapKind } from '@volar/language-core';
import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { createLanguageService } from '../index';
import { transformWorkspaceEdit } from '../lib/utils/transform';
import { createHost } from './host';

const uri = URI.parse('file:///a.test');
const languagePlugin: LanguagePlugin = {
	// The embedded code appends a line that has no source mapping.
	createVirtualCode: (_fileName, text) => ({
		embeddedCodes: [{
			id: 'inner',
			languageId: 'inner',
			text: text + '\ngenerated',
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
const host = createHost(languagePlugin);
host.set(uri, 'source');
const { context } = createLanguageService(host, [], { workspaceFolders: [] });
const embeddedUri = context.encodeEmbeddedDocumentUri(uri, 'inner').toString();

const mappedEdit: vscode.TextEdit = {
	range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
	newText: 'mapped',
};
const unmappedEdit: vscode.TextEdit = {
	range: { start: { line: 1, character: 0 }, end: { line: 1, character: 9 } },
	newText: 'unmapped',
};

describe('transformWorkspaceEdit', () => {
	it('keeps a code action whose edits all map to the source', () => {
		const edit = transformWorkspaceEdit({ changes: { [embeddedUri]: [mappedEdit] } }, context, 'codeAction');
		expect(edit?.changes?.[uri.toString()]).toEqual([mappedEdit]);
	});

	it('drops a code action when any edit in changes does not map', () => {
		const edit = transformWorkspaceEdit(
			{ changes: { [embeddedUri]: [mappedEdit, unmappedEdit] } },
			context,
			'codeAction',
		);
		expect(edit).toBeUndefined();
	});

	it('drops a code action when any edit in documentChanges does not map', () => {
		const edit = transformWorkspaceEdit(
			{
				documentChanges: [{
					textDocument: { uri: embeddedUri, version: null },
					edits: [mappedEdit, unmappedEdit],
				}],
			},
			context,
			'codeAction',
		);
		expect(edit).toBeUndefined();
	});

	it('keeps the mapped edits of a rename', () => {
		for (const mode of ['rename', 'fileName'] as const) {
			const edit = transformWorkspaceEdit({ changes: { [embeddedUri]: [mappedEdit, unmappedEdit] } }, context, mode);
			expect(edit?.changes?.[uri.toString()]).toEqual([mappedEdit]);
		}
	});
});
