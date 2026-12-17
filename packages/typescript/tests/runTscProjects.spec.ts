import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it } from 'vitest';

// `runTsc` patches the code of tsc, so it is run against every TypeScript minor version it supports,
// each installed under an alias such as `typescript-5.0`.
const { devDependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const typescriptVersions = Object.keys(devDependencies).filter(name => /^typescript-\d+\.\d+$/.test(name));

// The language plugins of a project are created with the state kept for it, when its program is created.
// The runner then reports the project and how many states are still kept, by counting the objects each
// state holds that are left after a garbage collection. A WeakRef could not tell: a build runs in one job,
// and a WeakRef keeps its target until the job ends.
const runner = (typescriptPackage: string) => `
const fs = require('fs');
const path = require('path');
const v8 = require('v8');
const ts = require(${JSON.stringify(require.resolve(typescriptPackage))});
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});

class KeptByState {}
let created = 0;

const plugin = {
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
};

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, {
	extraSupportedExtensions: ['.vfile'],
	extraExtensionsToRemove: [],
}, (_ts, options) => {
	const project = path.basename(path.dirname(options.options.configFilePath));
	// Counting takes a full garbage collection, and before the first state there is nothing to count.
	const kept = created++ ? ', states kept: ' + v8.queryObjects(KeptByState, { format: 'count' }) : '';
	fs.writeSync(1, 'create ' + project + kept + '\\n');
	return {
		languagePlugins: [plugin],
		setup(language) {
			language.kept = new KeptByState();
		},
	};
});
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

const projects = ['a', 'b'];

describe.each(typescriptVersions)('runTsc with the projects of a solution on %s', typescriptPackage => {
	const roots: string[] = [];

	afterAll(() => {
		for (const root of roots) {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	function createSolution() {
		const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-projects-'))).replace(
			/\\/g,
			'/',
		);
		roots.push(root);
		fs.writeFileSync(`${root}/run.js`, runner(typescriptPackage));
		fs.writeFileSync(`${root}/lib.d.ts`, lib);
		fs.writeFileSync(
			`${root}/tsconfig.json`,
			JSON.stringify({ files: [], references: projects.map(project => ({ path: `./${project}` })) }),
		);
		for (const project of projects) {
			fs.mkdirSync(`${root}/${project}`);
			fs.writeFileSync(
				`${root}/${project}/tsconfig.json`,
				JSON.stringify({
					compilerOptions: { composite: true, noLib: true, types: [], outDir: 'out' },
					files: ['index.ts', 'comp.vfile', '../lib.d.ts'],
				}),
			);
			fs.writeFileSync(
				`${root}/${project}/index.ts`,
				`import { value } from './comp.vfile';\nexport const copy = value;\n`,
			);
			fs.writeFileSync(`${root}/${project}/comp.vfile`, `export const value: number = 1;\n`);
		}
		return root;
	}

	function args(root: string, ...extra: string[]) {
		// `v8.queryObjects` is experimental.
		return ['--disable-warning=ExperimentalWarning', `${root}/run.js`, '-b', root, ...extra, '--pretty', 'false'];
	}

	// A one-off build does not build a project again, so nothing of a finished project stays in memory
	// while the next ones are built.
	it('keeps no state of a project that is built', { timeout: 60_000 }, () => {
		const root = createSolution();
		const { stdout, stderr } = spawnSync(process.execPath, args(root), { cwd: root, encoding: 'utf8' });
		expect(stderr).toBe('');
		expect(stdout).toBe('create a\ncreate b, states kept: 0\n');
	});

	// #314: in watch mode the solution builder builds a project again after a change, with the state kept
	// for it.
	it('keeps the state of a project that is built again in watch mode', { timeout: 60_000 }, async () => {
		const root = createSolution();
		const stdout = await new Promise<string>((resolve, reject) => {
			const child = spawn(process.execPath, args(root, '-w'), { cwd: root });
			let stdout = '';
			let stderr = '';
			let builds = 0;
			let edits = 0;
			let editing: ReturnType<typeof setInterval> | undefined;
			const edit = () => fs.writeFileSync(`${root}/a/index.ts`, `export const copy = ${++edits};\n`);
			child.stdout.setEncoding('utf8').on('data', chunk => {
				stdout += chunk;
				const finished = stdout.match(/Watching for file changes/g)?.length ?? 0;
				if (finished > builds) {
					builds = finished;
					if (builds === 1) {
						// tsc reports the finished build just before it starts watching, and a file watcher may
						// miss a change made right away: the edit is repeated until a build follows.
						editing = setInterval(edit, 1000);
						setTimeout(edit, 200);
					}
					else {
						child.kill();
					}
				}
			});
			child.stderr.setEncoding('utf8').on('data', chunk => stderr += chunk);
			child.on('error', reject);
			child.on('exit', () => {
				clearInterval(editing);
				stderr ? reject(new Error(stderr)) : resolve(stdout);
			});
		});
		expect(stdout).toMatch(/File change detected/);
		expect(stdout.match(/^create .*$/gm)).toEqual(['create a', 'create b, states kept: 1']);
	});
});
