import type * as ts from 'typescript';
import { createProxyLanguageService } from '../node/proxyLanguageService';
import {
	createForwardingLanguageService,
	createProjectHost,
	createProjectLanguage,
	isHasAlreadyDecoratedLanguageService,
	logFailedCreate,
	makeGetExternalFiles,
	projectExternalFileExtensions,
} from './languageServicePluginCommon';
import type { createPluginCallbackSync } from './languageServicePluginCommon';

/**
 * Creates and returns a TS Service Plugin using Volar primitives.
 *
 * TypeScript creates the plugin again each time it reloads a project (for example when its
 * tsconfig changes): the callback and `setup` then run again, and the language service they
 * build replaces the one of the previous create. Once the project has a program built with the
 * new language, the code the previous language generated is disposed, as is the code of its
 * languages when TypeScript closes the project. A create that fails after an earlier one
 * succeeded is logged, and the project keeps the earlier one.
 *
 * See https://github.com/microsoft/TypeScript/wiki/Writing-a-Language-Service-Plugin for
 * more information.
 */
export function createLanguageServicePlugin(
	createPluginCallback: createPluginCallbackSync,
): ts.server.PluginModuleFactory {
	const projects = new WeakMap<ts.server.Project, {
		host: ReturnType<typeof createProjectHost>;
		// Set by the first create that succeeds. TypeScript keeps what it returned; each later
		// create builds the plugin again on the language service that create was given.
		returned?: {
			base: ts.LanguageService;
			latest: ts.LanguageService;
		};
	}>();

	return modules => {
		const { typescript: ts } = modules;

		const pluginModule: ts.server.PluginModule = {
			create(info) {
				let project = projects.get(info.project);
				if (!project) {
					if (isHasAlreadyDecoratedLanguageService(info)) {
						return info.languageService;
					}
					projects.set(info.project, project = { host: createProjectHost(ts, info) });
				}
				const { host, returned } = project;

				let created: ReturnType<typeof createPlugin>;
				try {
					created = createPlugin(returned?.base ?? info.languageService);
				}
				catch (error) {
					if (!returned) {
						// TypeScript logs it, and the plugin is not active in the project.
						throw error;
					}
					logFailedCreate(info, error, 'language');
					return info.languageService;
				}

				// All of the create is built: from now on, it serves the project.
				host.setLanguage(created.language);
				// TODO: this logic does not seem to appear in the async variant
				// (createAsyncLanguageServicePlugin)... bug?
				projectExternalFileExtensions.set(info.project, created.extensions);

				if (returned) {
					returned.latest = created.languageService;
					// It holds the language service the first create returned.
					return info.languageService;
				}
				const handed = { base: info.languageService, latest: created.languageService };
				project.returned = handed;
				return createForwardingLanguageService(
					info.languageService,
					() => handed.latest,
					host.disposeReplacedLanguages,
					host.disposeLanguages,
				);

				function createPlugin(languageService: ts.LanguageService) {
					const pluginInfo = { ...info, languageService };
					const createPluginResult = createPluginCallback(ts, pluginInfo);
					const extensions = createPluginResult.languagePlugins
						.map(plugin => plugin.typescript?.extraFileExtensions.map(ext => '.' + ext.extension) ?? [])
						.flat();

					const { proxy, initialize } = createProxyLanguageService(pluginInfo.languageService);
					pluginInfo.languageService = proxy;

					const language = createProjectLanguage(ts, info, host, createPluginResult.languagePlugins);
					try {
						initialize(language.language);
						// So the host methods `setup` wraps are outside the decoration, as on the first create.
						host.decorate();
						createPluginResult.setup?.(language.language);
					}
					catch (error) {
						// No program used the language.
						language.dispose();
						throw error;
					}

					return { extensions, language, languageService: pluginInfo.languageService };
				}
			},
			getExternalFiles: makeGetExternalFiles(ts),
		};
		return pluginModule;
	};
}
