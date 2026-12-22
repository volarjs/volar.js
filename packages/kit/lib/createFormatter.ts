import {
	assertLanguagePlugins,
	createLanguageService,
	createSourceScript,
	type FormattingOptions,
	type LanguagePlugin,
	type LanguageServicePlugin,
	type SourceScript,
} from '@volar/language-service';
import * as ts from 'typescript';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { createServiceEnvironment } from './createServiceEnvironment';
import { asFileName } from './utils';

export function createFormatter(
	languages: LanguagePlugin[],
	services: LanguageServicePlugin[],
) {
	let settings = {};

	assertLanguagePlugins(languages);
	const fakeUri = URI.parse('file:///dummy.txt');
	const env = createServiceEnvironment(() => settings);
	let script: SourceScript<URI> | undefined;
	const languageService = createLanguageService(() => script, services, env, {});

	return {
		env,
		format,
		get settings() {
			return settings;
		},
		set settings(v) {
			settings = v;
		},
	};

	async function format(content: string, languageId: string, options: FormattingOptions): Promise<string> {
		const snapshot = ts.ScriptSnapshot.fromString(content);
		script = createSourceScript(languages, { id: fakeUri, fileName: asFileName(fakeUri), snapshot, languageId });

		const document = languageService.context.documents.get(fakeUri, languageId, snapshot);
		const edits = await languageService.getDocumentFormattingEdits(fakeUri, options, undefined, undefined);
		if (edits?.length) {
			const newString = TextDocument.applyEdits(document, edits);
			return newString;
		}

		return content;
	}
}
