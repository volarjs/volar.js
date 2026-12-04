import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it } from 'vitest';

// `runTsc` patches the code of tsc, so it is run against every TypeScript minor version it supports,
// each installed under an alias such as `typescript-5.0`.
const { devDependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const typescriptVersions = Object.keys(devDependencies).filter(name => /^typescript-\d+\.\d+$/.test(name));

const runner = (typescriptPackage: string, extraExtensionsToRemove: string[]) => `
const ts = require(${JSON.stringify(require.resolve(typescriptPackage))});
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, {
	extraSupportedExtensions: ['.vfile'],
	extraExtensionsToRemove: ${JSON.stringify(extraExtensionsToRemove)},
}, () => [{
	getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
	createVirtualCode: (_fileName, languageId, snapshot) => languageId === 'vfile'
		? {
			id: 'main',
			languageId: 'typescript',
			snapshot,
			mappings: [{
				sourceOffsets: [0],
				generatedOffsets: [0],
				lengths: [snapshot.getLength()],
				data: { verification: true },
			}],
		}
		: undefined,
	typescript: {
		extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
		getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
	},
}]);
`;

const lib = [
	'Array<T>',
	'Boolean',
	'CallableFunction',
	'Function',
	'IArguments',
	'NewableFunction',
	'Number',
	'Object',
	'RegExp',
	'String',
]
	.map(name => `interface ${name} {}\n`)
	.join('');

// tsc must include and check the files of a plugin extension. An extension kept on emit is a file kind
// TypeScript does not know, so TypeScript must not take it for a TypeScript extension where it decides
// something from the extension of a path; an extension stripped on emit is emitted like `.ts` and is
// treated like it.
describe.each(typescriptVersions)('runTsc with a plugin extension on %s', typescriptPackage => {
	const [major, minor] = typescriptPackage.slice('typescript-'.length).split('.').map(Number);
	const roots: string[] = [];

	afterAll(() => {
		for (const root of roots) {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	function tsc(compilerOptions: object, files: Record<string, string>, extraExtensionsToRemove: string[] = []) {
		const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-extensions-'))).replace(
			/\\/g,
			'/',
		);
		roots.push(root);
		fs.writeFileSync(`${root}/run.js`, runner(typescriptPackage, extraExtensionsToRemove));
		fs.writeFileSync(
			`${root}/tsconfig.json`,
			JSON.stringify({
				compilerOptions: { noEmit: true, noLib: true, types: [], ...compilerOptions },
				include: ['**/*.ts', '**/*.vfile'],
			}),
		);
		fs.writeFileSync(`${root}/lib.d.ts`, lib);
		for (const [fileName, text] of Object.entries(files)) {
			fs.writeFileSync(`${root}/${fileName}`, text);
		}
		const { stdout, stderr } = spawnSync(process.execPath, [`${root}/run.js`, '-p', root, '--pretty', 'false'], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(stderr).toBe('');
		const errors = [...stdout.matchAll(/^(\S+)\(\d+,\d+\): error (TS\d+)/gm)].map(match => `${match[1]} ${match[2]}`);
		return { root, errors };
	}

	const rewriteOptions = { module: 'esnext', moduleResolution: 'bundler', rewriteRelativeImportExtensions: true };
	const importingFiles = {
		'index.ts': `import { value } from './comp.vfile';\nexport const copy: number = value;\n`,
		'comp.vfile': `export const value: number = 1;\n`,
	};

	// #5957 of vuejs/language-tools: a plugin file kept on emit stays the module imported at runtime,
	// so TypeScript neither rewrites `./comp.vfile` nor reports it as unsafe to rewrite (TS2876).
	it.skipIf(major === 5 && minor < 7)(
		'keeps a relative import of a plugin file kept on emit',
		{ timeout: 60_000 },
		() => {
			const { root, errors } = tsc({ ...rewriteOptions, noEmit: false, outDir: 'out' }, importingFiles);
			expect(errors).toEqual([]);
			expect(fs.readFileSync(`${root}/out/index.js`, 'utf8')).toContain(`from './comp.vfile';`);
		},
	);

	// A plugin file stripped on emit becomes `comp.js`, so its import is rewritten like one of a `.ts` file.
	it.skipIf(major === 5 && minor < 7)(
		'rewrites a relative import of a plugin file stripped on emit',
		{ timeout: 60_000 },
		() => {
			const { root } = tsc({ ...rewriteOptions, noEmit: false, outDir: 'out' }, importingFiles, ['.vfile']);
			expect(fs.readFileSync(`${root}/out/comp.js`, 'utf8')).toContain('value');
			expect(fs.readFileSync(`${root}/out/index.js`, 'utf8')).toContain(`from "./comp.js";`);
		},
	);

	// A plugin file and a TypeScript file with the same base name are both root files: the plugin
	// extension is not ranked against `.ts` the way `.js` is.
	it('includes a TypeScript file beside a plugin file with the same base name', { timeout: 60_000 }, () => {
		const { errors } = tsc({}, {
			'comp.ts': `export const value: number = '1';\n`,
			'comp.vfile': `export const value: number = '1';\n`,
		});
		expect(errors.sort()).toEqual(['comp.ts TS2322', 'comp.vfile TS2322']);
	});
});
