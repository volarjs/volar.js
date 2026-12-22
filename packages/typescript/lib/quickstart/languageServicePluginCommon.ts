import type { LanguagePlugin } from '@volar/language-core';
import type * as ts from 'typescript';
import { createDecoratedHost, searchExternalFiles } from '../node/decorateLanguageServiceHost';
import { createServiceScripts, type ServiceScripts, type SetupContext } from '../node/serviceScripts';

interface ProjectPlugin {
	isInitializing: () => boolean;
	/** Those of its last create that succeeded. */
	scripts?: ServiceScripts;
}

/** The plugins of a project that load this copy of the package, in the order in which TypeScript created them. */
const projectPlugins = new WeakMap<ts.server.Project, ProjectPlugin[]>();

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
 * creates a plugin again each time it reloads the project. The host is decorated once for each
 * plugin, and serves the scripts given to `setScripts` last.
 *
 * Several plugins of a project decorate its host and wrap its language service one on top of the
 * other. A file has the code of the first plugin that generates any, which maps the positions in
 * it: for the others it is a file without generated code.
 */
export function createProjectHost(
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
	isInitializing = () => false,
) {
	const getScriptVersion = info.languageServiceHost.getScriptVersion.bind(info.languageServiceHost);
	const getScriptInfo = makeGetScriptInfoWithLargeFileFailsafe(info);
	const getProjectVersion = info.languageServiceHost.getProjectVersion?.bind(info.languageServiceHost);
	let decoratedHost: ReturnType<typeof createDecoratedHost> | undefined;
	let releaseClosedFiles: (() => void) | undefined;

	const plugin: ProjectPlugin = { isInitializing };
	const earlierPlugins = projectPlugins.get(info.project) ?? [];
	projectPlugins.set(info.project, [...earlierPlugins, plugin]);
	const getOwner = (fileName: string) =>
		earlierPlugins.find(({ scripts }) => scripts?.getServiceScript(fileName)[0])?.scripts;
	// The plugins whose host this plugin decorated.
	let decoratedPlugins: ProjectPlugin[] = [];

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
			if (!decoratedHost) {
				decoratedPlugins = projectPlugins.get(info.project)!;
				decoratedHost = createDecoratedHost(ts, info.languageServiceHost);
			}
			return decoratedHost;
		},
		/**
		 * Makes the project serve these scripts from now on.
		 */
		setScripts(languagePlugins: LanguagePlugin[], serviceScripts: ServiceScripts) {
			this.decorate().setScripts(languagePlugins, fileName => {
				// The host that is decorated has the open files empty and in another version as long as a plugin is
				// initializing: TypeScript would keep what they import from its files as not found.
				if (decoratedPlugins.some(plugin => plugin.isInitializing()) && getScriptInfo(fileName)?.isScriptOpen()) {
					return;
				}
				return (getOwner(fileName) ?? serviceScripts).getTargetScript(fileName);
			});
			releaseClosedFiles = serviceScripts.releaseClosedFiles;
			plugin.scripts = serviceScripts;
		},
		createScripts(languagePlugins: LanguagePlugin[]): ServiceScripts {
			const scripts = createServiceScripts(
				languagePlugins,
				fileName => {
					let snapshot = getScriptInfo(fileName)?.getSnapshot();
					if (!snapshot) {
						// trigger projectService.getOrCreateScriptInfoNotOpenedByClient
						getScriptVersion(fileName);
						snapshot = getScriptInfo(fileName)?.getSnapshot();
					}
					return snapshot;
				},
				ts.sys.useCaseSensitiveFileNames,
				fileName => !!getScriptInfo(fileName)?.isScriptOpen(),
			);
			return {
				...scripts,
				getTargetScript: fileName => getOwner(fileName) ? undefined : scripts.getTargetScript(fileName),
				getServiceScript: fileName =>
					getOwner(fileName) ? [undefined, undefined, undefined] : scripts.getServiceScript(fileName),
			};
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

/** The files of a plugin that TypeScript takes into a project because its tsconfig includes them. */
export function createExternalFiles() {
	const extensions = new WeakMap<ts.server.Project, string[]>();
	const files = new WeakMap<ts.server.Project, string[]>();
	return {
		setExtensions(project: ts.server.Project, newExtensions: string[]) {
			extensions.set(project, newExtensions);
		},
		get(ts: typeof import('typescript'), project: ts.server.Project, updateLevel = 0) {
			if (
				updateLevel >= (1 satisfies ts.ProgramUpdateLevel.RootNamesAndUpdate)
				|| !files.has(project)
			) {
				const oldFiles = files.get(project);
				const projectExtensions = extensions.get(project);
				const newFiles = projectExtensions?.length ? searchExternalFiles(ts, project, projectExtensions) : [];
				files.set(project, newFiles);
				if (oldFiles && !arrayItemsEqual(oldFiles, newFiles)) {
					project.refreshDiagnostics();
				}
			}
			return files.get(project)!;
		},
	};
}

export type createPluginCallbackReturnValue = {
	languagePlugins: LanguagePlugin[];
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
