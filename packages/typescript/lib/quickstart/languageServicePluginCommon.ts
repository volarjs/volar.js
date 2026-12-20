import { createLanguage, FileMap } from '@volar/language-core';
import { type Language, type LanguagePlugin, type SourceScript } from '@volar/language-core/lib/types';
import type * as ts from 'typescript';
import { disposeGeneratedCode, resolveFileLanguageId } from '../common';
import { decorateLanguageServiceHost, searchExternalFiles } from '../node/decorateLanguageServiceHost';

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
 * serves the code of the language given to `setLanguage` last.
 */
export function createProjectHost(
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
) {
	let decoratedHost: ReturnType<typeof decorateLanguageServiceHost> | undefined;
	let current: ProjectLanguage | undefined;
	// The languages `setLanguage` replaced since the project last got a program.
	const replaced: ProjectLanguage[] = [];
	return {
		// The host's own methods, from before the decoration.
		getScriptSnapshot: info.languageServiceHost.getScriptSnapshot.bind(info.languageServiceHost),
		getScriptVersion: info.languageServiceHost.getScriptVersion.bind(info.languageServiceHost),
		decorate,
		setLanguage(language: ProjectLanguage) {
			decorate().setLanguage(language.language);
			if (current) {
				replaced.push(current);
			}
			current = language;
		},
		/**
		 * For when the project got a program: it was built with the language given to
		 * `setLanguage` last, so no program uses the languages that one replaced. Their generated
		 * code is disposed only now, after the new language could take over the code a plugin
		 * shares between languages.
		 */
		disposeReplacedLanguages() {
			for (const language of replaced.splice(0)) {
				language.dispose();
			}
		},
		/**
		 * For when TypeScript closes the project: no program uses any of its languages anymore.
		 */
		disposeLanguages() {
			for (const language of replaced.splice(0)) {
				language.dispose();
			}
			current?.dispose();
			current = undefined;
		},
	};

	/**
	 * Decorates the host if no create did yet. Until `setLanguage`, it serves its own scripts.
	 */
	function decorate() {
		return decoratedHost ??= decorateLanguageServiceHost(ts, undefined, info.languageServiceHost);
	}
}

/**
 * The language of a plugin in a project, built from the language plugins of one create.
 */
export interface ProjectLanguage {
	language: Language<string>;
	// For when no program uses the language.
	dispose(): void;
}

export function createProjectLanguage(
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
	projectHost: ReturnType<typeof createProjectHost>,
	languagePlugins: LanguagePlugin<string>[],
): ProjectLanguage {
	const { getScriptSnapshot, getScriptVersion } = projectHost;
	const getScriptInfo = makeGetScriptInfoWithLargeFileFailsafe(info);
	const scripts = new FileMap<SourceScript<string>>(ts.sys.useCaseSensitiveFileNames);

	const language = createLanguage<string>(
		[
			...languagePlugins,
			{ getLanguageId: resolveFileLanguageId },
		],
		scripts,
		(fileName, _, shouldRegister) => {
			let snapshot: ts.IScriptSnapshot | undefined;
			if (shouldRegister) {
				// We need to trigger registration of the script file with the project, see #250
				snapshot = getScriptSnapshot(fileName);
			}
			else {
				snapshot = getScriptInfo(fileName)?.getSnapshot();
				if (!snapshot) {
					// trigger projectService.getOrCreateScriptInfoNotOpenedByClient
					getScriptVersion(fileName);
					snapshot = getScriptInfo(fileName)?.getSnapshot();
				}
			}
			if (snapshot) {
				language.scripts.set(fileName, snapshot);
			}
			else {
				language.scripts.delete(fileName);
			}
		},
		targetFileName => {
			// https://github.com/JetBrains/intellij-plugins/blob/6435723ad88fa296b41144162ebe3b8513f4949b/Angular/src-js/angular-service/src/ngCommands.ts#L88
			(info.session as any).change({
				file: targetFileName,
				line: 1,
				offset: 1,
				endLine: 1,
				endOffset: 1,
				insertString: '',
			});
		},
	);
	return {
		language,
		dispose: () => disposeGeneratedCode(scripts),
	};
}

export function createLanguageCommon(
	createPluginResult: createPluginCallbackReturnValue,
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
	initializeProxiedLanguageService: (language: Language<string>) => void,
) {
	const projectHost = createProjectHost(ts, info);
	const projectLanguage = createProjectLanguage(ts, info, projectHost, createPluginResult.languagePlugins);
	initializeProxiedLanguageService(projectLanguage.language);
	projectHost.setLanguage(projectLanguage);
	createPluginResult.setup?.(projectLanguage.language);
}

/**
 * The language service a plugin returns to TypeScript for a project. TypeScript keeps it, and
 * so may the plugins created after this one, also as single methods taken from it once: each of
 * its methods calls the method of `getLanguageService()` at the time of the call, so they follow
 * the language service of the latest create. A method another plugin assigns to it stays on it.
 * TypeScript gets each program of the project from its `getProgram`, which then calls `onProgram`,
 * and calls its `dispose` only when it closes the project, which then calls `onDispose`.
 */
export function createForwardingLanguageService(
	languageService: ts.LanguageService,
	getLanguageService: () => ts.LanguageService,
	onProgram: () => void,
	onDispose: () => void,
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
					const result = Reflect.get(target, p).apply(target, args);
					if (p === 'getProgram') {
						onProgram();
					}
					else if (p === 'dispose') {
						onDispose();
					}
					return result;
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
 * `then`: what the project has from then on: the language of the last create that succeeded,
 * the initialization of the plugin while another create is pending, or no plugin.
 */
export function logFailedCreate(
	info: ts.server.PluginCreateInfo,
	error: unknown,
	then: 'language' | 'pending' | 'inactive',
) {
	const consequence = then === 'language'
		? 'the language of its last create that succeeded stays'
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
	setup?: (language: Language<string>) => void;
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
