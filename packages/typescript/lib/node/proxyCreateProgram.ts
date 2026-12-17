import { createLanguage, FileMap, type Language, type LanguagePlugin, type SourceScript } from '@volar/language-core';
import type * as ts from 'typescript';
import { resolveFileLanguageId } from '../common';
import { createResolveModuleName } from '../resolveModuleName';
import { decorateProgram } from './decorateProgram';
import { transformEmittedFile } from './transformEmittedFile';
import { fixupImpliedNodeFormatForFile } from './utils';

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
	languagePlugins: LanguagePlugin<string>[];
	language: Language<string>;
	// The source scripts of the language, with the code its plugins generated for them.
	scripts: FileMap<SourceScript<string>>;
	moduleResolutionCache: ts.ModuleResolutionCache;
	fileSetVersion: number;
	id: number;
	// Added to the versions of the source files parsed from generated code. It changes when the options of the project
	// are parsed again, as from a changed config file: its language may then generate other code for the same file.
	versionSuffix: string;
}

const projectStateReleasers = new WeakMap<object, (isActiveProject: (configFilePath: string) => boolean) => void>();

export function proxyCreateProgram(
	ts: typeof import('typescript'),
	original: typeof ts['createProgram'],
	create: (ts: typeof import('typescript'), options: ts.CreateProgramOptions) => LanguagePlugin<string>[] | {
		languagePlugins: LanguagePlugin<string>[];
		setup?(language: Language<string>): void;
	},
) {
	// The snapshot of the text of each file that a program or a language has read, kept as long as the text is the
	// same, so that a language generates the code of a file again only when its text changes. It keeps no source
	// file: one kept here would stay in memory as long as the proxy, with the code generated for it.
	const sourceFileSnapshots = new FileMap<ts.IScriptSnapshot | undefined>(ts.sys.useCaseSensitiveFileNames);
	// The source file parsed from the code generated for each source file read, and the id of the state whose language
	// generated that code. A state created later, as after the config file of a project changes, parses the code its
	// own language generates again only if it is not the same: the plugin options may have changed with the file.
	const parsedSourceFiles = new WeakMap<ts.SourceFile, { stateId: number; sourceFile: ts.SourceFile | undefined }>();
	let stateCount = 0;

	// Keyed by the canonical `configFilePath`, so the projects of a solution builder
	// (`tsc -b`) don't evict each other's state; programs without one share a slot.
	const states = new Map<string | undefined, ProgramState>();
	// The scripts of the states dropped since a program was last created: the states of projects that are not built
	// again, and states replaced after the options or root files of a project changed. A program created with one of
	// them reports and emits through its language until the next program is created. Then their generated code is
	// disposed, after the language of the new program could take over the code a plugin shares between languages.
	const droppedScripts: FileMap<SourceScript<string>>[] = [];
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
					droppedScripts.push(state.scripts);
				}
				state = createState(options, options.host, state);
				states.set(stateKey, state);
			}
			else if (state.fileSetVersion !== fileSetVersion) {
				state.moduleResolutionCache = createModuleResolutionCache(options.host, options.options);
				state.fileSetVersion = fileSetVersion;
			}

			const { languagePlugins, language, moduleResolutionCache, id: stateId, versionSuffix } = state;
			const originalHost = options.host;
			const pluginExtensions = languagePlugins
				.map(plugin => plugin.typescript?.extraFileExtensions.map(({ extension }) => `.${extension}`) ?? [])
				.flat();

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
				if (!originalSourceFile) {
					sourceFileSnapshots.set(fileName, undefined);
					return;
				}
				const snapshot = sourceFileSnapshots.get(fileName);
				if (snapshot?.getText(0, snapshot.getLength()) !== originalSourceFile.text) {
					sourceFileSnapshots.set(fileName, createSnapshot(originalSourceFile.text));
				}
				let parsed = parsedSourceFiles.get(originalSourceFile);
				if (parsed?.stateId !== stateId) {
					const sourceScript = language.scripts.get(fileName);
					assert(!!sourceScript, '!!sourceScript');
					let sourceFile: ts.SourceFile | undefined;
					if (sourceScript.generated?.languagePlugin.typescript) {
						const { getServiceScript, getExtraServiceScripts } = sourceScript.generated.languagePlugin.typescript;
						const serviceScript = getServiceScript(sourceScript.generated.root);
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
								sourceFile.version = version !== undefined ? version + versionSuffix : version;
							}
							// @ts-expect-error
							originalSourceFile.scriptKind = serviceScript.scriptKind;
						}
						if (getExtraServiceScripts) {
							console.warn('getExtraServiceScripts() is not available in this use case.');
						}
					}
					parsed = { stateId, sourceFile };
					parsedSourceFiles.set(originalSourceFile, parsed);
				}
				return parsed.sourceFile ?? originalSourceFile;
			};

			if (pluginExtensions.length) {
				options.options.allowArbitraryExtensions = true;

				const resolveModuleName = createResolveModuleName(
					ts,
					ts.sys.getFileSize,
					originalHost,
					language.plugins,
					fileName => language.scripts.get(fileName),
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

			const program = Reflect.apply(target, thisArg, args) as ts.Program;

			for (const scripts of droppedScripts.splice(0)) {
				disposeGeneratedCode(scripts);
			}

			decorateProgram(language, program);

			// Every emitted file is written through the callback given to `emit` or, without one, the host's
			// `writeFile`; the source maps of plugin files are mapped back to them on the way.
			const emit = program.emit;
			const host = options.host;
			program.emit = (targetSourceFile, writeFile, ...rest) =>
				emit(
					targetSourceFile,
					(fileName, text, writeByteOrderMark, onError, sourceFiles, data) => {
						text = transformEmittedFile(ts, language, fileName, text, sourceFiles);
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
		const scripts = new FileMap<SourceScript<string>>(ts.sys.useCaseSensitiveFileNames);
		const language = createLanguage<string>(
			[
				...languagePlugins,
				{ getLanguageId: resolveFileLanguageId },
			],
			scripts,
			(fileName, includeFsFiles) => {
				if (includeFsFiles && !sourceFileSnapshots.has(fileName)) {
					const sourceFileText = host.readFile(fileName);
					sourceFileSnapshots.set(
						fileName,
						sourceFileText !== undefined ? createSnapshot(sourceFileText) : undefined,
					);
				}
				const snapshot = sourceFileSnapshots.get(fileName);
				if (snapshot) {
					language.scripts.set(fileName, snapshot);
				}
				else {
					language.scripts.delete(fileName);
				}
			},
		);
		if ('setup' in created) {
			created.setup?.(language);
		}
		return {
			rootNames: options.rootNames,
			options: options.options,
			languagePlugins,
			language,
			scripts,
			moduleResolutionCache,
			fileSetVersion,
			id,
			versionSuffix: !replaced
				? ''
				: replaced.options !== options.options
				? `:${id}`
				: replaced.versionSuffix,
		};
	}

	function createModuleResolutionCache(host: ts.CompilerHost, options: ts.CompilerOptions) {
		return ts.createModuleResolutionCache(host.getCurrentDirectory(), host.getCanonicalFileName, options);
	}

	projectStateReleasers.set(proxy, isActiveProject => {
		for (const [key, state] of states) {
			if (key !== undefined && !isActiveProject(key)) {
				states.delete(key);
				droppedScripts.push(state.scripts);
			}
		}
	});

	return proxy;
}

/**
 * Drops the state kept for projects that the solution builder will not build again.
 * `isActiveProject` receives the canonical path of a project's config file.
 * The code generated for the files of a dropped project is disposed once the next program is created.
 */
export function releaseRemovedProjects(
	createProgram: object,
	isActiveProject: (configFilePath: string) => boolean,
) {
	projectStateReleasers.get(createProgram)?.(isActiveProject);
}

// Disposes the code generated for the scripts of a language that no program uses, as deleting the scripts from the
// language would, without keeping the language itself: nothing reads it anymore.
function disposeGeneratedCode(scripts: FileMap<SourceScript<string>>) {
	for (const { id, generated } of scripts.values()) {
		generated?.languagePlugin.disposeVirtualCode?.(id, generated.root);
	}
	scripts.clear();
}

// Snapshots are kept as long as the proxy, so they are created outside the scope of a program, with their text only.
function createSnapshot(text: string): ts.IScriptSnapshot {
	return {
		getChangeRange: () => undefined,
		getLength: () => text.length,
		getText: (start, end) => text.substring(start, end),
	};
}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) {
		console.error(message);
		throw new Error(message);
	}
}
