import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it } from 'vitest';

const validCode = 'export const value: number = 1;\n';
const invalidCode = `export const value: number = '1';\n`;

// `runTsc` patches the code of tsc, so it is run against every TypeScript minor version it supports,
// each installed under an alias such as `typescript-5.0`. A release whose code no longer matches a
// patch makes these tests fail.
const { devDependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const typescriptVersions = Object.keys(devDependencies).filter(name => /^typescript-\d+\.\d+$/.test(name));

// Runs tsc through runTsc with a plugin whose generated code and version come from the environment,
// as they would change after upgrading the language plugins or changing their options.
function createRunner(typescriptPackage: string) {
	return `
const ts = require(${JSON.stringify(require.resolve(typescriptPackage))});
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});

const generatedCode = process.env.GENERATED_CODE;

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, {
	extraSupportedExtensions: ['.vfile'],
	extraExtensionsToRemove: [],
	getLanguagePluginsVersion: () => process.env.LANGUAGE_PLUGINS_VERSION,
}, () => [{
	getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
	createVirtualCode: (_fileName, languageId) => languageId === 'vfile'
		? {
			id: 'main',
			languageId: 'typescript',
			snapshot: ts.ScriptSnapshot.fromString(generatedCode),
			mappings: [{
				sourceOffsets: [0],
				generatedOffsets: [0],
				lengths: [generatedCode.length],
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
}

describe.each(typescriptVersions)('runTsc with incremental build info on %s', typescriptPackage => {
	const roots: string[] = [];

	afterAll(() => {
		for (const root of roots) {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	function createProject() {
		const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-build-info-'))).replace(
			/\\/g,
			'/',
		);
		roots.push(root);
		fs.writeFileSync(`${root}/run.js`, createRunner(typescriptPackage));
		fs.writeFileSync(
			`${root}/tsconfig.json`,
			JSON.stringify({
				compilerOptions: { incremental: true, noEmit: true, noLib: true, types: [] },
				files: ['lib.d.ts', 'index.ts'],
			}),
		);
		fs.writeFileSync(
			`${root}/lib.d.ts`,
			[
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
				.join(''),
		);
		fs.writeFileSync(`${root}/index.ts`, `import './comp.vfile';\n`);
		// The plugin file never changes, only the code generated from it.
		fs.writeFileSync(`${root}/comp.vfile`, '// source text of the plugin file, long enough to map the code onto\n');
		return root;
	}

	function tsc(root: string, args: string[], generatedCode: string, languagePluginsVersion: string) {
		const { stdout, stderr } = spawnSync(process.execPath, [`${root}/run.js`, ...args, '--pretty', 'false'], {
			cwd: root,
			encoding: 'utf8',
			env: { ...process.env, GENERATED_CODE: generatedCode, LANGUAGE_PLUGINS_VERSION: languagePluginsVersion },
		});
		expect(stderr).toBe('');
		return [...stdout.matchAll(/^(\S+)\(\d+,\d+\): error (TS\d+)/gm)].map(match => `${match[1]} ${match[2]}`);
	}

	// The second run changes the generated code but not the plugins version, and still reports the
	// first run's result: the build info is reused while the plugins version stays the same.
	it('checks plugin files again only when the language plugins change', { timeout: 60_000 }, () => {
		const root = createProject();
		expect(tsc(root, ['-p', root], validCode, '1')).toEqual([]);
		expect(tsc(root, ['-p', root], invalidCode, '1')).toEqual([]);
		expect(tsc(root, ['-p', root], invalidCode, '2')).toEqual(['comp.vfile TS2322']);
		expect(tsc(root, ['-p', root], validCode, '3')).toEqual([]);
	});

	it('rebuilds a project in build mode only when the language plugins change', { timeout: 60_000 }, () => {
		const root = createProject();
		expect(tsc(root, ['-b', root], validCode, '1')).toEqual([]);
		expect(tsc(root, ['-b', root], invalidCode, '1')).toEqual([]);
		expect(tsc(root, ['-b', root], invalidCode, '2')).toEqual(['comp.vfile TS2322']);
		expect(tsc(root, ['-b', root], validCode, '3')).toEqual([]);
	});
});
