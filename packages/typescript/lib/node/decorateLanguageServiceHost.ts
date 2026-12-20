import type { Language } from '@volar/language-core';
import type * as ts from 'typescript';
import { createResolveModuleName } from '../resolveModuleName';
import { fixupImpliedNodeFormatForFile } from './utils';

/**
 * Makes the language service host serve the generated code of `language` for its plugin files.
 * The host is decorated once: `setLanguage` of the result makes it serve another language from
 * then on, as a TS plugin does when TypeScript reloads its project. Without a language, the host
 * serves its own scripts.
 */
export function decorateLanguageServiceHost(
	ts: typeof import('typescript'),
	language: Language<string> | undefined,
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

	let current = language && createLanguageState(language);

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
		const virtualScript = updateVirtualScript(fileName, true);
		if (virtualScript) {
			return virtualScript.snapshot;
		}
		return getScriptSnapshot(fileName);
	};

	// TypeScript reuses a source file, also one parsed in another project, while its version is
	// the same. The generated text of a file depends on the project's language plugins, so its
	// version is the hash of that text: equal text shares one source file, other text gets its own.
	languageServiceHost.getScriptVersion = fileName => {
		const virtualScript = updateVirtualScript(fileName, false);
		if (virtualScript) {
			return virtualScript.version;
		}
		return getScriptVersion(fileName);
	};

	if (getScriptKind) {
		languageServiceHost.getScriptKind = fileName => {
			const virtualScript = updateVirtualScript(fileName, false);
			if (virtualScript) {
				return virtualScript.scriptKind;
			}
			return getScriptKind(fileName);
		};
	}

	return {
		setLanguage(language: Language<string> | undefined) {
			current = language && createLanguageState(language);
		},
	};

	function createLanguageState(language: Language<string>) {
		const pluginExtensions = language.plugins
			.map(plugin => plugin.typescript?.extraFileExtensions.map(ext => '.' + ext.extension) ?? [])
			.flat();
		return {
			language,
			pluginExtensions,
			resolveModuleName: pluginExtensions.length
				? createResolveModuleName(
					ts,
					ts.sys.getFileSize,
					languageServiceHost,
					language.plugins,
					fileName => language.scripts.get(fileName),
				)
				: undefined,
			scripts: new Map<string, [
				version: string,
				virtualScript?: {
					snapshot: ts.IScriptSnapshot;
					version: string;
					scriptKind: ts.ScriptKind;
					extension: string;
				},
			]>(),
		};
	}

	function updateVirtualScript(fileName: string, shouldRegister: boolean) {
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
		const { language, scripts } = state;
		let script = scripts.get(fileName);
		if (!script || script[0] !== version) {
			script = [version];

			const sourceScript = language.scripts.get(fileName, undefined, shouldRegister);
			if (sourceScript?.generated) {
				const serviceScript = sourceScript.generated.languagePlugin.typescript?.getServiceScript(
					sourceScript.generated.root,
				);
				if (serviceScript) {
					let virtualContents = serviceScript.code.snapshot.getText(0, serviceScript.code.snapshot.getLength());
					let snapshot = serviceScript.code.snapshot;
					if (!serviceScript.preventLeadingOffset) {
						const sourceContents = sourceScript.snapshot.getText(0, sourceScript.snapshot.getLength());
						virtualContents = sourceContents.split('\n').map(line => ' '.repeat(line.length)).join('\n')
							+ virtualContents;
						snapshot = ts.ScriptSnapshot.fromString(virtualContents);
					}
					script[1] = {
						extension: serviceScript.extension,
						scriptKind: serviceScript.scriptKind,
						snapshot,
						version: getTextVersion(ts, virtualContents),
					};
				}
				if (sourceScript.generated.languagePlugin.typescript?.getExtraServiceScripts) {
					console.warn('getExtraServiceScripts() is not available in TS plugin.');
				}
			}

			scripts.set(fileName, script);
		}
		else if (shouldRegister && script[1]) {
			// When TypeScript reloads a project, it detaches the files of the program from it, and
			// attaches them again as it reads their snapshots: so does the language as it syncs a
			// file, which here it did not need to.
			getScriptSnapshot(fileName);
		}
		return script[1];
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
