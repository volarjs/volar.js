import { FileMap, type LanguagePlugin } from '@volar/language-core';
import type * as ts from 'typescript';
import { createResolveModuleName } from '../resolveModuleName';
import { decorateProgram } from './decorateProgram';
import { getPluginDiagnostics } from './pluginDiagnostics';
import {
	createServiceScripts,
	type ServiceScriptReader,
	type ServiceScripts,
	type SetupContext,
	type TargetScript,
} from './serviceScripts';
import { transformDiagnostic } from './transform';
import { transformEmittedFile } from './transformEmittedFile';
import { createTextSnapshot, fixupImpliedNodeFormatForFile } from './utils';

const arrayEqual = (a: readonly any[], b: readonly any[]) => {
	if (a.length !== b.length) {
		return false;
	}
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) {
			return false;
		}
	}
	return true;
};

interface ProgramState {
	rootNames: readonly string[];
	options: ts.CompilerOptions;
	languagePlugins: LanguagePlugin[];
	getTargetScript: (fileName: string) => TargetScript | undefined;
	getServiceScript: ServiceScriptReader;
	releaseUnusedFiles: ServiceScripts['releaseUnusedFiles'];
	moduleResolutionCache: ts.ModuleResolutionCache;
	fileSetVersion: number;
	// Added to the versions of the source files parsed from generated code. It changes when the options of the project
	// are parsed again, as from a changed config file: its plugins may then generate other code for the same file.
	versionSuffix: string;
}

const projectStateReleasers = new WeakMap<object, (isActiveProject: (configFilePath: string) => boolean) => void>();

export function proxyCreateProgram(
	ts: typeof import('typescript'),
	original: typeof ts['createProgram'],
	create: (ts: typeof import('typescript'), options: ts.CreateProgramOptions) => LanguagePlugin[] | {
		languagePlugins: LanguagePlugin[];
		setup?(context: SetupContext): void;
	},
) {
	// The snapshot of the text of each file that a program or a language plugin has read, kept as long as the text is
	// the same, so that the code of a file is generated again only when its text changes. A project keeps the snapshots
	// of the files that it uses: one kept here, or a source file, would stay in memory as long as the proxy.
	const sourceFileSnapshots = new FileMap<WeakRef<ts.IScriptSnapshot> | undefined>(ts.sys.useCaseSensitiveFileNames);
	// The files that were read for the program that is being created. A file that only a language plugin asks for is read
	// again for each program: nothing else tells that it changed.
	let readFiles: FileMap<true> | undefined;
	// The source file parsed from the code generated for each source file read, and the number of the script that has that
	// code. If it is generated again, as for a changed config file of the project, it is parsed again only if it is not the
	// same. The compiler host can have a source file for longer than the project uses the script, and a `WeakRef` would
	// keep the script until the end of the job, which is all of `tsc -b`.
	const parsedSourceFiles = new WeakMap<ts.SourceFile, { script: number; sourceFile: ts.SourceFile | undefined }>();
	const scriptNumbers = new WeakMap<TargetScript, number>();
	let scriptCount = 0;
	let stateCount = 0;

	// Keyed by the canonical `configFilePath`, so the projects of a solution builder
	// (`tsc -b`) don't evict each other's state; programs without one share a slot.
	const states = new Map<string | undefined, ProgramState>();
	// Bumped whenever a program's root files or options change. A kept module resolution
	// cache may hold lookups that a file added or removed since then invalidates, so the
	// other projects recreate theirs before they are built again.
	let fileSetVersion = 0;

	const proxy = new Proxy(original, {
		apply: (target, thisArg, args) => {
			const options = args[0] as ts.CreateProgramOptions;
			assert(!!options.host, '!!options.host');

			const configFilePath = options.options.configFilePath;
			const stateKey = typeof configFilePath === 'string'
				? options.host.getCanonicalFileName(configFilePath)
				: undefined;
			let state = states.get(stateKey);

			// TypeScript parses the options of a project again when its config file changes, which is also where
			// language plugins usually read their own options. So a state is kept while a project is built with the
			// same options object: options that only look the same may come with other plugin options.
			if (
				!state
				|| !arrayEqual(options.rootNames, state.rootNames)
				|| options.options !== state.options
			) {
				if (state) {
					fileSetVersion++;
				}
				state = createState(options, options.host, state);
				states.set(stateKey, state);
			}
			else if (state.fileSetVersion !== fileSetVersion) {
				state.moduleResolutionCache = createModuleResolutionCache(options.host, options.options);
				state.fileSetVersion = fileSetVersion;
			}

			const { languagePlugins, getTargetScript, getServiceScript, moduleResolutionCache, versionSuffix } = state;
			const originalHost = options.host;
			const pluginExtensions = languagePlugins
				.flatMap(plugin => plugin.typescript?.extraFileExtensions ?? []);

			// TypeScript prefers `getSourceFileByPath` over `getSourceFile` when reusing an old
			// program (e.g. `tsc --watch`), which would bypass the wrapper below.
			options.host = { ...originalHost, getSourceFileByPath: undefined };
			options.host.getSourceFile = (
				fileName,
				languageVersionOrOptions,
				onError,
				shouldCreateNewSourceFile,
			) => {
				const originalSourceFile = originalHost.getSourceFile(
					fileName,
					languageVersionOrOptions,
					onError,
					shouldCreateNewSourceFile,
				);
				readFiles?.set(fileName, true);
				updateSnapshot(fileName, originalSourceFile?.text);
				if (!originalSourceFile) {
					return;
				}
				const targetScript = getTargetScript(fileName);
				assert(!!targetScript, '!!targetScript');
				let script = scriptNumbers.get(targetScript);
				if (script === undefined) {
					scriptNumbers.set(targetScript, script = ++scriptCount);
				}
				let parsed = parsedSourceFiles.get(originalSourceFile);
				if (parsed?.script !== script) {
					let sourceFile: ts.SourceFile | undefined;
					if (targetScript.generated?.languagePlugin.typescript) {
						const { serviceScript } = targetScript.generated;
						if (serviceScript) {
							const code = serviceScript.code.snapshot.getText(0, serviceScript.code.snapshot.getLength());
							// Unless the plugin prevents it, the code is preceded by blank text as long as the source file.
							const leadingLength = serviceScript.preventLeadingOffset ? 0 : originalSourceFile.text.length;
							// The source file parsed for an earlier state is used again if the code is the same. Only the code
							// is compared: the text before it is filled in with the source text once diagnostics are reported.
							if (
								parsed?.sourceFile
								&& parsed.sourceFile.text.length === leadingLength + code.length
								&& parsed.sourceFile.text.endsWith(code)
								// @ts-expect-error
								&& parsed.sourceFile.scriptKind === serviceScript.scriptKind
							) {
								sourceFile = parsed.sourceFile;
							}
							else {
								const virtualContents = leadingLength
									? originalSourceFile.text.split('\n').map(line => ' '.repeat(line.length)).join('\n') + code
									: code;
								sourceFile = ts.createSourceFile(
									fileName,
									virtualContents,
									languageVersionOrOptions,
									undefined,
									serviceScript.scriptKind,
								);
								// A builder program tells which files changed by their versions.
								// @ts-expect-error
								const { version } = originalSourceFile;
								// @ts-expect-error
								sourceFile.version = version !== undefined
									? version + versionSuffix + getAssociatedVersion(targetScript)
									: version;
							}
							// @ts-expect-error
							originalSourceFile.scriptKind = serviceScript.scriptKind;
						}
						if (targetScript.generated.languagePlugin.typescript.getExtraServiceScripts) {
							console.warn('getExtraServiceScripts() is not available in this use case.');
						}
					}
					parsed = { script, sourceFile };
					parsedSourceFiles.set(originalSourceFile, parsed);
				}
				return parsed.sourceFile ?? originalSourceFile;
			};

			if (pluginExtensions.length) {
				options.options.allowArbitraryExtensions = true;
				// As tsserver does for a project with such files. It is not set for nothing: TypeScript then reports no
				// root file of an extension that nobody knows either.
				if (hasUnsupportedRootFile(options, pluginExtensions)) {
					options.options.allowNonTsExtensions = true;
				}

				const resolveModuleName = createResolveModuleName(
					ts,
					ts.sys.getFileSize,
					originalHost,
					languagePlugins,
					fileName => getTargetScript(fileName)?.generated?.serviceScript?.extension,
				);
				const resolveModuleNameLiterals = originalHost.resolveModuleNameLiterals;
				const resolveModuleNames = originalHost.resolveModuleNames;
				// When any plugin opts in to `resolveHiddenExtensions`, the volar-aware
				// resolver above is what makes extensionless imports of plugin-extension
				// files resolvable (it answers `fileExists('Foo.d.ts')` as `true` when
				// `Foo.<ext>` is on disk). If the host already has a `resolveModuleNameLiterals`
				// — e.g. `tsc --watch` installs `resolutionCache.resolveModuleNameLiterals` —
				// the original fast-path delegates extensionless imports to it, bypassing
				// the wrapper and surfacing TS2307. Force the volar-aware resolver in
				// that case.
				const hasResolveHiddenExtensions = languagePlugins.some(
					plugin => plugin.typescript?.resolveHiddenExtensions,
				);

				options.host.resolveModuleNameLiterals = (
					moduleLiterals,
					containingFile,
					redirectedReference,
					compilerOptions,
					containingSourceFile,
					...rest
				) => {
					const disposeFixup = fixupImpliedNodeFormatForFile(
						ts,
						pluginExtensions,
						containingSourceFile,
						moduleResolutionCache.getPackageJsonInfoCache(),
						originalHost,
						compilerOptions,
					);
					try {
						if (
							resolveModuleNameLiterals
							&& !hasResolveHiddenExtensions
							&& moduleLiterals.every(name => !pluginExtensions.some(ext => name.text.endsWith(ext)))
						) {
							return resolveModuleNameLiterals(
								moduleLiterals,
								containingFile,
								redirectedReference,
								compilerOptions,
								containingSourceFile,
								...rest,
							);
						}
						return moduleLiterals.map(moduleLiteral => {
							const mode = ts.getModeForUsageLocation(containingSourceFile, moduleLiteral, compilerOptions);
							return resolveModuleName(
								moduleLiteral.text,
								containingFile,
								compilerOptions,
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
				options.host.resolveModuleNames = (
					moduleNames,
					containingFile,
					reusedNames,
					redirectedReference,
					compilerOptions,
					containingSourceFile,
				) => {
					if (
						resolveModuleNames
						&& !hasResolveHiddenExtensions
						&& moduleNames.every(name => !pluginExtensions.some(ext => name.endsWith(ext)))
					) {
						return resolveModuleNames(
							moduleNames,
							containingFile,
							reusedNames,
							redirectedReference,
							compilerOptions,
							containingSourceFile,
						);
					}
					return moduleNames.map(moduleName => {
						return resolveModuleName(
							moduleName,
							containingFile,
							compilerOptions,
							moduleResolutionCache,
							redirectedReference,
							containingSourceFile?.impliedNodeFormat,
						).resolvedModule;
					});
				};
			}

			readFiles = new FileMap(ts.sys.useCaseSensitiveFileNames);
			let program: ts.Program;
			try {
				program = Reflect.apply(target, thisArg, args);
			}
			finally {
				readFiles = undefined;
			}
			const { getSourceFile } = program;

			state.releaseUnusedFiles(fileName => !!getSourceFile(fileName));
			decorateProgram(getServiceScript, program);

			const { getSyntacticDiagnostics } = program;
			program.getSyntacticDiagnostics = (sourceFile, cancellationToken) => [
				...getSyntacticDiagnostics(sourceFile, cancellationToken),
				...(sourceFile ? [sourceFile] : program.getSourceFiles())
					.flatMap(({ fileName }) => getPluginDiagnostics(ts, getTargetScript(fileName))),
			];

			// Every emitted file is written through the callback given to `emit` or, without one, the host's
			// `writeFile`; the source maps of plugin files are mapped back to them on the way.
			const emit = program.emit;
			const host = options.host;
			program.emit = (targetSourceFile, writeFile, ...rest) =>
				emit(
					targetSourceFile,
					(fileName, text, writeByteOrderMark, onError, sourceFiles, data) => {
						text = transformEmittedFile(ts, getServiceScript, fileName, text, sourceFiles);
						// The errors of a declaration file. A builder program tells also by their positions whether what other files
						// see of a file changed. They are replaced in place: TypeScript reads what a callback sets on this object.
						const output = data as { diagnostics?: ts.DiagnosticWithLocation[] } | undefined;
						if (output?.diagnostics) {
							output.diagnostics = output.diagnostics
								.map(d => transformDiagnostic(getServiceScript, d, program, true))
								.filter(d => !!d);
						}
						if (writeFile) {
							writeFile(fileName, text, writeByteOrderMark, onError, sourceFiles, data);
						}
						else {
							host.writeFile(fileName, text, writeByteOrderMark, onError, sourceFiles, data);
						}
					},
					...rest,
				);

			return program;
		},
	});

	/** Whether TypeScript would refuse a root file for its extension that a plugin has code for. */
	function hasUnsupportedRootFile({ rootNames, options }: ts.CreateProgramOptions, pluginExtensions: string[]) {
		const hasExtension = (fileName: string, extensions: readonly string[]) =>
			extensions.some(extension => fileName.endsWith(extension));
		const pluginFiles = rootNames.filter(fileName => hasExtension(fileName, pluginExtensions));
		if (!pluginFiles.length) {
			return false;
		}
		// `runTsc` adds extensions to the code of tsc: TypeScript is asked for them, by what it looks for in a directory.
		let supportedExtensions: readonly string[] = [];
		ts.parseJsonSourceFileConfigFileContent(
			ts.parseJsonText('tsconfig.json', '{}'),
			{
				useCaseSensitiveFileNames: true,
				fileExists: () => false,
				readFile: () => undefined,
				readDirectory(_path, extensions) {
					supportedExtensions = extensions;
					return [];
				},
			},
			'/',
			options,
		);
		return pluginFiles.some(fileName => !hasExtension(fileName, supportedExtensions));
	}

	// A state outlives the programs built with it, so it is created outside the scope of a program: a function
	// created in that scope keeps all of it, the program included.
	function createState(
		options: ts.CreateProgramOptions,
		host: ts.CompilerHost,
		replaced: ProgramState | undefined,
	): ProgramState {
		const id = ++stateCount;
		const moduleResolutionCache = createModuleResolutionCache(host, options.options);
		const created = create(ts, options);
		const languagePlugins = Array.isArray(created) ? created : created.languagePlugins;
		const { getScript, getServiceScript, getTargetScript, releaseUnusedFiles } = createServiceScripts(
			languagePlugins,
			fileName => {
				if (sourceFileSnapshots.has(fileName) && (!readFiles || readFiles.has(fileName))) {
					const ref = sourceFileSnapshots.get(fileName);
					const snapshot = ref?.deref();
					if (snapshot || !ref) {
						return snapshot;
					}
				}
				readFiles?.set(fileName, true);
				return updateSnapshot(fileName, host.readFile(fileName));
			},
			ts.sys.useCaseSensitiveFileNames,
		);
		if ('setup' in created) {
			created.setup?.({ getScript, getServiceScript });
		}
		return {
			rootNames: options.rootNames,
			options: options.options,
			languagePlugins,
			getTargetScript,
			getServiceScript,
			releaseUnusedFiles,
			moduleResolutionCache,
			fileSetVersion,
			versionSuffix: !replaced
				? ''
				: replaced.options !== options.options
				? `:${id}`
				: replaced.versionSuffix,
		};
	}

	function updateSnapshot(fileName: string, text: string | undefined) {
		let snapshot = sourceFileSnapshots.get(fileName)?.deref();
		if (text === undefined) {
			snapshot = undefined;
		}
		else if (snapshot?.getText(0, snapshot.getLength()) !== text) {
			snapshot = createTextSnapshot(text);
		}
		sourceFileSnapshots.set(fileName, snapshot && new WeakRef(snapshot));
		return snapshot;
	}

	// For the build info too: the next build has to know whether the files that the code was generated from too are the same.
	function getAssociatedVersion({ associatedScripts }: TargetScript) {
		if (!associatedScripts.size) {
			return '';
		}
		const texts = [...associatedScripts.values()].map(script =>
			script?.snapshot.getText(0, script.snapshot.getLength())
		);
		return `:${ts.sys.createHash!(JSON.stringify(texts))}`;
	}

	function createModuleResolutionCache(host: ts.CompilerHost, options: ts.CompilerOptions) {
		return ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, options);
	}

	projectStateReleasers.set(proxy, isActiveProject => {
		for (const key of states.keys()) {
			if (key !== undefined && !isActiveProject(key)) {
				states.delete(key);
			}
		}
	});

	return proxy;
}

/**
 * Drops the state kept for projects that the solution builder will not build again.
 * `isActiveProject` receives the canonical path of a project's config file.
 */
export function releaseRemovedProjects(
	createProgram: object,
	isActiveProject: (configFilePath: string) => boolean,
) {
	projectStateReleasers.get(createProgram)?.(isActiveProject);
}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) {
		console.error(message);
		throw new Error(message);
	}
}
