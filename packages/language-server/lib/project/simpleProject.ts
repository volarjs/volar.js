import {
	createLanguageService,
	type LanguageService,
	type LanguageServiceEnvironment,
	type LanguageServiceHost,
} from '@volar/language-service';
import type { URI } from 'vscode-uri';
import type { LanguageServer, LanguageServerProject } from '../types';

/** A project whose documents are those that the client has open. */
export function createSimpleProject(
	getLanguagePlugin: LanguageServiceHost['getLanguagePlugin'] = () => undefined,
): LanguageServerProject {
	let server: LanguageServer;
	let languageService: LanguageService;

	return {
		setup(_server) {
			server = _server;
			languageService = createLanguageService(
				{ getDocument: server.documents.get, getLanguagePlugin },
				server.languageServicePlugins,
				createLanguageServiceEnvironment(server, server.workspaceFolders.all),
			);
		},
		getLanguageService() {
			return languageService;
		},
		getExistingLanguageServices() {
			return [languageService];
		},
		reload() {
			languageService.dispose();
			this.setup(server);
		},
	};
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
