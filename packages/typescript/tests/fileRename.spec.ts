import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type * as TS from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { decorateLanguageServiceHost } from '../lib/node/decorateLanguageServiceHost';
import { createProxyLanguageService } from '../lib/node/proxyLanguageService';
import { createServiceScripts } from '../lib/node/serviceScripts';

const { devDependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const typescriptVersions = Object.keys(devDependencies).filter(name => /^typescript-\d+\.\d+$/.test(name));

const createLanguagePlugin = (ts: typeof import('typescript')): LanguagePlugin<string> => ({
	getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
	createVirtualCode: (_fileName, languageId, snapshot) =>
		languageId === 'vfile'
			? {
				id: 'main',
				languageId: 'typescript',
				snapshot,
				mappings: [{
					sourceOffsets: [0],
					generatedOffsets: [0],
					lengths: [snapshot.getLength()],
					data: {
						verification: true,
						navigation: true,
						semantic: true,
						structure: true,
						format: true,
						completion: true,
					},
				}],
			}
			: undefined,
	typescript: {
		extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
		getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
	},
});

// An editor asks for the edits of a file move after the file has moved (VS Code: onDidRenameFiles), and
// has opened the file at its new path. TypeScript then finds the importers of the old path through the
// locations their failed resolutions looked up.
describe.each(typescriptVersions)('getEditsForFileRename after the file has moved on %s', typescriptPackage => {
	const ts: typeof import('typescript') = require(typescriptPackage);
	const languagePlugin = createLanguagePlugin(ts);
	let root: string;

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	function moveAndGetEdits(target: string) {
		root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-file-rename-'))).replace(/\\/g, '/');
		fs.mkdirSync(`${root}/src/old`, { recursive: true });
		fs.mkdirSync(`${root}/src/new`, { recursive: true });
		const specifier = target.replace(/\.ts$/, '');
		fs.writeFileSync(
			`${root}/src/main.ts`,
			`import { value as a } from '@/old/${specifier}';\nimport { value as b } from './old/${specifier}';\nexport const c = a + b;\n`,
		);
		fs.writeFileSync(`${root}/src/old/${target}`, 'export const value = 1;\n');
		fs.renameSync(`${root}/src/old/${target}`, `${root}/src/new/${target}`);

		const compilerOptions: TS.CompilerOptions = {
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			baseUrl: root,
			paths: { '@/*': ['./src/*'] },
			noLib: true,
			types: [],
			// as tsserver sets for a project with plugin files
			allowNonTsExtensions: true,
		};
		const { getTargetScript, getServiceScript } = createServiceScripts(
			[languagePlugin],
			fileName =>
				fs.existsSync(fileName)
					? { id: fileName, snapshot: ts.ScriptSnapshot.fromString(fs.readFileSync(fileName, 'utf8')) }
					: undefined,
			true,
		);
		const rootFiles = [`${root}/src/main.ts`, `${root}/src/new/${target}`];
		const host: TS.LanguageServiceHost = {
			getCompilationSettings: () => compilerOptions,
			getScriptFileNames: () => rootFiles,
			getScriptVersion: () => '0',
			getScriptSnapshot: fileName =>
				fs.existsSync(fileName) ? ts.ScriptSnapshot.fromString(fs.readFileSync(fileName, 'utf8')) : undefined,
			getCurrentDirectory: () => root,
			getDefaultLibFileName: ts.getDefaultLibFilePath,
			fileExists: ts.sys.fileExists,
			readFile: ts.sys.readFile,
			realpath: ts.sys.realpath,
			directoryExists: ts.sys.directoryExists,
			getDirectories: ts.sys.getDirectories,
			useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
			// as tsserver's project does
			resolveModuleNameLiterals: (literals, containingFile, redirectedReference, options, containingSourceFile) =>
				literals.map(literal =>
					ts.resolveModuleName(
						literal.text,
						containingFile,
						options,
						ts.sys,
						undefined,
						redirectedReference,
						ts.getModeForUsageLocation(containingSourceFile, literal, options),
					)
				),
		};
		decorateLanguageServiceHost(ts, [languagePlugin], getTargetScript, host);
		const resolved = new Map<string, TS.ResolvedModuleWithFailedLookupLocations>();
		const resolveModuleNameLiterals = host.resolveModuleNameLiterals!;
		host.resolveModuleNameLiterals = (literals, ...rest) => {
			const results = resolveModuleNameLiterals(literals, ...rest);
			literals.forEach((literal, i) => resolved.set(literal.text, results[i]));
			return results;
		};
		const { proxy, initialize } = createProxyLanguageService(ts.createLanguageService(host));
		initialize(getServiceScript);

		const edits = proxy
			.getEditsForFileRename(`${root}/src/old/${target}`, `${root}/src/new/${target}`, {}, {})
			.flatMap(edit =>
				edit.textChanges.map(change => `${path.relative(root, edit.fileName).replace(/\\/g, '/')} ${change.newText}`)
			);

		// The paths each failed resolution tried that TypeScript alone would not have tried.
		const addedPaths = [...resolved].map(([specifier, result]) => {
			const tried: string[] = (result as any).failedLookupLocations;
			const triedByTypeScript: string[] =
				(ts.resolveModuleName(specifier, `${root}/src/main.ts`, compilerOptions, ts.sys) as any)
					.failedLookupLocations;
			expect(tried.slice(0, triedByTypeScript.length)).toEqual(triedByTypeScript);
			return {
				triedByTypeScript,
				added: tried.slice(triedByTypeScript.length),
			};
		});

		return { edits, addedPaths };
	}

	it('updates the imports of a moved TypeScript file, trying no other path', () => {
		const { edits, addedPaths } = moveAndGetEdits('util.ts');
		expect(edits).toEqual(['src/main.ts @/new/util', 'src/main.ts ./new/util']);
		expect(addedPaths.map(({ added }) => added)).toEqual([[], []]);
	});

	it('updates the imports of a moved plugin file', () => {
		const { edits, addedPaths } = moveAndGetEdits('Comp.vfile');
		expect(edits).toEqual(['src/main.ts @/new/Comp.vfile', 'src/main.ts ./new/Comp.vfile']);
		// The plugin file next to each `Comp.d.vfile.ts` that was tried, and nothing else.
		for (const { triedByTypeScript, added } of addedPaths) {
			expect(added).toEqual(
				triedByTypeScript
					.filter(fileName => fileName.endsWith('/Comp.d.vfile.ts'))
					.map(fileName => fileName.replace(/\.d\.vfile\.ts$/, '.vfile')),
			);
			expect(added).toContain(`${root}/src/old/Comp.vfile`);
		}
	});
});
