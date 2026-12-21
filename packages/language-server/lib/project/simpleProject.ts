import {
	createLanguageService,
	createScriptReader,
	createUriMap,
	type LanguagePlugin,
	type LanguageService,
	type LanguageServiceEnvironment,
	type SourceScript,
} from '@volar/language-service';
import { URI } from 'vscode-uri';
import type { LanguageServer, LanguageServerProject } from '../types';

export function createSimpleProject(languagePlugins: LanguagePlugin<URI>[]): LanguageServerProject {
	const scripts = createUriMap<SourceScript<URI>>(false);
	let server: LanguageServer;
	let languageService: LanguageService;

	return {
		setup(_server) {
			server = _server;
			languageService = create();
			server.documents.onDidClose(({ document }) => scripts.delete(URI.parse(document.uri)));
		},
		getLanguageService() {
			return languageService;
		},
		getExistingLanguageServices() {
			return [languageService];
		},
		reload() {
			languageService.dispose();
			scripts.clear();
			languageService = create();
		},
	};

	function create() {
		return createLanguageService(
			createScriptReader(
				languagePlugins,
				uri => {
					const document = server.documents.get(uri);
					return document && { id: uri, snapshot: document.getSnapshot(), languageId: document.languageId };
				},
				scripts,
			),
			server.languageServicePlugins,
			createLanguageServiceEnvironment(server, server.workspaceFolders.all),
			{},
		);
	}
}

export function createLanguageServiceEnvironment(
	server: LanguageServer,
	workspaceFolders: URI[],
): LanguageServiceEnvironment {
	return {
		workspaceFolders,
		fs: server.fileSystem,
		locale: server.initializeParams?.locale,
		clientCapabilities: server.initializeParams?.capabilities,
		getConfiguration: server.configurations.get,
		onDidChangeConfiguration: server.configurations.onDidChange,
		onDidChangeWatchedFiles: server.fileWatcher.onDidChangeWatchedFiles,
	};
}
