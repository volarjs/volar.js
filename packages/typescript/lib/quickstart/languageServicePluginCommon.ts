import type { LanguagePlugin } from '@volar/language-core';
import type * as ts from 'typescript';
import { createDecoratedHost, searchExternalFiles } from '../node/decorateLanguageServiceHost';
import { createServiceScripts, type ServiceScripts, type SetupContext } from '../node/serviceScripts';

interface ProjectPlugin {
	/** Those of its last create that succeeded. */
	scripts?: ServiceScripts;
}

/** The plugins of a project that load this copy of the package, in the order in which TypeScript created them. */
const projectPlugins = new WeakMap<ts.server.Project, ProjectPlugin[]>();

/**
 * Whether tsserver keeps the text of a file from its projects, which it does with all but those of TypeScript when they are
 * larger than 4 MB: it gives an empty one, and throws when it is asked before a project has the file.
 *
 * https://github.com/vuejs/language-tools/issues/3332
 */
function isTextWithheld({ serverHost }: ts.server.PluginCreateInfo, fileName: string) {
	if (/\.(?:[cm]?ts|tsx)$/.test(fileName) || !serverHost.fileExists(fileName)) {
		return false;
	}
	const size = serverHost.getFileSize
		? serverHost.getFileSize(fileName)
		: serverHost.readFile(fileName)?.length ?? 0;
	return size > 4 * 1024 * 1024;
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
export function createProjectHost(ts: typeof import('typescript'), info: ts.server.PluginCreateInfo) {
	const getScriptVersion = info.languageServiceHost.getScriptVersion.bind(info.languageServiceHost);
	let decoratedHost: ReturnType<typeof createDecoratedHost> | undefined;
	let releaseClosedFiles: (() => void) | undefined;

	const plugin: ProjectPlugin = {};
	const earlierPlugins = projectPlugins.get(info.project) ?? [];
	projectPlugins.set(info.project, [...earlierPlugins, plugin]);
	const getOwner = (fileName: string) =>
		earlierPlugins.find(({ scripts }) => scripts?.getServiceScript(fileName)[0])?.scripts;

	// The first of them that there is, is what the language service calls first for each request: a project that updates
	// itself is asked for its version only when something in it changed.
	const host: ts.LanguageServiceHost & { updateFromProject?(): void } = info.languageServiceHost;
	for (const name of ['updateFromProject', 'getProjectVersion'] as const) {
		const method: (() => any) | undefined = host[name]?.bind(host);
		if (method) {
			host[name] = () => {
				releaseClosedFiles?.();
				return method();
			};
		}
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
		setScripts(languagePlugins: LanguagePlugin[], serviceScripts: ServiceScripts) {
			this.decorate().setScripts(
				languagePlugins,
				fileName => (getOwner(fileName) ?? serviceScripts).getTargetScript(fileName),
			);
			releaseClosedFiles = serviceScripts.releaseClosedFiles;
			plugin.scripts = serviceScripts;
		},
		createScripts(languagePlugins: LanguagePlugin[]): ServiceScripts {
			const scripts = createServiceScripts(
				languagePlugins,
				fileName => {
					let scriptInfo = info.project.getScriptInfo(fileName);
					// Without a text, there is no file: what a plugin generates from an empty one is wrong.
					const hasText = scriptInfo?.containingProjects.length && scriptInfo.getSnapshot().getLength();
					if (!hasText && isTextWithheld(info, fileName)) {
						return;
					}
					if (!scriptInfo) {
						// trigger projectService.getOrCreateScriptInfoNotOpenedByClient
						getScriptVersion(fileName);
						scriptInfo = info.project.getScriptInfo(fileName);
					}
					return scriptInfo?.getSnapshot();
				},
				ts.sys.useCaseSensitiveFileNames,
				fileName => !!info.project.getScriptInfo(fileName)?.isScriptOpen(),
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

/** For a create of a plugin that failed after an earlier one succeeded. */
export function logFailedCreate(info: ts.server.PluginCreateInfo, error: unknown) {
	info.project.projectService.logger.info(
		`Plugin create failed, the scripts of its last create that succeeded stay: ${
			error instanceof Error ? error.stack : String(error)
		}`,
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
