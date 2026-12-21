import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import { Module } from 'module';
import * as path from 'path';
import type * as ts from 'typescript';
import type { SetupContext } from '../node/serviceScripts';

export let getLanguagePlugins: (
	ts: typeof import('typescript'),
	options: ts.CreateProgramOptions,
) => LanguagePlugin<string>[] | {
	languagePlugins: LanguagePlugin<string>[];
	setup?(context: SetupContext): void;
} = () => [];

export let getLanguagePluginsVersion:
	| ((ts: typeof import('typescript'), options: ts.CompilerOptions) => string | undefined)
	| undefined;

export function runTsc(
	tscPath: string,
	options: string[] | {
		extraSupportedExtensions: string[];
		extraExtensionsToRemove: string[];
		/**
		 * Identifies the language plugins and the options they use for a project. Build info records it
		 * next to the TypeScript version, so an incremental build discards build info written with other
		 * plugins as it does after a TypeScript upgrade.
		 */
		getLanguagePluginsVersion?(ts: typeof import('typescript'), options: ts.CompilerOptions): string | undefined;
	},
	_getLanguagePlugins: typeof getLanguagePlugins,
	typescriptObject?: string,
) {
	getLanguagePlugins = _getLanguagePlugins;

	let extraSupportedExtensions: string[];
	let extraExtensionsToRemove: string[];

	if (Array.isArray(options)) {
		extraSupportedExtensions = options;
		extraExtensionsToRemove = [];
		getLanguagePluginsVersion = undefined;
	}
	else {
		extraSupportedExtensions = options.extraSupportedExtensions;
		extraExtensionsToRemove = options.extraExtensionsToRemove;
		getLanguagePluginsVersion = options.getLanguagePluginsVersion;
	}

	const proxyApiPath = require.resolve('../node/proxyCreateProgram');

	// Mirror the TS v5.7+ tsc shim behavior: enable the V8/JSC bytecode cache
	// so the (huge) transformed tsc source is compiled once and reused on
	// subsequent invocations. Supported by Node 22+; no-op on Bun.
	try {
		Module.enableCompileCache?.();
	}
	catch {}

	// Detect the tsc shim used in TypeScript v5.7+: a tiny preamble that
	// re-exports the actual compiler from a sibling file. Resolve through it
	// up front so transformTscContent operates on the real source.
	const shimRegex = /module\.exports\s*=\s*require\(["'](?<path>\.\/\w+\.js)["']\)/;
	let compilePath = tscPath;
	let tsc = fs.readFileSync(tscPath, 'utf8');
	const shimMatch = shimRegex.exec(tsc);
	if (shimMatch?.groups?.path) {
		compilePath = path.join(path.dirname(tscPath), shimMatch.groups.path);
		tsc = fs.readFileSync(compilePath, 'utf8');
	}

	let transformed = transformTscContent(
		tsc,
		proxyApiPath,
		extraSupportedExtensions,
		extraExtensionsToRemove,
		__filename,
		typescriptObject,
	);
	// Strip UTF-8 BOM — Node's Module._extensions['.js'] does this before
	// compiling; we bypass that wrapper so we replicate it here.
	if (transformed.charCodeAt(0) === 0xFEFF) {
		transformed = transformed.slice(1);
	}

	// Avoid monkey-patching `fs.readFileSync` to inject the transformed source:
	// Bun's module loader does not read source through the JS `fs` API, so the
	// patch is silently ignored. Compile the transformed source directly via
	// the (private but widely-used) Module#_compile, which is honored by both
	// Node and Bun. See https://github.com/oven-sh/bun/issues/4754.
	const m = new Module(compilePath);
	m.filename = compilePath;
	m.paths = (Module as any)._nodeModulePaths(path.dirname(compilePath));
	(m as any)._compile(transformed, compilePath);
}

/**
 * Replaces the code of typescript to add support for additional extensions and language plugins.
 *
 * @param tsc - The original code of typescript.
 * @param proxyApiPath - The path to the proxy API.
 * @param extraSupportedExtensions - An array of additional supported extensions.
 * @param extraExtensionsToRemove - An array of extensions to remove.
 * @param getLanguagePluginsFile - The file to get language plugins from.
 * @param typescriptObject - The object to use as typescript.
 * @returns The modified typescript code.
 */
export function transformTscContent(
	tsc: string,
	proxyApiPath: string,
	extraSupportedExtensions: string[],
	extraExtensionsToRemove: string[],
	getLanguagePluginsFile = __filename,
	typescriptObject = `new Proxy({}, { get(_target, p, _receiver) { return eval(p); } } )`,
) {
	const neededPatchExtenstions = extraSupportedExtensions.filter(ext => !extraExtensionsToRemove.includes(ext));
	const strippedExtensions = extraSupportedExtensions.filter(ext => extraExtensionsToRemove.includes(ext));

	// An extension stripped on emit (basename.xxx -> basename.js) is emitted like a TypeScript file, so
	// TypeScript treats it as one: for example, `rewriteRelativeImportExtensions` rewrites an import of
	// `./basename.xxx` to `./basename.js`.
	if (strippedExtensions.length) {
		const extsText = strippedExtensions.map(ext => `"${ext}"`).join(', ');
		tsc = replace(
			tsc,
			/supportedTSExtensions = .*(?=;)/,
			s => s + `.map((group, i) => i === 0 ? group.splice(0, 0, ${extsText}) && group : group)`,
		);
		tsc = replace(
			tsc,
			/supportedJSExtensions = .*(?=;)/,
			s => s + `.map((group, i) => i === 0 ? group.splice(0, 0, ${extsText}) && group : group)`,
		);
		tsc = replace(
			tsc,
			/allSupportedExtensions = .*(?=;)/,
			s => s + `.map((group, i) => i === 0 ? group.splice(0, 0, ${extsText}) && group : group)`,
		);
	}
	// An extension kept on emit (basename.xxx -> basename.xxx.d.ts) is not a TypeScript or JavaScript
	// extension: the file itself stays the module that is imported at runtime, so an import of it is not
	// rewritten. It is only accepted as input, the way a language service host does through
	// `extraFileExtensions`; tsc passes none, so it is added where supported extensions are computed
	// (root files, `include` matching, watching).
	if (neededPatchExtenstions.length) {
		const extsText = neededPatchExtenstions
			.map(ext => `{ extension: "${ext}", isMixedContent: true, scriptKind: 7 /* ScriptKind.Deferred */ }`)
			.join(', ');
		tsc = replace(
			tsc,
			/function getSupportedExtensions\(options, extraFileExtensions\) {/,
			s =>
				`function getSupportedExtensions(options, extraFileExtensions) {
			return _getSupportedExtensions(options, [...(extraFileExtensions || []), ${extsText}]);
			}\n` + s.replace('getSupportedExtensions', '_getSupportedExtensions'),
		);
	}
	// Use to emit basename.xxx to basename.d.ts instead of basename.xxx.d.ts
	if (extraExtensionsToRemove.length) {
		const extsText = extraExtensionsToRemove.map(ext => `"${ext}"`).join(', ');
		tsc = replace(tsc, /extensionsToRemove = .*(?=;)/, s => s + `.concat([${extsText}])`);
		// These extensions are stripped on emit, so (like .ts -> .js) the JS file
		// they produce ends in .js. Teach tryGetJSExtensionForFile that mapping,
		// otherwise build mode (tsc -b) declaration emit calls getJSExtensionForFile
		// and Debug.fail()s with "Extension .xxx is unsupported" when it computes a
		// module specifier to one of these files with a "js" ending preference.
		tsc = replace(
			tsc,
			/function tryGetJSExtensionForFile\(/,
			s =>
				`function tryGetJSExtensionForFile(fileName, options) {
			return [${extsText}].some(ext => fileName.endsWith(ext))
				? ".js"
				: _tryGetJSExtensionForFile(fileName, options)
			}\n` + s.replace('tryGetJSExtensionForFile', '_tryGetJSExtensionForFile'),
		);
	}
	// Support for basename.xxx to basename.xxx.d.ts
	if (neededPatchExtenstions.length) {
		const extsText = neededPatchExtenstions.map(ext => `"${ext}"`).join(', ');
		tsc = replace(tsc, /function changeExtension\(/, s =>
			`function changeExtension(path, newExtension) {
			return [${extsText}].some(ext => path.endsWith(ext))
				? path + newExtension
				: _changeExtension(path, newExtension)
			}\n` + s.replace('changeExtension', '_changeExtension'));
	}

	// proxy createProgram
	tsc = replace(
		tsc,
		/function createProgram\(.+\) {/,
		s =>
			`var createProgram = require(${JSON.stringify(proxyApiPath)}).proxyCreateProgram(`
			+ [
				typescriptObject,
				`_createProgram`,
				`require(${JSON.stringify(getLanguagePluginsFile)}).getLanguagePlugins`,
			].join(', ')
			+ `);\n`
			+ s.replace('createProgram', '_createProgram'),
	);

	// The state of a project is kept as long as the solution builder keeps a builder program to build the
	// project again: in watch mode one for each project of the build order, in a one-off build none. So the
	// state is released where the solution builder prunes and sets its builder programs, and a one-off build
	// releases it once it has created the project's program. A place that no longer matches throws: skipping
	// it would keep the state of every project a one-off build has built until the build ends.
	const releaseProjectStates = `\nrequire(${
		JSON.stringify(proxyApiPath)
	}).releaseRemovedProjects?.(createProgram, configFilePath => state.builderPrograms.has(configFilePath));`;
	tsc = replace(
		tsc,
		/mutateMapSkippingNewValues\(state\.builderPrograms, currentProjects, noopOnDelete\);/,
		s => s + releaseProjectStates,
	);
	tsc = replace(tsc, /state\.builderPrograms\.set\(projectPath, program\);\s*\}/, s => s + releaseProjectStates);

	// Record the version of the language plugins next to the TypeScript version, where build info is
	// written and where its version is compared, so that build info written with other language plugins
	// or options is discarded as after a TypeScript upgrade. Like the patches above, a place that no
	// longer matches throws: skipping it would bring back stale results without anyone noticing.
	tsc = replace(
		tsc,
		/\bconst buildInfo = host\.getBuildInfo\(\w*\) \|\|[^;]*;/,
		s => s + `\nbuildInfo.version = getVersionWithLanguagePlugins(compilerOptions);`,
	);
	tsc = replace(
		tsc,
		/function readBuilderProgram\(compilerOptions, host\) \{(?:(?!\nfunction )[^])*?buildInfo\.version !== version\b/,
		s => s.replace(/version$/, 'getVersionWithLanguagePlugins(compilerOptions)'),
	);
	tsc = replace(
		tsc,
		/function getUpToDateStatusWorker\(state, project, resolvedPath\) \{(?:(?!\nfunction )[^])*?buildInfo\.version !== version\b/,
		s => s.replace(/version$/, 'getVersionWithLanguagePlugins(project.options)'),
	);
	tsc += `\nfunction getVersionWithLanguagePlugins(options) {
	const languagePluginsVersion = require(${
		JSON.stringify(getLanguagePluginsFile)
	}).getLanguagePluginsVersion?.(${typescriptObject}, options);
	return languagePluginsVersion ? version + "+" + languagePluginsVersion : version;
}\n`;

	return tsc;
}

function replace(text: string, search: string | RegExp, replace: (substring: string) => string) {
	const before = text;
	text = text.replace(search, replace);
	const after = text;
	if (after === before) {
		throw new Error('Failed to replace: ' + search);
	}
	return after;
}
