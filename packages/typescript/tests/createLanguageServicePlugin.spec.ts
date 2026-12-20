import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLanguageServicePlugin } from '../lib/quickstart/createLanguageServicePlugin';
import type { createPluginCallbackReturnValue } from '../lib/quickstart/languageServicePluginCommon';

// The generated code of a `.vfile` exports one constant, named by `vfileOptions.exportName` in
// the project's tsconfig.json, followed by the text of the file.
function createPluginResult(
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
): createPluginCallbackReturnValue {
	// An inferred project has no tsconfig.json.
	const exportName: string = ts.readConfigFile(info.project.getProjectName(), ts.sys.readFile).config
		?.vfileOptions?.exportName ?? 'foo';
	return {
		languagePlugins: [{
			getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
			createVirtualCode: (_fileName, languageId, snapshot) => {
				if (languageId !== 'vfile') {
					return;
				}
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
				};
			},
			typescript: {
				extraFileExtensions: [{ extension: 'vfile', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
				getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
			},
		}],
	};
}

const plugins: Record<string, ts.server.PluginModuleFactory> = {
	'vfile-plugin': createLanguageServicePlugin(createPluginResult),
};

const logger: ts.server.Logger = {
	close: () => {},
	hasLevel: () => false,
	loggingEnabled: () => false,
	perftrc: () => {},
	info: () => {},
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

function writeTsconfig(dir: string, exportName: string) {
	fs.mkdirSync(`${root}/${dir}`, { recursive: true });
	fs.writeFileSync(
		`${root}/${dir}/tsconfig.json`,
		JSON.stringify({
			compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', noEmit: true },
			files: ['index.ts'],
			vfileOptions: { exportName },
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

describe('createLanguageServicePlugin', () => {
	it('gives each project the generated code of its own options', () => {
		fs.mkdirSync(`${root}/shared`);
		writeVfile('shared', '');
		writeTsconfig('a', 'foo');
		writeTsconfig('b', 'bar');
		const a = writeIndex('a', 'foo', '../shared/comp.vfile');
		const b = writeIndex('b', 'bar', '../shared/comp.vfile');
		const service = createProjectService('vfile-plugin');
		service.openClientFile(a);
		service.openClientFile(b);

		expect(semanticErrors(service, a)).toEqual([]);
		expect(semanticErrors(service, b)).toEqual([]);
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
});
