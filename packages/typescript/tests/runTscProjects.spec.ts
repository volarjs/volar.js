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

// Each state gets a language plugin of its own, named after its project and the order in which the states were created.
// The runner reports when a plugin creates and disposes the code of a plugin file, and when that code is read after it
// was disposed: a program reads it when it is created, and maps through it when it reports and emits.
const disposeRunner = (typescriptPackage: string) => `
const fs = require('fs');
const path = require('path');
const ts = require(${JSON.stringify(require.resolve(typescriptPackage))});
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});

const log = line => fs.writeSync(1, line + '\\n');
let states = 0;

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, {
	extraSupportedExtensions: ['.vfile'],
	extraExtensionsToRemove: [],
}, (_ts, options) => {
	const language = path.basename(path.dirname(options.options.configFilePath)) + ++states;
	const disposed = new WeakSet();
	return [{
		getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
		createVirtualCode: (_fileName, languageId, snapshot) => {
			if (languageId !== 'vfile') {
				return;
			}
			log('create ' + language);
			const mappings = [{
				sourceOffsets: [0],
				generatedOffsets: [0],
				lengths: [snapshot.getLength()],
				data: { verification: true },
			}];
			const read = value => {
				if (disposed.has(code)) {
					log('read after dispose ' + language);
				}
				return value;
			};
			const code = {
				id: 'main',
				languageId: 'typescript',
				get snapshot() {
					return read(snapshot);
				},
				get mappings() {
					return read(mappings);
				},
			};
			return code;
		},
		disposeVirtualCode: (_fileName, code) => {
			disposed.add(code);
			log('dispose ' + language);
		},
		typescript: {
			extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
			getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
		},
	}];
});
`;

// What the dispose runner and tsc report, in order. tsc ends its lines with the new line of the system.
const events = (stdout: string) =>
	stdout.split(/\r?\n/).filter(line => /^(create|dispose|read after dispose) |: error TS/.test(line));

const typeError = (project: string) =>
	`${project}/comp.vfile(1,14): error TS2322: Type 'string' is not assignable to type 'number'.`;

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

	function createSolution(names = projects) {
		const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-projects-'))).replace(
			/\\/g,
			'/',
		);
		roots.push(root);
		fs.writeFileSync(`${root}/run.js`, runner(typescriptPackage));
		fs.writeFileSync(`${root}/lib.d.ts`, lib);
		fs.writeFileSync(
			`${root}/tsconfig.json`,
			JSON.stringify({ files: [], references: names.map(project => ({ path: `./${project}` })) }),
		);
		for (const project of names) {
			fs.mkdirSync(`${root}/${project}`);
			fs.writeFileSync(`${root}/${project}/tsconfig.json`, projectConfig());
			fs.writeFileSync(
				`${root}/${project}/index.ts`,
				`import { value } from './comp.vfile';\nexport const copy = value;\n`,
			);
			fs.writeFileSync(`${root}/${project}/comp.vfile`, `export const value: number = 1;\n`);
		}
		return root;
	}

	function projectConfig(compilerOptions = {}) {
		return JSON.stringify({
			compilerOptions: { composite: true, noLib: true, types: [], outDir: 'out', ...compilerOptions },
			files: ['index.ts', 'comp.vfile', '../lib.d.ts'],
		});
	}

	// A solution built by the dispose runner, of which every plugin file has a type error: a program reports it through
	// the code of the plugin file.
	function createSolutionWithErrors(names: string[]) {
		const root = createSolution(names);
		fs.writeFileSync(`${root}/run.js`, disposeRunner(typescriptPackage));
		for (const project of names) {
			fs.writeFileSync(`${root}/${project}/comp.vfile`, `export const value: number = '${project}';\n`);
		}
		return root;
	}

	function args(root: string, ...extra: string[]) {
		// `v8.queryObjects` is experimental.
		return ['--disable-warning=ExperimentalWarning', `${root}/run.js`, '-b', root, ...extra, '--pretty', 'false'];
	}

	// Builds in watch mode, and makes the edit after the first build until a build follows. Returns what was printed
	// until that build finished.
	function buildAgainInWatchMode(root: string, edit: () => void) {
		return new Promise<string>((resolve, reject) => {
			const child = spawn(process.execPath, args(root, '-w'), { cwd: root });
			let stdout = '';
			let stderr = '';
			let builds = 0;
			let editing: ReturnType<typeof setInterval> | undefined;
			child.stdout.setEncoding('utf8').on('data', chunk => {
				stdout += chunk;
				if (/File change detected/.test(stdout)) {
					clearInterval(editing);
				}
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
		let edits = 0;
		const stdout = await buildAgainInWatchMode(
			root,
			() => fs.writeFileSync(`${root}/a/index.ts`, `export const copy = ${++edits};\n`),
		);
		expect(stdout).toMatch(/File change detected/);
		expect(stdout.match(/^create .*$/gm)).toEqual(['create a', 'create b, states kept: 1']);
	});

	// A project that a one-off build has built is not built again, but its program reports and emits through the code
	// of its language until the build goes on to the next project. A plugin may share that code with the language of
	// the next project, which takes it over when its program is created; only then is the code disposed.
	it('disposes the code of a built project once the program of the next one is created', { timeout: 60_000 }, () => {
		const root = createSolutionWithErrors(['a', 'b', 'c']);
		const { stdout, stderr } = spawnSync(process.execPath, args(root), { cwd: root, encoding: 'utf8' });
		expect(stderr).toBe('');
		expect(events(stdout)).toEqual([
			'create a1',
			typeError('a'),
			'create b2',
			'dispose a1',
			typeError('b'),
			'create c3',
			'dispose b2',
			typeError('c'),
		]);
	});

	// In watch mode a project keeps its language while it is built again, until its config file changes and it is
	// built with a new one. The program built before still uses the old language until the new program is created.
	it(
		'disposes the code of a project whose config file changed once its new program is created in watch mode',
		{ timeout: 60_000 },
		async () => {
			const root = createSolutionWithErrors(['a', 'b']);
			const stdout = await buildAgainInWatchMode(
				root,
				() => fs.writeFileSync(`${root}/a/tsconfig.json`, projectConfig({ strict: true })),
			);
			// After a build, the errors of every project are reported again.
			expect(events(stdout)).toEqual([
				'create a1',
				typeError('a'),
				'create b2',
				typeError('b'),
				'create a3',
				'dispose a1',
				typeError('a'),
				typeError('b'),
			]);
		},
	);
});
