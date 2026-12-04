import type { LanguagePlugin, SourceScript } from '@volar/language-core';
import type * as ts from 'typescript';

export function createResolveModuleName<T>(
	ts: typeof import('typescript'),
	getFileSize: ((fileName: string) => number) | undefined,
	host: ts.ModuleResolutionHost,
	languagePlugins: LanguagePlugin<any>[],
	getSourceScript: (fileName: string) => SourceScript<T> | undefined,
) {
	const toSourceFileInfo = new Map<string, {
		sourceFileName: string;
		extension: string;
	}>();
	const moduleResolutionHost: ts.ModuleResolutionHost = {
		readFile: host.readFile.bind(host),
		directoryExists: host.directoryExists?.bind(host),
		realpath: host.realpath?.bind(host),
		getCurrentDirectory: host.getCurrentDirectory?.bind(host),
		getDirectories: host.getDirectories?.bind(host),
		useCaseSensitiveFileNames: typeof host.useCaseSensitiveFileNames === 'function'
			? host.useCaseSensitiveFileNames.bind(host)
			: host.useCaseSensitiveFileNames,
		fileExists(fileName) {
			const result = host.fileExists(fileName);
			for (const { typescript } of languagePlugins) {
				if (!typescript) {
					continue;
				}
				if (!result) {
					for (const { extension } of typescript.extraFileExtensions) {
						if (!fileName.endsWith(`.d.${extension}.ts`)) {
							continue;
						}
						const sourceFileName = fileName.slice(0, -`.d.${extension}.ts`.length) + `.${extension}`;
						if (fileExists(sourceFileName)) {
							const sourceScript = getSourceScript(sourceFileName);
							if (sourceScript?.generated) {
								const serviceScript = sourceScript.generated.languagePlugin.typescript?.getServiceScript(
									sourceScript.generated.root,
								);
								if (serviceScript) {
									const dtsPath = sourceFileName + '.d.ts';
									if (
										(serviceScript.extension === '.js' || serviceScript.extension === '.jsx') && fileExists(dtsPath)
									) {
										toSourceFileInfo.set(fileName, {
											sourceFileName: dtsPath,
											extension: '.ts',
										});
									}
									else {
										toSourceFileInfo.set(fileName, {
											sourceFileName,
											extension: serviceScript.extension,
										});
									}
									return true;
								}
							}
						}
					}
				}
				if (typescript.resolveHiddenExtensions && fileName.endsWith(`.d.ts`)) {
					for (const { extension } of typescript.extraFileExtensions) {
						const sourceFileName = fileName.slice(0, -`.d.ts`.length) + `.${extension}`;
						if (fileExists(sourceFileName)) {
							const sourceScript = getSourceScript(sourceFileName);
							if (sourceScript?.generated) {
								const serviceScript = sourceScript.generated.languagePlugin.typescript?.getServiceScript(
									sourceScript.generated.root,
								);
								if (serviceScript) {
									toSourceFileInfo.set(fileName, {
										sourceFileName,
										extension: serviceScript.extension,
									});
									return true;
								}
							}
						}
					}
				}
			}
			return result;
		},
	};
	return (
		moduleName: string,
		containingFile: string,
		compilerOptions: ts.CompilerOptions,
		cache?: ts.ModuleResolutionCache,
		redirectedReference?: ts.ResolvedProjectReference,
		resolutionMode?: ts.ResolutionMode,
	) => {
		const result = ts.resolveModuleName(
			moduleName,
			containingFile,
			compilerOptions,
			moduleResolutionHost,
			cache,
			redirectedReference,
			resolutionMode,
		);
		const resolvedModule: (ts.ResolvedModuleFull & { originalPath?: string }) | undefined = result.resolvedModule;
		if (resolvedModule) {
			const sourceFileInfo = toSourceFileInfo.get(resolvedModule.resolvedFileName);
			if (sourceFileInfo) {
				resolvedModule.resolvedFileName = sourceFileInfo.sourceFileName;
				resolvedModule.extension = sourceFileInfo.extension;
				// TypeScript could not realpath the virtual file name, so do it for the source file
				// under the same conditions TypeScript applies to node_modules lookups.
				if (
					!compilerOptions.preserveSymlinks
					&& host.realpath
					&& resolvedModule.isExternalLibraryImport
					&& !resolvedModule.originalPath
					&& !ts.isExternalModuleNameRelative(moduleName)
				) {
					const realPath = host.realpath(sourceFileInfo.sourceFileName).replace(/\\/g, '/');
					if (!isSamePath(realPath, sourceFileInfo.sourceFileName)) {
						resolvedModule.originalPath = sourceFileInfo.sourceFileName;
						resolvedModule.resolvedFileName = realPath;
					}
				}
			}
		}
		toSourceFileInfo.clear();
		addPluginFilesToFailedLookupLocations(result, languagePlugins);
		return result;
	};

	function isSamePath(a: string, b: string) {
		const useCaseSensitiveFileNames = typeof host.useCaseSensitiveFileNames === 'function'
			? host.useCaseSensitiveFileNames()
			: host.useCaseSensitiveFileNames;
		return useCaseSensitiveFileNames ? a === b : a.toLowerCase() === b.toLowerCase();
	}

	// fix https://github.com/vuejs/language-tools/issues/3332
	function fileExists(fileName: string) {
		if (host.fileExists(fileName)) {
			const fileSize = getFileSize?.(fileName) ?? host.readFile(fileName)?.length ?? 0;
			return fileSize < 4 * 1024 * 1024;
		}
		return false;
	}
}

/**
 * INTERIM: writes `failedLookupLocations`, a field TypeScript keeps internal (absent from typescript.d.ts in
 * 5.0 to 6.0).
 *
 * Once a file has moved, TypeScript finds the imports to update (getEditsForFileRename) through the paths
 * that their now failing resolutions tried. Volar turns the lookup of `X.vue` into one of `X.d.vue.ts`
 * (`fileExists` above), so `X.vue` itself is never tried, and an import such as `@/X.vue` is not updated
 * when `X.vue` moves (vuejs/language-tools#5911). This adds `X.<ext>` next to each tried `X.d.<ext>.ts`.
 *
 * TypeScript offers no public way to add a tried path: lookups are recorded inside its resolver, and
 * getEditsForFileRename maps only paths equal to the moved file or under a moved directory. TypeScript 6
 * is the last JavaScript line, so no such API will come for it. This goes away with a TypeScript version
 * that gives resolution hosts a way to report the paths they look at, or with TypeScript 7, which Volar
 * 2.x does not run on. tests/fileRename.spec.ts runs it against every supported TypeScript minor.
 */
function addPluginFilesToFailedLookupLocations(
	result: ts.ResolvedModuleWithFailedLookupLocations,
	languagePlugins: LanguagePlugin<any>[],
) {
	const failedLookupLocations: unknown = (result as any).failedLookupLocations;
	if (failedLookupLocations === undefined) {
		// TypeScript leaves the field out when nothing failed.
		return;
	}
	if (!Array.isArray(failedLookupLocations)) {
		throw new Error(
			'[Volar] TypeScript changed the internal `failedLookupLocations` of a module resolution: '
				+ 'updating imports of moved plugin files needs a new way to report the paths it looks at.',
		);
	}
	const extensions = languagePlugins.flatMap(plugin =>
		plugin.typescript?.extraFileExtensions.map(({ extension }) => extension) ?? []
	);
	for (const location of [...failedLookupLocations]) {
		for (const extension of extensions) {
			if (location.endsWith(`.d.${extension}.ts`)) {
				const pluginFile = location.slice(0, -`.d.${extension}.ts`.length) + `.${extension}`;
				// A result can come from TypeScript's resolution cache, already with the paths added.
				if (!failedLookupLocations.includes(pluginFile)) {
					failedLookupLocations.push(pluginFile);
				}
			}
		}
	}
}
