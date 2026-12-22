import type * as ts from 'typescript';
import { getPluginDiagnostics } from '../node/pluginDiagnostics';
import { createProxyLanguageService } from '../node/proxyLanguageService';
import {
	createForwardingLanguageService,
	createProjectHost,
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
 * build replaces the one of the previous create. A create that fails after an earlier one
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
					logFailedCreate(info, error, 'scripts');
					return info.languageService;
				}

				// All of the create is built: from now on, it serves the project.
				host.setScripts(created.languagePlugins, created.serviceScripts);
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
				);

				function createPlugin(languageService: ts.LanguageService) {
					const pluginInfo = { ...info, languageService };
					const { languagePlugins, setup } = createPluginCallback(ts, pluginInfo);
					const extensions = languagePlugins
						.flatMap(plugin => plugin.typescript?.extraFileExtensions ?? []);

					const { proxy, initialize } = createProxyLanguageService(pluginInfo.languageService);
					pluginInfo.languageService = proxy;

					const serviceScripts = host.createScripts(languagePlugins);
					const { getScript, getServiceScript } = serviceScripts;
					initialize(getServiceScript, fileName => getPluginDiagnostics(ts, serviceScripts.getTargetScript(fileName)));
					// So the host methods `setup` wraps are outside the decoration, as on the first create.
					host.decorate();
					setup?.({ getScript, getServiceScript });

					return { extensions, languagePlugins, serviceScripts, languageService: pluginInfo.languageService };
				}
			},
			getExternalFiles: makeGetExternalFiles(ts),
		};
		return pluginModule;
	};
}
