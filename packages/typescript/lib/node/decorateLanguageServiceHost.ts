import type { LanguagePlugin } from '@volar/language-core';
import type * as ts from 'typescript';
import { createResolveModuleName } from '../resolveModuleName';
import type { TargetScript } from './serviceScripts';
import { fixupImpliedNodeFormatForFile } from './utils';

/**
 * Makes the language service host serve the code that `languagePlugins` generated, as `getTargetScript`
 * gives it, for their files. `getTargetScript` reads the scripts from the host as it was before.
 */
export function decorateLanguageServiceHost(
	ts: typeof import('typescript'),
	languagePlugins: LanguagePlugin<string>[],
	getTargetScript: (fileName: string) => TargetScript | undefined,
	languageServiceHost: ts.LanguageServiceHost,
) {
	createDecoratedHost(ts, languageServiceHost).setScripts(languagePlugins, getTargetScript);
}

/**
 * Decorates the host once: `setScripts` makes it serve other scripts from then on, as a TS plugin
 * does when TypeScript reloads its project. Until then, the host serves its own scripts.
 */
export function createDecoratedHost(
	ts: typeof import('typescript'),
	languageServiceHost: ts.LanguageServiceHost,
) {
	const crashFileNames = new Set<string>();
	const readDirectory = languageServiceHost.readDirectory?.bind(languageServiceHost);
	const resolveModuleNameLiterals = languageServiceHost.resolveModuleNameLiterals?.bind(languageServiceHost);
	const resolveModuleNames = languageServiceHost.resolveModuleNames?.bind(languageServiceHost);
	const getScriptSnapshot = languageServiceHost.getScriptSnapshot.bind(languageServiceHost);
	const getScriptVersion = languageServiceHost.getScriptVersion.bind(languageServiceHost);
	const getScriptKind = languageServiceHost.getScriptKind?.bind(languageServiceHost);
	const moduleResolutionCache = languageServiceHost.getModuleResolutionCache?.();

	let current: ReturnType<typeof createState> | undefined;

	// path completion
	if (readDirectory) {
		languageServiceHost.readDirectory = (path, extensions, exclude, include, depth) => {
			if (extensions) {
				for (const ext of current?.pluginExtensions ?? []) {
					if (!extensions.includes(ext)) {
						extensions = [...extensions, ext];
					}
				}
			}
			return readDirectory(path, extensions, exclude, include, depth);
		};
	}

	if (resolveModuleNameLiterals) {
		languageServiceHost.resolveModuleNameLiterals = (
			moduleLiterals,
			containingFile,
			redirectedReference,
			options,
			containingSourceFile,
			...rest
		) => {
			const state = current;
			if (!state?.resolveModuleName) {
				return resolveModuleNameLiterals(
					moduleLiterals,
					containingFile,
					redirectedReference,
					options,
					containingSourceFile,
					...rest,
				);
			}
			const { pluginExtensions, resolveModuleName } = state;
			const disposeFixup = fixupImpliedNodeFormatForFile(
				ts,
				pluginExtensions,
				containingSourceFile,
				moduleResolutionCache?.getPackageJsonInfoCache(),
				languageServiceHost,
				options,
			);
			try {
				// Literals without a plugin extension go to the host's resolver first, so resolvers
				// patched in by other TypeScript plugins keep working; the ones it cannot resolve
				// are retried with Volar's, which also handles `resolveHiddenExtensions`.
				const hostLiterals = moduleLiterals.filter(literal => !hasPluginExtension(pluginExtensions, literal.text));
				const hostResults = hostLiterals.length
					? resolveModuleNameLiterals(
						hostLiterals,
						containingFile,
						redirectedReference,
						options,
						containingSourceFile,
						...rest,
					)
					: [];
				const hostResultMap = new Map(hostLiterals.map((literal, i) => [literal, hostResults[i]]));
				return moduleLiterals.map(moduleLiteral => {
					const hostResult = hostResultMap.get(moduleLiteral);
					if (hostResult?.resolvedModule) {
						return hostResult;
					}
					const mode = ts.getModeForUsageLocation(containingSourceFile, moduleLiteral, options);
					const result = resolveModuleName(
						moduleLiteral.text,
						containingFile,
						options,
						// The host's failed resolution may already be in the shared cache.
						hostResult ? undefined : moduleResolutionCache,
						redirectedReference,
						mode,
					);
					return hostResult && !result.resolvedModule ? hostResult : result;
				});
			}
			finally {
				disposeFixup?.();
			}
		};
	}
	if (resolveModuleNames) {
		languageServiceHost.resolveModuleNames = (
			moduleNames,
			containingFile,
			reusedNames,
			redirectedReference,
			options,
			containingSourceFile,
		) => {
			const state = current;
			if (!state?.resolveModuleName) {
				return resolveModuleNames(
					moduleNames,
					containingFile,
					reusedNames,
					redirectedReference,
					options,
					containingSourceFile,
				);
			}
			const { pluginExtensions, resolveModuleName } = state;
			const hostNames = moduleNames.filter(name => !hasPluginExtension(pluginExtensions, name));
			const hostResults = hostNames.length
				? resolveModuleNames(
					hostNames,
					containingFile,
					reusedNames,
					redirectedReference,
					options,
					containingSourceFile,
				)
				: [];
			const hostResultMap = new Map(hostNames.map((name, i) => [name, hostResults[i]]));
			return moduleNames.map(moduleName => {
				return hostResultMap.get(moduleName)
					?? resolveModuleName(
						moduleName,
						containingFile,
						options,
						hostResultMap.has(moduleName) ? undefined : moduleResolutionCache,
						redirectedReference,
					).resolvedModule;
			});
		};
	}

	languageServiceHost.getScriptSnapshot = fileName => {
		const virtualScript = updateVirtualScript(fileName);
		// A project of tsserver takes a file as one of its own here, and is built again only for a change of those: so also a
		// file with generated code, and what that is generated from too.
		const snapshot = getScriptSnapshot(fileName);
		virtualScript?.associatedScripts.forEach(({ id }) => getScriptSnapshot(id));
		return virtualScript?.snapshot ?? snapshot;
	};

	// TypeScript reuses a source file, also one parsed in another project, while its version is
	// the same. The generated text of a file depends on the project's language plugins, so its
	// version is the hash of that text: equal text shares one source file, other text gets its own.
	languageServiceHost.getScriptVersion = fileName => {
		const virtualScript = updateVirtualScript(fileName);
		if (virtualScript) {
			return virtualScript.version;
		}
		return getScriptVersion(fileName);
	};

	if (getScriptKind) {
		languageServiceHost.getScriptKind = fileName => {
			const virtualScript = updateVirtualScript(fileName);
			if (virtualScript) {
				return virtualScript.scriptKind;
			}
			return getScriptKind(fileName);
		};
	}

	return {
		setScripts(
			languagePlugins: LanguagePlugin<string>[],
			getTargetScript: (fileName: string) => TargetScript | undefined,
		) {
			current = createState(languagePlugins, getTargetScript);
		},
	};

	function createState(
		languagePlugins: LanguagePlugin<string>[],
		getTargetScript: (fileName: string) => TargetScript | undefined,
	) {
		const pluginExtensions = languagePlugins
			.map(plugin => plugin.typescript?.extraFileExtensions.map(ext => '.' + ext.extension) ?? [])
			.flat();
		return {
			getTargetScript,
			pluginExtensions,
			resolveModuleName: pluginExtensions.length
				? createResolveModuleName(
					ts,
					ts.sys.getFileSize,
					languageServiceHost,
					languagePlugins,
					fileName => getTargetScript(fileName)?.generated?.serviceScript?.extension,
				)
				: undefined,
			virtualScripts: new Map<string, {
				version: string;
				script: TargetScript | undefined;
				virtualScript: ReturnType<typeof createVirtualScript> | undefined;
			}>(),
		};
	}

	function updateVirtualScript(fileName: string) {
		const state = current;
		if (!state || crashFileNames.has(fileName)) {
			return;
		}
		let version: string | undefined;
		try {
			version = getScriptVersion(fileName);
		}
		catch {
			// fix https://github.com/vuejs/language-tools/issues/4278
			crashFileNames.add(fileName);
		}
		if (version === undefined) {
			// somehow getScriptVersion returns undefined
			return;
		}
		const { getTargetScript, virtualScripts } = state;
		const cached = virtualScripts.get(fileName);
		// The version says whether the file itself changed. What its code is generated from too may have, which only
		// `getTargetScript` finds; it is not asked for the other files, since TypeScript gets all versions after each edit.
		if (cached?.version === version && !cached.script?.associatedScripts.length) {
			return cached.virtualScript;
		}
		const script = getTargetScript(fileName);
		const virtualScript = cached && cached.script === script
			? cached.virtualScript
			: script && createVirtualScript(script);
		virtualScripts.set(fileName, { version, script, virtualScript });
		return virtualScript;
	}

	function createVirtualScript({ snapshot: sourceSnapshot, associatedScripts, generated }: TargetScript) {
		if (!generated) {
			return;
		}
		const { languagePlugin, serviceScript } = generated;
		if (languagePlugin.typescript?.getExtraServiceScripts) {
			console.warn('getExtraServiceScripts() is not available in TS plugin.');
		}
		if (!serviceScript) {
			return;
		}
		let snapshot = serviceScript.code.snapshot;
		let virtualContents = snapshot.getText(0, snapshot.getLength());
		if (!serviceScript.preventLeadingOffset) {
			const sourceContents = sourceSnapshot.getText(0, sourceSnapshot.getLength());
			virtualContents = sourceContents.split('\n').map(line => ' '.repeat(line.length)).join('\n')
				+ virtualContents;
			snapshot = ts.ScriptSnapshot.fromString(virtualContents);
		}
		return {
			associatedScripts,
			extension: serviceScript.extension,
			scriptKind: serviceScript.scriptKind,
			snapshot,
			version: getTextVersion(ts, virtualContents),
		};
	}
}

function getTextVersion(ts: typeof import('typescript'), text: string) {
	// `createHash` is optional in a system: without it, the text itself is the version.
	return ts.sys?.createHash?.(text) ?? text;
}

function hasPluginExtension(pluginExtensions: string[], moduleName: string) {
	return pluginExtensions.some(ext => moduleName.endsWith(ext));
}

export function searchExternalFiles(ts: typeof import('typescript'), project: ts.server.Project, exts: string[]) {
	if (project.projectKind !== ts.server.ProjectKind.Configured) {
		return [];
	}
	const configFile = project.getProjectName();
	const config = ts.readJsonConfigFile(configFile, project.readFile.bind(project));
	const parseHost: ts.ParseConfigHost = {
		useCaseSensitiveFileNames: project.useCaseSensitiveFileNames(),
		fileExists: project.fileExists.bind(project),
		readFile: project.readFile.bind(project),
		readDirectory: (...args) => {
			args[1] = exts;
			return project.readDirectory(...args);
		},
	};
	const parsed = ts.parseJsonSourceFileConfigFileContent(config, parseHost, project.getCurrentDirectory());
	return parsed.fileNames;
}
