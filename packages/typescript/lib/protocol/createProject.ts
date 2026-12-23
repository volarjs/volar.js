import { FileMap, type LanguagePlugin, type SourceScript, type VirtualCode } from '@volar/language-core';
import * as path from 'path-browserify';
import type * as ts from 'typescript';
import type { TypeScriptExtraServiceScript } from '../..';
import { createTextSnapshot, fixupImpliedNodeFormatForFile, getTextVersion } from '../node/utils';
import { createResolveModuleName } from '../resolveModuleName';
import type { createSys } from './createSys';

export interface TypeScriptProjectHost extends
	Pick<
		ts.LanguageServiceHost,
		| 'getLocalizedDiagnosticMessages'
		| 'getCurrentDirectory'
		| 'getCompilationSettings'
		| 'getProjectReferences'
		| 'getScriptFileNames'
		| 'getProjectVersion'
	>
{}

declare module 'typescript' {
	interface LanguageServiceHost {
		/**
		 * @internal
		 */
		getModuleResolutionCache?(): ts.ModuleResolutionCache;
	}
}

// The version of a snapshot, for all projects: TypeScript shares a source file between them while its version is the same.
const snapshotVersions = new WeakMap<ts.IScriptSnapshot, string>();
let lastSnapshotVersion = 0;
// A code is never changed. One with the same text, as after an edit elsewhere in the file, has another snapshot of the same version.
const codeSnapshots = new WeakMap<VirtualCode, ts.IScriptSnapshot>();

export function createLanguageServiceHost(
	ts: typeof import('typescript'),
	sys: ReturnType<typeof createSys> | ts.System,
	languagePlugins: LanguagePlugin[],
	getScript: (fileName: string) => SourceScript | undefined,
	projectHost: TypeScriptProjectHost,
) {
	const pluginExtensions = languagePlugins
		.flatMap(plugin => plugin.typescript?.extraFileExtensions ?? []);

	let lastProjectVersion: number | string | undefined;
	let tsProjectVersion = 0;
	let tsFileRegistry = new FileMap<boolean>(sys.useCaseSensitiveFileNames);
	let tsFileDirRegistry = new FileMap<boolean>(sys.useCaseSensitiveFileNames);
	let extraScriptRegistry = new FileMap<TypeScriptExtraServiceScript & { sourceScript: SourceScript }>(
		sys.useCaseSensitiveFileNames,
	);
	// The config files of referenced projects. TypeScript compares them by identity to tell whether one changed.
	const configFiles = new FileMap<{ version: string; sourceFile: ts.TsConfigSourceFile }>(
		sys.useCaseSensitiveFileNames,
	);
	const languageServiceHost: ts.LanguageServiceHost = {
		...sys,
		getCurrentDirectory() {
			return projectHost.getCurrentDirectory();
		},
		useCaseSensitiveFileNames() {
			return sys.useCaseSensitiveFileNames;
		},
		getNewLine() {
			return sys.newLine;
		},
		getTypeRootsVersion: () => {
			return 'version' in sys ? sys.version : -1; // TODO: only update for /node_modules changes?
		},
		getDirectories(dirName) {
			return sys.getDirectories(dirName);
		},
		readDirectory(dirName, extensions, excludes, includes, depth) {
			const exts = new Set(extensions);
			for (const ext of pluginExtensions) {
				exts.add(ext);
			}
			extensions = [...exts];
			return sys.readDirectory(dirName, extensions, excludes, includes, depth);
		},
		getCompilationSettings() {
			const options = projectHost.getCompilationSettings();
			if (pluginExtensions.length) {
				options.allowNonTsExtensions ??= true;
				if (!options.allowNonTsExtensions) {
					console.warn('`allowNonTsExtensions` must be `true`.');
				}
			}
			return options;
		},
		getLocalizedDiagnosticMessages: projectHost.getLocalizedDiagnosticMessages,
		getProjectReferences: projectHost.getProjectReferences,
		getParsedCommandLine,
		getDefaultLibFileName: options => {
			try {
				return ts.getDefaultLibFilePath(options);
			}
			catch {
				// web
				return `/node_modules/typescript/lib/${ts.getDefaultLibFileName(options)}`;
			}
		},
		readFile(fileName) {
			const snapshot = getScriptSnapshot(fileName);
			if (snapshot) {
				return snapshot.getText(0, snapshot.getLength());
			}
		},
		directoryExists(directoryName) {
			sync();
			if (tsFileDirRegistry.has(directoryName)) {
				return true;
			}
			return sys.directoryExists(directoryName);
		},
		fileExists(fileName) {
			return getScriptVersion(fileName) !== '';
		},
		getProjectVersion() {
			sync();
			return tsProjectVersion + ('version' in sys ? `:${sys.version}` : '');
		},
		getScriptFileNames() {
			sync();
			return [...tsFileRegistry.keys()];
		},
		getScriptKind(fileName) {
			sync();

			if (extraScriptRegistry.has(fileName)) {
				return extraScriptRegistry.get(fileName)!.scriptKind;
			}

			const sourceScript = getScript(fileName);
			if (sourceScript?.generated) {
				const serviceScript = getServiceScript(sourceScript);
				if (serviceScript) {
					return serviceScript.scriptKind;
				}
			}
			switch (path.extname(fileName)) {
				case '.js':
				case '.cjs':
				case '.mjs':
					return ts.ScriptKind.JS;
				case '.jsx':
					return ts.ScriptKind.JSX;
				case '.ts':
				case '.cts':
				case '.mts':
					return ts.ScriptKind.TS;
				case '.tsx':
					return ts.ScriptKind.TSX;
				case '.json':
					return ts.ScriptKind.JSON;
				default:
					return ts.ScriptKind.Unknown;
			}
		},
		getScriptVersion,
		getScriptSnapshot,
	};

	if (pluginExtensions.length) {
		// TODO: can this share between monorepo packages?
		const moduleResolutionCache = ts.createModuleResolutionCache(
			languageServiceHost.getCurrentDirectory(),
			languageServiceHost.useCaseSensitiveFileNames?.() ? s => s : s => s.toLowerCase(),
			languageServiceHost.getCompilationSettings(),
		);
		const resolveModuleName = createResolveModuleName(
			ts,
			sys.getFileSize,
			languageServiceHost,
			languagePlugins,
			fileName => getServiceScript(getScript(fileName))?.extension,
		);

		let lastSysVersion = 'version' in sys ? sys.version : undefined;

		languageServiceHost.resolveModuleNameLiterals = (
			moduleLiterals,
			containingFile,
			redirectedReference,
			options,
			containingSourceFile,
		) => {
			const disposeFixup = fixupImpliedNodeFormatForFile(
				ts,
				pluginExtensions,
				containingSourceFile,
				moduleResolutionCache.getPackageJsonInfoCache(),
				languageServiceHost,
				options,
			);
			try {
				if ('version' in sys && lastSysVersion !== sys.version) {
					lastSysVersion = sys.version;
					moduleResolutionCache.clear();
				}
				return moduleLiterals.map(moduleLiteral => {
					const mode = ts.getModeForUsageLocation(containingSourceFile, moduleLiteral, options);
					return resolveModuleName(
						moduleLiteral.text,
						containingFile,
						options,
						moduleResolutionCache,
						redirectedReference,
						mode,
					);
				});
			}
			finally {
				disposeFixup?.();
			}
		};
		languageServiceHost.resolveModuleNames = (
			moduleNames,
			containingFile,
			_reusedNames,
			redirectedReference,
			options,
		) => {
			if ('version' in sys && lastSysVersion !== sys.version) {
				lastSysVersion = sys.version;
				moduleResolutionCache.clear();
			}
			return moduleNames.map(moduleName => {
				return resolveModuleName(moduleName, containingFile, options, moduleResolutionCache, redirectedReference)
					.resolvedModule;
			});
		};

		languageServiceHost.getModuleResolutionCache = () => moduleResolutionCache;
	}

	return {
		languageServiceHost,
		getExtraServiceScript,
	};

	/**
	 * A referenced project, without the files of the plugins. TypeScript redirects each of its files to the declaration
	 * file that the project has for it, and takes a file of an extension it does not know for its own declaration file.
	 */
	function getParsedCommandLine(fileName: string) {
		const version = getScriptVersion(fileName);
		if (!version) {
			return;
		}
		let configFile = configFiles.get(fileName);
		if (configFile?.version !== version) {
			const sourceFile = ts.readJsonConfigFile(fileName, fileName => languageServiceHost.readFile(fileName));
			configFiles.set(fileName, configFile = { version, sourceFile });
		}
		const commandLine = ts.parseJsonSourceFileConfigFileContent(
			configFile.sourceFile,
			sys,
			path.dirname(fileName),
			undefined,
			fileName,
		);
		commandLine.fileNames = commandLine.fileNames
			.filter(fileName => !pluginExtensions.some(extension => fileName.endsWith(extension)));
		return commandLine;
	}

	function getExtraServiceScript(fileName: string) {
		sync();
		return extraScriptRegistry.get(fileName);
	}

	function sync() {
		const newProjectVersion = projectHost.getProjectVersion?.();
		const shouldUpdate = newProjectVersion === undefined || newProjectVersion !== lastProjectVersion;
		if (!shouldUpdate) {
			return;
		}

		lastProjectVersion = newProjectVersion;
		// Also for a change of code that is not TypeScript's: TypeScript keeps its program if no version of a file changed.
		tsProjectVersion++;
		extraScriptRegistry.clear();

		const tsFileNamesSet = new Set<string>();

		for (const fileName of projectHost.getScriptFileNames()) {
			const sourceScript = getScript(fileName);
			if (sourceScript?.generated) {
				const serviceScript = getServiceScript(sourceScript);
				if (serviceScript) {
					tsFileNamesSet.add(fileName);
				}
				for (
					const extraServiceScript of sourceScript.generated.languagePlugin.typescript?.getExtraServiceScripts?.(
						fileName,
						sourceScript.generated.root,
					) ?? []
				) {
					tsFileNamesSet.add(extraServiceScript.fileName);
					extraScriptRegistry.set(extraServiceScript.fileName, { ...extraServiceScript, sourceScript });
				}
			}
			else {
				tsFileNamesSet.add(fileName);
			}
		}

		tsFileRegistry.clear();
		tsFileDirRegistry.clear();

		for (const fileName of tsFileNamesSet) {
			tsFileRegistry.set(fileName, true);
			const parts = fileName.split('/');
			for (let i = 1; i < parts.length; i++) {
				const dirName = parts.slice(0, i).join('/');
				tsFileDirRegistry.set(dirName, true);
			}
		}
	}

	function getScriptSnapshot(fileName: string) {
		sync();

		if (extraScriptRegistry.has(fileName)) {
			return getCodeSnapshot(extraScriptRegistry.get(fileName)!.code);
		}

		const sourceScript = getScript(fileName);

		if (sourceScript?.generated) {
			const serviceScript = getServiceScript(sourceScript);
			if (serviceScript) {
				return getCodeSnapshot(serviceScript.code);
			}
		}
		else if (sourceScript) {
			return sourceScript.snapshot;
		}
	}

	function getCodeSnapshot(code: VirtualCode) {
		let snapshot = codeSnapshots.get(code);
		if (!snapshot) {
			codeSnapshots.set(code, snapshot = createTextSnapshot(code.text));
			snapshotVersions.set(snapshot, getTextVersion(ts, code.text));
		}
		return snapshot;
	}

	function getScriptVersion(fileName: string): string {
		const snapshot = getScriptSnapshot(fileName);
		if (snapshot) {
			let version = snapshotVersions.get(snapshot);
			if (!version) {
				snapshotVersions.set(snapshot, version = String(++lastSnapshotVersion));
			}
			return version;
		}
		if (sys.fileExists(fileName)) {
			return sys.getModifiedTime?.(fileName)?.valueOf().toString() ?? '0';
		}
		return '';
	}
}

function getServiceScript(script: SourceScript | undefined) {
	return script?.generated?.languagePlugin.typescript?.getServiceScript(script.generated.root);
}
