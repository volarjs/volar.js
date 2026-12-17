import type { LanguagePlugin } from '@volar/language-core';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { proxyCreateProgram, releaseRemovedProjects } from '../lib/node/proxyCreateProgram';

const plugin: LanguagePlugin<string> = {
	getLanguageId: () => undefined,
	typescript: {
		extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
		getServiceScript: () => undefined,
	},
};

describe('proxyCreateProgram state per project', () => {
	let root: string;
	let host: ts.CompilerHost;

	beforeAll(() => {
		root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-projects-'))).replace(/\\/g, '/');
		for (const project of ['a', 'b']) {
			fs.mkdirSync(`${root}/${project}`);
			fs.writeFileSync(`${root}/${project}/index.ts`, `import './late';\nexport {};\n`);
		}
		host = ts.createCompilerHost({});
	});

	afterAll(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	function setup() {
		const create = vi.fn(() => [plugin]);
		const createProgram = proxyCreateProgram(ts, ts.createProgram, create);
		// Like the solution builder, reuse the parsed options of each project.
		const projectOptions = new Map<string | undefined, ts.CompilerOptions>();
		const build = (project: string | undefined, rootNames = [`${root}/${project ?? 'a'}/index.ts`]) => {
			if (!projectOptions.has(project)) {
				projectOptions.set(project, {
					noLib: true,
					types: [],
					...project ? { configFilePath: `${root}/${project}/tsconfig.json` } : {},
				});
			}
			return createProgram({ rootNames, options: projectOptions.get(project)!, host });
		};
		return { create, createProgram, build };
	}

	it('keeps the state of each project while a solution builder alternates between them', () => {
		const { create, build } = setup();
		build('a');
		build('b');
		build('a');
		build('b');
		expect(create).toHaveBeenCalledTimes(2);
	});

	it('releases the state of projects that are no longer built', () => {
		const { create, createProgram, build } = setup();
		build('a');
		build('b');
		const activeProject = host.getCanonicalFileName(`${root}/b/tsconfig.json`);
		releaseRemovedProjects(createProgram, configFilePath => configFilePath === activeProject);
		build('b');
		expect(create).toHaveBeenCalledTimes(2);
		build('a');
		expect(create).toHaveBeenCalledTimes(3);
	});

	// The state of a project outlives the programs built with it. A program it kept reachable would stay
	// in memory with its type checker: in `tsc -b`, the program of every project built before.
	it('does not keep a program reachable once the next project is built', () => {
		fs.writeFileSync(
			`${root}/run.js`,
			`
const ts = require(${JSON.stringify(require.resolve('typescript'))});
const { proxyCreateProgram } = require(${JSON.stringify(require.resolve('../lib/node/proxyCreateProgram'))});

const createProgram = proxyCreateProgram(ts, ts.createProgram, () => [{
	getLanguageId: () => undefined,
	typescript: {
		extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
		getServiceScript: () => undefined,
	},
}]);
const host = ts.createCompilerHost({});
const build = project => {
	const program = createProgram({
		rootNames: [${JSON.stringify(root)} + '/' + project + '/index.ts'],
		options: { noLib: true, types: [], configFilePath: ${JSON.stringify(root)} + '/' + project + '/tsconfig.json' },
		host,
	});
	program.getSemanticDiagnostics();
	return program;
};
const finished = new WeakRef(build('a'));
build('b');
// A WeakRef keeps its target until the job that created it ends.
setTimeout(() => {
	gc();
	process.stdout.write(finished.deref() ? 'reachable' : 'collected');
});
`,
		);
		const { stdout, stderr } = spawnSync(process.execPath, ['--expose-gc', `${root}/run.js`], { encoding: 'utf8' });
		expect(stderr).toBe('');
		expect(stdout).toBe('collected');
	});

	// In `tsc -b`, the projects of a solution often have files of their own. The source files of a project that is
	// built, with the code generated for its plugin files, would stay in memory while the next projects are built.
	it('does not keep the source files of a project reachable once the next project is built', () => {
		for (const project of ['a', 'b']) {
			fs.mkdirSync(`${root}/own-files/${project}`, { recursive: true });
			fs.writeFileSync(
				`${root}/own-files/${project}/index.ts`,
				`import { value } from './comp.vfile';\nexport const copy = value;\n`,
			);
			fs.writeFileSync(`${root}/own-files/${project}/comp.vfile`, `export const value: number = 1;\n`);
		}
		fs.writeFileSync(
			`${root}/own-files/run.js`,
			`
const path = require('path');
const ts = require(${JSON.stringify(require.resolve('typescript'))});
const { proxyCreateProgram } = require(${JSON.stringify(require.resolve('../lib/node/proxyCreateProgram'))});

const dir = ${JSON.stringify(`${root}/own-files`)};
const createProgram = proxyCreateProgram(ts, ts.createProgram, () => [{
	getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
	createVirtualCode: (_fileName, languageId, snapshot) => languageId === 'vfile'
		? { id: 'main', languageId: 'typescript', snapshot, mappings: [] }
		: undefined,
	typescript: {
		extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
		getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
	},
}]);
const host = ts.createCompilerHost({});
const build = project => {
	const program = createProgram({
		rootNames: [dir + '/' + project + '/index.ts'],
		options: { noLib: true, types: [], configFilePath: dir + '/' + project + '/tsconfig.json' },
		host,
	});
	program.getSemanticDiagnostics();
	return program;
};
const sourceFiles = build('a').getSourceFiles().map(file => new WeakRef(file));
build('b');
// A WeakRef keeps its target until the job that created it ends.
setTimeout(() => {
	gc();
	const kept = sourceFiles.map(ref => ref.deref()).filter(file => file).map(file => path.basename(file.fileName));
	process.stdout.write(sourceFiles.length + ' source files, kept: ' + (kept.join(', ') || 'none'));
});
`,
		);
		const { stdout, stderr } = spawnSync(process.execPath, ['--expose-gc', `${root}/own-files/run.js`], {
			encoding: 'utf8',
		});
		expect(stderr).toBe('');
		expect(stdout).toBe('2 source files, kept: none');
	});

	it('shares one state between programs without a config file', () => {
		const { create, build } = setup();
		build(undefined, [`${root}/a/index.ts`]);
		build(undefined, [`${root}/b/index.ts`]);
		build(undefined, [`${root}/a/index.ts`]);
		expect(create).toHaveBeenCalledTimes(3);
	});

	it('does not keep module resolutions across a change of the root files', () => {
		const { build } = setup();
		const late = `${root}/a/late.ts`;
		try {
			expect(build('a').getSourceFile(late)).toBeUndefined();
			build('b');
			fs.writeFileSync(late, 'export {};\n');
			build('b', [`${root}/b/index.ts`, late]);
			expect(build('a').getSourceFile(late)).toBeDefined();
		}
		finally {
			fs.rmSync(late, { force: true });
		}
	});
});
