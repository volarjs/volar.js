import type { LanguagePlugin, VirtualCode } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAsyncLanguageServicePlugin } from '../lib/quickstart/createAsyncLanguageServicePlugin';
import { createLanguageServicePlugin } from '../lib/quickstart/createLanguageServicePlugin';
import type { createPluginCallbackReturnValue } from '../lib/quickstart/languageServicePluginCommon';

interface VfileOptions {
	exportName: string;
	// `promise`: for the async plugins, the promise their callback returns rejects.
	throwIn?: 'callback' | 'promise' | 'setup';
	// For the async plugins: how long their callback takes, in milliseconds.
	delay?: number;
}

// How many times a `.vfile` was generated.
let generations = 0;

function readOptions(ts: typeof import('typescript'), info: ts.server.PluginCreateInfo): VfileOptions {
	// An inferred project has no tsconfig.json.
	return ts.readConfigFile(info.project.getProjectName(), ts.sys.readFile).config?.vfileOptions
		?? { exportName: 'foo' };
}

// The generated code of a `.vfile` depends on the project: it exports one constant, named by
// `vfileOptions.exportName` in the project's tsconfig.json, followed by the text of the file.
function createVfileCode(ts: typeof import('typescript'), exportName: string, snapshot: ts.IScriptSnapshot) {
	const header = `export const ${exportName} = 1;\n`;
	const text = snapshot.getText(0, snapshot.getLength());
	return {
		id: 'main',
		languageId: 'typescript',
		snapshot: ts.ScriptSnapshot.fromString(header + text),
		mappings: [{
			sourceOffsets: [0],
			generatedOffsets: [header.length],
			lengths: [text.length],
			data: { verification: true },
		}],
	} satisfies VirtualCode;
}

function createVfileLanguagePlugin(
	ts: typeof import('typescript'),
	plugin: Pick<LanguagePlugin<string>, 'createVirtualCode' | 'updateVirtualCode' | 'disposeVirtualCode'>,
): LanguagePlugin<string> {
	return {
		getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
		...plugin,
		typescript: {
			extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
			getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
		},
	};
}

// Like a real plugin, the callback also wraps the language service it is given, and wraps it
// again in `setup`; each wrapper adds a compiler options diagnostic that names the export.
function createPluginResult(
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
): createPluginCallbackReturnValue {
	const { exportName, throwIn } = readOptions(ts, info);
	if (throwIn === 'callback') {
		throw new Error('The callback failed.');
	}
	info.languageService = addMarker(info.languageService, `vfile-plugin before the proxy: ${exportName}`);
	return {
		languagePlugins: [createVfileLanguagePlugin(ts, {
			createVirtualCode: (_fileName, languageId, snapshot) => {
				if (languageId === 'vfile') {
					generations++;
					return createVfileCode(ts, exportName, snapshot);
				}
			},
		})],
		setup: () => {
			if (throwIn === 'setup') {
				throw new Error('The setup failed.');
			}
			info.languageService = addMarker(info.languageService, `vfile-plugin after the proxy: ${exportName}`);
			// Like Glint, resolves some imports itself around the resolution of the host, which it
			// finds decorated: `./alias.vfile` is `./comp.vfile`.
			const resolveModuleNameLiterals = info.languageServiceHost.resolveModuleNameLiterals!.bind(
				info.languageServiceHost,
			);
			info.languageServiceHost.resolveModuleNameLiterals = (moduleLiterals, containingFile, ...rest) =>
				resolveModuleNameLiterals(moduleLiterals, containingFile, ...rest).map((resolved, i) =>
					moduleLiterals[i].text === './alias.vfile'
						? {
							resolvedModule: {
								resolvedFileName: `${path.posix.dirname(containingFile)}/comp.vfile`,
								extension: ts.Extension.Ts,
								isExternalLibraryImport: false,
							},
						}
						: resolved
				);
		},
	};
}

// Like Vue's language plugin, shares the code of a file between the languages whose options are
// the same, and counts the languages that use it: a language stops using it when it disposes it,
// and the code is dropped once no language uses it.
const registries = new Map<string, Map<string, { code: VirtualCode; users: number }>>();

function createRegistryPluginResult(
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
): createPluginCallbackReturnValue {
	const { exportName, throwIn } = readOptions(ts, info);
	const registry = registries.get(exportName) ?? new Map<string, { code: VirtualCode; users: number }>();
	registries.set(exportName, registry);
	return {
		languagePlugins: [createVfileLanguagePlugin(ts, {
			createVirtualCode: (fileName, languageId, snapshot) => {
				if (languageId !== 'vfile') {
					return;
				}
				const shared = registry.get(fileName);
				if (shared) {
					shared.users++;
					return Object.assign(shared.code, createVfileCode(ts, exportName, snapshot));
				}
				const code = createVfileCode(ts, exportName, snapshot);
				registry.set(fileName, { code, users: 1 });
				return code;
			},
			updateVirtualCode: (_fileName, code, snapshot) => Object.assign(code, createVfileCode(ts, exportName, snapshot)),
			disposeVirtualCode: (fileName, code) => {
				const shared = registry.get(fileName);
				if (shared?.code === code && --shared.users === 0) {
					registry.delete(fileName);
				}
			},
		})],
		setup: language => {
			if (throwIn === 'setup') {
				// It read a file of the language before it failed.
				language.scripts.get(`${path.posix.dirname(info.project.getProjectName())}/comp.vfile`);
				throw new Error('The setup failed.');
			}
		},
	};
}

// Its callback returns a promise, which takes `delay` to resolve, or rejects.
function createAsyncPluginResult(
	createPluginResult: (
		ts: typeof import('typescript'),
		info: ts.server.PluginCreateInfo,
	) => createPluginCallbackReturnValue,
) {
	return (ts: typeof import('typescript'), info: ts.server.PluginCreateInfo) => {
		const { delay, throwIn } = readOptions(ts, info);
		const result = createPluginResult(ts, info);
		return new Promise<createPluginCallbackReturnValue>((resolve, reject) => {
			const settle = () => throwIn === 'promise' ? reject(new Error('The callback failed.')) : resolve(result);
			if (delay) {
				setTimeout(settle, delay);
			}
			else {
				settle();
			}
		});
	};
}

function addMarker(languageService: ts.LanguageService, marker: string): ts.LanguageService {
	return new Proxy(languageService, {
		get: (target, p, receiver) =>
			p === 'getCompilerOptionsDiagnostics'
				? () => [...target.getCompilerOptionsDiagnostics(), createMarker(marker)]
				: Reflect.get(target, p, receiver),
	});
}

function createMarker(messageText: string): ts.Diagnostic {
	return {
		category: ts.DiagnosticCategory.Message,
		code: 0,
		file: undefined,
		start: undefined,
		length: undefined,
		messageText,
	};
}

const plugins: Record<string, ts.server.PluginModuleFactory> = {
	'vfile-plugin': createLanguageServicePlugin(createPluginResult),
	'vfile-plugin-async': createAsyncLanguageServicePlugin(
		['.vfile'],
		ts.ScriptKind.TS,
		createAsyncPluginResult(createPluginResult),
	),
	'registry-plugin': createLanguageServicePlugin(createRegistryPluginResult),
	'registry-plugin-async': createAsyncLanguageServicePlugin(
		['.vfile'],
		ts.ScriptKind.TS,
		createAsyncPluginResult(createRegistryPluginResult),
	),
	// Like the example of the TypeScript wiki, takes each method of the language service it is
	// given once, when it is created.
	'copy-plugin': () => ({
		create(info) {
			const languageService: Record<string, unknown> = {};
			for (const [name, method] of Object.entries(info.languageService)) {
				languageService[name] = (...args: unknown[]) => method.apply(info.languageService, args);
			}
			return languageService as unknown as ts.LanguageService;
		},
	}),
	// Changes a method of the language service it is given in place.
	'patch-plugin': () => ({
		create(info) {
			const getCompilerOptionsDiagnostics = info.languageService.getCompilerOptionsDiagnostics;
			info.languageService.getCompilerOptionsDiagnostics = () => [
				...getCompilerOptionsDiagnostics(),
				createMarker('patch-plugin'),
			];
			return info.languageService;
		},
	}),
};

// What the plugins logged about their creates that failed.
const failedCreates: string[] = [];

const logger: ts.server.Logger = {
	close: () => {},
	hasLevel: () => false,
	loggingEnabled: () => false,
	perftrc: () => {},
	info: message => {
		if (message.startsWith('Plugin create failed')) {
			failedCreates.push(message.slice(0, message.indexOf(':')));
		}
	},
	startGroup: () => {},
	endGroup: () => {},
	msg: () => {},
	getLogFileName: () => undefined,
};

function createProjectService(...globalPlugins: string[]) {
	const host: ts.server.ServerHost = {
		...ts.sys,
		watchFile: () => ({ close: () => {} }),
		watchDirectory: () => ({ close: () => {} }),
		setTimeout: () => undefined,
		clearTimeout: () => {},
		setImmediate: () => undefined,
		clearImmediate: () => {},
		require: (_initialPath, moduleName) =>
			plugins[moduleName]
				? { module: plugins[moduleName], error: undefined }
				: { module: undefined, error: { message: `Cannot find module ${moduleName}` } },
	};
	return new ts.server.ProjectService({
		host,
		logger,
		cancellationToken: ts.server.nullCancellationToken,
		useSingleInferredProject: false,
		useInferredProjectPerProjectRoot: false,
		globalPlugins,
		session: undefined,
	});
}

let root: string;

beforeAll(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-plugin-'))).replace(/\\/g, '/');
});

afterAll(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function writeTsconfig(dir: string, vfileOptions: VfileOptions, files: { files: string[] } | { include: string[] } = {
	files: ['index.ts'],
}) {
	fs.mkdirSync(`${root}/${dir}`, { recursive: true });
	fs.writeFileSync(
		`${root}/${dir}/tsconfig.json`,
		JSON.stringify({
			compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', noEmit: true },
			...files,
			vfileOptions,
		}),
	);
}

function writeIndex(dir: string, importName: string, vfile: string) {
	fs.writeFileSync(`${root}/${dir}/index.ts`, `import { ${importName} } from '${vfile}';\n${importName};\n`);
	return `${root}/${dir}/index.ts`;
}

// Its generated code has an error at offset 4 of the file, which only a right mapping finds.
function writeVfile(dir: string, text = 'let x: string = 1;\n') {
	fs.writeFileSync(`${root}/${dir}/comp.vfile`, text);
	return `${root}/${dir}/comp.vfile`;
}

function getProject(service: ts.server.ProjectService, fileName: string) {
	return service.getDefaultProjectForFile(ts.server.toNormalizedPath(fileName), true)!;
}

function semanticErrors(service: ts.server.ProjectService, fileName: string) {
	return getProject(service, fileName).getLanguageService().getSemanticDiagnostics(fileName)
		.map(diagnostic =>
			`${fileName.endsWith('.vfile') ? `${diagnostic.start}: ` : ''}${
				ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
			}`
		);
}

function markers(service: ts.server.ProjectService, fileName: string) {
	return getProject(service, fileName).getLanguageService().getCompilerOptionsDiagnostics()
		.filter(diagnostic => diagnostic.code === 0)
		.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}

function wait(milliseconds = 0) {
	return new Promise(resolve => setTimeout(resolve, milliseconds));
}

describe('createLanguageServicePlugin', () => {
	it('gives each project the generated code of its own options', () => {
		fs.mkdirSync(`${root}/shared`);
		writeVfile('shared', '');
		writeTsconfig('a', { exportName: 'foo' });
		writeTsconfig('b', { exportName: 'bar' });
		const a = writeIndex('a', 'foo', '../shared/comp.vfile');
		const b = writeIndex('b', 'bar', '../shared/comp.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(a);
		service.openClientFile(b);

		expect(semanticErrors(service, a)).toEqual([]);
		expect(semanticErrors(service, b)).toEqual([]);
	});

	it('generates code from the new options when the project reloads', () => {
		writeTsconfig('reload', { exportName: 'foo' });
		writeVfile('reload', '');
		const index = writeIndex('reload', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(index);
		expect(semanticErrors(service, index)).toEqual([]);

		writeTsconfig('reload', { exportName: 'bar' });
		service.reloadProjects();

		expect(semanticErrors(service, index)).toEqual([
			`Module '"./comp.vfile"' has no exported member 'foo'.`,
		]);
	});

	it('replaces the language service the callback built when the project reloads', () => {
		writeTsconfig('wrappers', { exportName: 'foo' });
		writeVfile('wrappers', '');
		const index = writeIndex('wrappers', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(index);
		expect(markers(service, index)).toEqual([
			'vfile-plugin before the proxy: foo',
			'vfile-plugin after the proxy: foo',
		]);

		writeTsconfig('wrappers', { exportName: 'bar' });
		service.reloadProjects();
		service.reloadProjects();

		expect(markers(service, index)).toEqual([
			'vfile-plugin before the proxy: bar',
			'vfile-plugin after the proxy: bar',
		]);
	});

	it('gives the methods a later plugin took from it the language service of the latest create', () => {
		writeTsconfig('copied', { exportName: 'foo' });
		writeVfile('copied', '');
		const index = writeIndex('copied', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin', 'copy-plugin');
		service.openClientFile(index);
		expect(markers(service, index)).toEqual([
			'vfile-plugin before the proxy: foo',
			'vfile-plugin after the proxy: foo',
		]);

		writeTsconfig('copied', { exportName: 'bar' });
		service.reloadProjects();

		expect(markers(service, index)).toEqual([
			'vfile-plugin before the proxy: bar',
			'vfile-plugin after the proxy: bar',
		]);
	});

	it('keeps the method a later plugin assigned to it', () => {
		writeTsconfig('patched', { exportName: 'foo' });
		writeVfile('patched', '');
		const index = writeIndex('patched', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin', 'patch-plugin');
		service.openClientFile(index);
		expect(markers(service, index)).toEqual([
			'vfile-plugin before the proxy: foo',
			'vfile-plugin after the proxy: foo',
			'patch-plugin',
		]);

		writeTsconfig('patched', { exportName: 'bar' });
		service.reloadProjects();

		expect(markers(service, index).filter(marker => marker.startsWith('vfile-plugin'))).toEqual([
			'vfile-plugin before the proxy: bar',
			'vfile-plugin after the proxy: bar',
		]);
		expect(markers(service, index)).toContain('patch-plugin');
	});

	it('decorates the host of a project once', () => {
		writeTsconfig('decorated', { exportName: 'foo' });
		const vfile = writeVfile('decorated', '');
		const index = writeIndex('decorated', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(index);
		service.openClientFile(vfile);
		expect(semanticErrors(service, index)).toEqual([]);
		service.reloadProjects();
		service.reloadProjects();
		expect(semanticErrors(service, index)).toEqual([]);

		generations = 0;
		service.getScriptInfo(vfile)!.editContent(0, 0, '\n');
		expect(semanticErrors(service, index)).toEqual([]);

		// Only the language of the latest create generates the code.
		expect(generations).toBe(1);
	});

	it('is active from the first create that succeeds', () => {
		writeTsconfig('first-throws', { exportName: 'foo', throwIn: 'callback' });
		const vfile = writeVfile('first-throws');
		const index = writeIndex('first-throws', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(index);
		expect(semanticErrors(service, index)).toEqual([
			`Cannot find module './comp.vfile' or its corresponding type declarations.`,
		]);

		writeTsconfig('first-throws', { exportName: 'foo' });
		service.reloadProjects();

		expect(semanticErrors(service, index)).toEqual([]);
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);
		expect(markers(service, index)).toEqual([
			'vfile-plugin before the proxy: foo',
			'vfile-plugin after the proxy: foo',
		]);
	});

	it('keeps the language it had when setup throws on a reload', () => {
		writeTsconfig('setup-throws', { exportName: 'foo' });
		const vfile = writeVfile('setup-throws');
		const index = writeIndex('setup-throws', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(index);
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);

		writeTsconfig('setup-throws', { exportName: 'foobar', throwIn: 'setup' });
		service.reloadProjects();

		expect(semanticErrors(service, index)).toEqual([]);
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);
		expect(markers(service, index)).toEqual([
			'vfile-plugin before the proxy: foo',
			'vfile-plugin after the proxy: foo',
		]);
	});

	it('keeps the files of its language in a project that reloads without creating it again', () => {
		// TypeScript reloads an inferred project without creating its plugins again.
		fs.mkdirSync(`${root}/inferred`);
		const vfile = writeVfile('inferred');
		const index = writeIndex('inferred', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(index);
		expect(getProject(service, index).projectKind).toBe(ts.server.ProjectKind.Inferred);
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);

		service.reloadProjects();

		expect(semanticErrors(service, index)).toEqual([]);
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);
	});

	it('stays in the project when its callback throws on a reload', () => {
		writeTsconfig('callback-throws', { exportName: 'foo' }, { include: ['*'] });
		const vfile = writeVfile('callback-throws');
		fs.writeFileSync(`${root}/callback-throws/index.ts`, 'export {};\n');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(`${root}/callback-throws/index.ts`);
		const project = getProject(service, `${root}/callback-throws/index.ts`);
		expect(project.getExternalFiles()).toEqual([vfile]);

		writeTsconfig('callback-throws', { exportName: 'foo', throwIn: 'callback' }, { include: ['*'] });
		service.reloadProjects();

		expect(project.getExternalFiles()).toEqual([vfile]);
	});

	it('keeps the host methods setup wraps around its decoration', () => {
		writeTsconfig('alias', { exportName: 'foo' });
		writeVfile('alias', '');
		const index = writeIndex('alias', 'foo', './alias.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(index);

		expect(semanticErrors(service, index)).toEqual([]);
	});

	it('disposes the code a replaced language generated once the project has a program without it', () => {
		writeTsconfig('disposed', { exportName: 'kept' });
		const vfile = writeVfile('disposed', '');
		const index = writeIndex('disposed', 'kept', './comp.vfile');
		const service = createProjectService('registry-plugin');
		service.openClientFile(index);
		expect(semanticErrors(service, index)).toEqual([]);
		const shared = registries.get('kept')!.get(vfile)!;
		expect(shared.users).toBe(1);

		service.reloadProjects();
		service.reloadProjects();
		expect(semanticErrors(service, index)).toEqual([]);

		// The language of the latest create took the code over before the others disposed it.
		expect(registries.get('kept')!.get(vfile)).toBe(shared);
		expect(shared.users).toBe(1);

		writeTsconfig('disposed', { exportName: 'changed' });
		service.reloadProjects();
		expect(semanticErrors(service, index)).toEqual([`Module '"./comp.vfile"' has no exported member 'kept'.`]);

		expect(registries.get('kept')!.has(vfile)).toBe(false);
		expect(registries.get('changed')!.get(vfile)!.users).toBe(1);
	});

	it('disposes the code the language of a failed create generated', () => {
		writeTsconfig('disposed-failed', { exportName: 'failed' });
		const vfile = writeVfile('disposed-failed', '');
		const index = writeIndex('disposed-failed', 'failed', './comp.vfile');
		const service = createProjectService('registry-plugin');
		service.openClientFile(index);
		expect(semanticErrors(service, index)).toEqual([]);

		writeTsconfig('disposed-failed', { exportName: 'failed', throwIn: 'setup' });
		service.reloadProjects();
		expect(semanticErrors(service, index)).toEqual([]);

		expect(registries.get('failed')!.get(vfile)!.users).toBe(1);
	});

	it('disposes the code of its language when TypeScript closes the project', () => {
		writeTsconfig('closed', { exportName: 'closed' });
		const vfile = writeVfile('closed', '');
		const index = writeIndex('closed', 'closed', './comp.vfile');
		writeTsconfig('closed-other', { exportName: 'closedOther' });
		fs.writeFileSync(`${root}/closed-other/index.ts`, 'export {};\n');
		const service = createProjectService('registry-plugin');
		service.openClientFile(index);
		const project = getProject(service, index);
		expect(semanticErrors(service, index)).toEqual([]);
		expect(registries.get('closed')!.get(vfile)!.users).toBe(1);

		// TypeScript closes the project of a closed file when it opens another one.
		service.closeClientFile(index);
		service.openClientFile(`${root}/closed-other/index.ts`);
		expect(project.isClosed()).toBe(true);

		expect(registries.get('closed')!.has(vfile)).toBe(false);
	});
});

describe('createAsyncLanguageServicePlugin', () => {
	it('generates code from the new options when the project reloads', async () => {
		writeTsconfig('async', { exportName: 'foo' });
		writeVfile('async', '');
		const index = writeIndex('async', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin-async');
		service.openClientFile(index);
		await wait();
		expect(semanticErrors(service, index)).toEqual([]);

		writeTsconfig('async', { exportName: 'bar' });
		service.reloadProjects();
		await wait();

		expect(semanticErrors(service, index)).toEqual([
			`Module '"./comp.vfile"' has no exported member 'foo'.`,
		]);
	});

	it('gives the methods a later plugin took from it the language service of the latest create', async () => {
		writeTsconfig('async-copied', { exportName: 'foo' });
		writeVfile('async-copied', '');
		const index = writeIndex('async-copied', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin-async', 'copy-plugin');
		service.openClientFile(index);
		await wait();
		expect(markers(service, index)).toEqual(['vfile-plugin before the proxy: foo']);

		writeTsconfig('async-copied', { exportName: 'bar' });
		service.reloadProjects();
		await wait();

		expect(markers(service, index)).toEqual(['vfile-plugin before the proxy: bar']);
	});

	it('maps positions with the language of the latest create', async () => {
		writeTsconfig('async-mapped', { exportName: 'foo' });
		const vfile = writeVfile('async-mapped');
		const index = writeIndex('async-mapped', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin-async');
		service.openClientFile(index);
		await wait();
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);

		writeTsconfig('async-mapped', { exportName: 'foobar' });
		service.reloadProjects();
		await wait();

		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);
	});

	it('keeps the language of the latest create when an earlier one resolves later', async () => {
		writeTsconfig('async-overtaken', { exportName: 'foo' });
		writeVfile('async-overtaken', '');
		const index = writeIndex('async-overtaken', 'baz', './comp.vfile');
		const service = createProjectService('vfile-plugin-async');
		service.openClientFile(index);
		await wait();

		writeTsconfig('async-overtaken', { exportName: 'bar', delay: 50 });
		service.reloadProjects();
		writeTsconfig('async-overtaken', { exportName: 'baz' });
		service.reloadProjects();
		await wait(100);

		expect(semanticErrors(service, index)).toEqual([]);
	});

	it('keeps the language it had when setup throws on a reload', async () => {
		writeTsconfig('async-setup-throws', { exportName: 'foo' });
		const vfile = writeVfile('async-setup-throws');
		const index = writeIndex('async-setup-throws', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin-async');
		service.openClientFile(index);
		await wait();
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);

		writeTsconfig('async-setup-throws', { exportName: 'foobar', throwIn: 'setup' });
		service.reloadProjects();
		await wait();

		expect(semanticErrors(service, index)).toEqual([]);
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);
		expect(markers(service, index)).toEqual(['vfile-plugin before the proxy: foo']);
	});

	it('keeps the language of a create that succeeds after a later one failed', async () => {
		writeTsconfig('async-later-fails', { exportName: 'foo', delay: 50 });
		const vfile = writeVfile('async-later-fails');
		const index = writeIndex('async-later-fails', 'foo', './comp.vfile');
		const service = createProjectService('vfile-plugin-async');
		service.openClientFile(index);

		failedCreates.length = 0;
		writeTsconfig('async-later-fails', { exportName: 'bar', throwIn: 'callback' });
		service.reloadProjects();
		expect(failedCreates).toEqual([
			'Plugin create failed, the plugin keeps initializing while another create is pending',
		]);
		await wait(100);

		expect(semanticErrors(service, index)).toEqual([]);
		expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);
	});

	it('takes the language of the latest create that succeeds', async () => {
		writeTsconfig('async-latest-succeeds', { exportName: 'foo' });
		writeVfile('async-latest-succeeds', '');
		const index = writeIndex('async-latest-succeeds', 'bar', './comp.vfile');
		const service = createProjectService('vfile-plugin-async');
		service.openClientFile(index);
		await wait();

		writeTsconfig('async-latest-succeeds', { exportName: 'bar', delay: 50 });
		service.reloadProjects();
		writeTsconfig('async-latest-succeeds', { exportName: 'baz', throwIn: 'callback' });
		service.reloadProjects();
		await wait(100);

		expect(semanticErrors(service, index)).toEqual([]);
	});

	it.each(['callback', 'promise'] as const)(
		'leaves the project as without the plugin until a create succeeds, when the first fails in its %s',
		async throwIn => {
			const dir = `async-first-fails-${throwIn}`;
			writeTsconfig(dir, { exportName: 'foo', throwIn });
			const vfile = writeVfile(dir);
			const index = writeIndex(dir, 'foo', './comp.vfile');
			const service = createProjectService('vfile-plugin-async');
			service.openClientFile(index);
			await wait();

			expect(semanticErrors(service, index)).toEqual([
				`Cannot find module './comp.vfile' or its corresponding type declarations.`,
			]);
			expect(markers(service, index)).toEqual([]);

			writeTsconfig(dir, { exportName: 'foo' });
			service.reloadProjects();
			await wait();

			expect(semanticErrors(service, index)).toEqual([]);
			expect(semanticErrors(service, vfile)).toEqual([`4: Type 'number' is not assignable to type 'string'.`]);
		},
	);

	it('keeps the host methods setup wraps around its decoration', async () => {
		writeTsconfig('async-alias', { exportName: 'foo' });
		writeVfile('async-alias', '');
		const index = writeIndex('async-alias', 'foo', './alias.vfile');
		const service = createProjectService('vfile-plugin-async');
		service.openClientFile(index);
		await wait();

		expect(semanticErrors(service, index)).toEqual([]);
	});

	it('disposes the code a replaced language generated once the project has a program without it', async () => {
		writeTsconfig('async-disposed', { exportName: 'asyncKept' });
		const vfile = writeVfile('async-disposed', '');
		const index = writeIndex('async-disposed', 'asyncKept', './comp.vfile');
		const service = createProjectService('registry-plugin-async');
		service.openClientFile(index);
		await wait();
		expect(semanticErrors(service, index)).toEqual([]);
		const shared = registries.get('asyncKept')!.get(vfile)!;
		expect(shared.users).toBe(1);

		service.reloadProjects();
		await wait();
		service.reloadProjects();
		await wait();
		expect(semanticErrors(service, index)).toEqual([]);

		// The language of the latest create took the code over before the others disposed it.
		expect(registries.get('asyncKept')!.get(vfile)).toBe(shared);
		expect(shared.users).toBe(1);

		writeTsconfig('async-disposed', { exportName: 'asyncChanged' });
		service.reloadProjects();
		await wait();
		expect(semanticErrors(service, index)).toEqual([
			`Module '"./comp.vfile"' has no exported member 'asyncKept'.`,
		]);

		expect(registries.get('asyncKept')!.has(vfile)).toBe(false);
		expect(registries.get('asyncChanged')!.get(vfile)!.users).toBe(1);
	});

	it('disposes the code the language of a failed create generated', async () => {
		writeTsconfig('async-disposed-failed', { exportName: 'asyncFailed' });
		const vfile = writeVfile('async-disposed-failed', '');
		const index = writeIndex('async-disposed-failed', 'asyncFailed', './comp.vfile');
		const service = createProjectService('registry-plugin-async');
		service.openClientFile(index);
		await wait();
		expect(semanticErrors(service, index)).toEqual([]);

		writeTsconfig('async-disposed-failed', { exportName: 'asyncFailed', throwIn: 'setup' });
		service.reloadProjects();
		await wait();
		expect(semanticErrors(service, index)).toEqual([]);

		expect(registries.get('asyncFailed')!.get(vfile)!.users).toBe(1);
	});

	it('disposes the code of its languages when TypeScript closes the project', async () => {
		writeTsconfig('async-closed', { exportName: 'asyncClosed' });
		const vfile = writeVfile('async-closed', '');
		const index = writeIndex('async-closed', 'asyncClosed', './comp.vfile');
		writeTsconfig('async-closed-other', { exportName: 'asyncClosedOther' });
		fs.writeFileSync(`${root}/async-closed-other/index.ts`, 'export {};\n');
		const service = createProjectService('registry-plugin-async');
		service.openClientFile(index);
		await wait();
		const project = getProject(service, index);
		expect(semanticErrors(service, index)).toEqual([]);
		expect(registries.get('asyncClosed')!.get(vfile)!.users).toBe(1);

		// The language of this create replaces the other one, and no program was built with it yet.
		service.reloadProjects();
		await wait();
		// TypeScript closes the project of a closed file when it opens another one.
		service.closeClientFile(index);
		service.openClientFile(`${root}/async-closed-other/index.ts`);
		expect(project.isClosed()).toBe(true);

		expect(registries.get('asyncClosed')!.has(vfile)).toBe(false);
	});
});
