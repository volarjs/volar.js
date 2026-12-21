import type { LanguagePlugin } from '@volar/language-core';
import type * as ts from 'typescript';
import { createDecoratedHost, searchExternalFiles } from '../node/decorateLanguageServiceHost';
import { createServiceScripts, type ServiceScripts, type SetupContext } from '../node/serviceScripts';

export const externalFiles = new WeakMap<ts.server.Project, string[]>();
export const projectExternalFileExtensions = new WeakMap<ts.server.Project, string[]>();
export const decoratedLanguageServices = new WeakSet<ts.LanguageService>();
export const decoratedLanguageServiceHosts = new WeakSet<ts.LanguageServiceHost>();

/**
 * Wrap `getScriptInfo` to handle large files that may crash the language service.
 *
 * Introduced to fix issues with converting `relatedInformation` (in Diagnostics)
 * when working with large files.
 *
 * https://github.com/volarjs/volar.js/commit/e242709a91e9d2919dc4fa59278dd266fd11e7a3
 */
export function makeGetScriptInfoWithLargeFileFailsafe(info: ts.server.PluginCreateInfo) {
	return (fileName: string) => {
		// getSnapshot could be crashed if the file is too large
		try {
			return info.project.getScriptInfo(fileName);
		}
		catch {}
	};
}

/**
 * The language service host of a project, for the creates of a plugin in it: TypeScript
 * creates a plugin again each time it reloads the project. The host is decorated once, and
 * serves the scripts given to `setScripts` last.
 */
export function createProjectHost(
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
) {
	const getScriptVersion = info.languageServiceHost.getScriptVersion.bind(info.languageServiceHost);
	const getScriptInfo = makeGetScriptInfoWithLargeFileFailsafe(info);
	const getProjectVersion = info.languageServiceHost.getProjectVersion?.bind(info.languageServiceHost);
	let decoratedHost: ReturnType<typeof createDecoratedHost> | undefined;
	let releaseClosedFiles: (() => void) | undefined;

	if (getProjectVersion) {
		// The first thing that the language service does for each request.
		info.languageServiceHost.getProjectVersion = () => {
			releaseClosedFiles?.();
			return getProjectVersion();
		};
	}

	return {
		/**
		 * Decorates the host if no create did yet. Until `setScripts`, it serves its own scripts.
		 */
		decorate() {
			return decoratedHost ??= createDecoratedHost(ts, info.languageServiceHost);
		},
		/**
		 * Makes the project serve these scripts from now on.
		 */
		setScripts(languagePlugins: LanguagePlugin<string>[], serviceScripts: ServiceScripts) {
			this.decorate().setScripts(languagePlugins, serviceScripts.getTargetScript);
			releaseClosedFiles = serviceScripts.releaseClosedFiles;
		},
		createScripts(languagePlugins: LanguagePlugin<string>[]) {
			return createServiceScripts(
				languagePlugins,
				id => {
					let snapshot = getScriptInfo(id)?.getSnapshot();
					if (!snapshot) {
						// trigger projectService.getOrCreateScriptInfoNotOpenedByClient
						getScriptVersion(id);
						snapshot = getScriptInfo(id)?.getSnapshot();
					}
					return snapshot && { id, snapshot };
				},
				ts.sys.useCaseSensitiveFileNames,
				fileName => !!getScriptInfo(fileName)?.isScriptOpen(),
			);
		},
	};
}

/**
 * The language service a plugin returns to TypeScript for a project. TypeScript keeps it, and
 * so may the plugins created after this one, also as single methods taken from it once: each of
 * its methods calls the method of `getLanguageService()` at the time of the call, so they follow
 * the language service of the latest create. A method another plugin assigns to it stays on it.
 */
export function createForwardingLanguageService(
	languageService: ts.LanguageService,
	getLanguageService: () => ts.LanguageService,
): ts.LanguageService {
	const methods = new Map<string | symbol, (...args: unknown[]) => unknown>();
	const assigned = new Map<string | symbol, unknown>();
	return new Proxy(languageService, {
		get(_target, p) {
			if (assigned.has(p)) {
				return assigned.get(p);
			}
			const value = Reflect.get(getLanguageService(), p);
			if (typeof value !== 'function') {
				return value;
			}
			let method = methods.get(p);
			if (!method) {
				method = (...args) => {
					const target = getLanguageService();
					return Reflect.get(target, p).apply(target, args);
				};
				methods.set(p, method);
			}
			return method;
		},
		set(_target, p, value) {
			assigned.set(p, value);
			return true;
		},
	});
}

/**
 * For a create of a plugin that failed after TypeScript got the plugin's language service.
 * `then`: what the project has from then on: the scripts of the last create that succeeded,
 * the initialization of the plugin while another create is pending, or no plugin.
 */
export function logFailedCreate(
	info: ts.server.PluginCreateInfo,
	error: unknown,
	then: 'scripts' | 'pending' | 'inactive',
) {
	const consequence = then === 'scripts'
		? 'the scripts of its last create that succeeded stay'
		: then === 'pending'
		? 'the plugin keeps initializing while another create is pending'
		: 'the plugin is inactive until a create succeeds';
	info.project.projectService.logger.info(
		`Plugin create failed, ${consequence}: ${error instanceof Error ? error.stack : String(error)}`,
	);
}

export const makeGetExternalFiles =
	(ts: typeof import('typescript')) => (project: ts.server.Project, updateLevel = 0) => {
		if (
			updateLevel >= (1 satisfies ts.ProgramUpdateLevel.RootNamesAndUpdate)
			|| !externalFiles.has(project)
		) {
			const oldFiles = externalFiles.get(project);
			const extensions = projectExternalFileExtensions.get(project);
			const newFiles = extensions?.length ? searchExternalFiles(ts, project, extensions) : [];
			externalFiles.set(project, newFiles);
			if (oldFiles && !arrayItemsEqual(oldFiles, newFiles)) {
				project.refreshDiagnostics();
			}
		}
		return externalFiles.get(project)!;
	};

export type createPluginCallbackReturnValue = {
	languagePlugins: LanguagePlugin<string>[];
	setup?: (context: SetupContext) => void;
};

export type createPluginCallbackSync = (
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
) => createPluginCallbackReturnValue;
export type createPluginCallbackAsync = (
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
) => Promise<createPluginCallbackReturnValue>;

function arrayItemsEqual(a: string[], b: string[]) {
	if (a.length !== b.length) {
		return false;
	}
	const set = new Set(a);
	for (const file of b) {
		if (!set.has(file)) {
			return false;
		}
	}
	return true;
}

export function isHasAlreadyDecoratedLanguageService(info: ts.server.PluginCreateInfo) {
	if (
		decoratedLanguageServices.has(info.languageService)
		|| decoratedLanguageServiceHosts.has(info.languageServiceHost)
	) {
		return true;
	}
	else {
		decoratedLanguageServices.add(info.languageService);
		decoratedLanguageServiceHosts.add(info.languageServiceHost);
		return false;
	}
}
