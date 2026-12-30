import type { LanguagePlugin } from '@volar/language-core';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { proxyCreateProgram } from '../lib/node/proxyCreateProgram';

// tsc shows the source text of a plugin file for an error, and checks a text that has blank text in its place. The code starts
// with a line that has no source, as it does for a Vue file: an error that tsc finds there is not reported.
const header = '// header\n';

function createLanguagePlugin(ts: typeof import('typescript'), header: string): LanguagePlugin<string> {
	return {
		getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
		createVirtualCode: (_fileName, languageId, snapshot) =>
			languageId === 'vfile'
				? {
					id: 'main',
					languageId: 'typescript',
					snapshot: ts.ScriptSnapshot.fromString(header + snapshot.getText(0, snapshot.getLength())),
					mappings: [{
						sourceOffsets: [0],
						generatedOffsets: [header.length],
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
}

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

const roots: string[] = [];

afterAll(() => {
	for (const root of roots) {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

function createRoot(files: Record<string, string>) {
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-diagnostic-files-')))
		.replace(/\\/g, '/');
	roots.push(root);
	for (const fileName in files) {
		fs.writeFileSync(`${root}/${fileName}`, files[fileName]);
	}
	return root;
}

const { devDependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const typescriptVersions = Object.keys(devDependencies).filter(name => /^typescript-\d+\.\d+$/.test(name));

describe.each(typescriptVersions)('runTsc on %s', typescriptPackage => {
	const runner = `
const ts = require(${JSON.stringify(require.resolve(typescriptPackage))});
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, {
	extraSupportedExtensions: ['.vfile'],
	extraExtensionsToRemove: [],
}, () => [(${createLanguagePlugin})(ts, ${JSON.stringify(header)})]);
`;

	it('reports the same errors with build info as without', { timeout: 60_000 }, () => {
		const root = createRoot({
			'run.js': runner,
			'tsconfig.json': JSON.stringify({
				compilerOptions: { incremental: true, noEmit: true, noLib: true, types: [], noUnusedLocals: true },
				files: ['lib.d.ts', 'comp.vfile'],
			}),
			'lib.d.ts': lib,
			'types.ts': 'export type T = 1;\n',
			'comp.vfile': 'export const value: string = "";\n',
		});
		const tsc = () => {
			const { stdout, stderr } = spawnSync(process.execPath, [`${root}/run.js`, '-p', root, '--pretty'], {
				cwd: root,
				encoding: 'utf8',
			});
			expect(stderr).toBe('');
			// Without the colors and the number of errors, and with the same line breaks on all platforms.
			return stdout.replace(/\x1b\[\d+m/g, '').replace(/\r\n/g, '\n').replace(/\n\nFound [^]*/, '');
		};
		expect(tsc()).toBe('');

		const errors = `comp.vfile:1:1 - error TS6133: 'T' is declared but its value is never read.

1 import type { T } from './types';
  ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

comp.vfile:2:14 - error TS2322: Type 'number' is not assignable to type 'string'.

2 export const value: string = 1;
               ~~~~~
`;
		fs.writeFileSync(`${root}/comp.vfile`, `import type { T } from './types';\nexport const value: string = 1;\n`);
		expect(tsc(), 'the file changed').toBe(errors);
		expect(tsc(), 'the errors are in the build info').toBe(errors);
		fs.writeFileSync(`${root}/types.ts`, 'export type T = 2;\n');
		expect(tsc(), 'a file that it imports changed').toBe(errors);
		fs.rmSync(`${root}/tsconfig.tsbuildinfo`);
		expect(tsc(), 'there is no build info').toBe(errors);
	});
});

it('checks a file as before after an error in another one points to it', () => {
	const source = `import type { T } from './types';\nexport function create(option: number) {\n\treturn option;\n}\n`;
	const root = createRoot({
		'lib.d.ts': lib,
		'index.ts': `import { create } from './comp.vfile';\ncreate();\n`,
		'types.ts': 'export type T = 1;\n',
		'comp.vfile': source,
	});
	const options: ts.CompilerOptions = { noEmit: true, noLib: true, types: [], noUnusedLocals: true };
	const program = proxyCreateProgram(ts, ts.createProgram, () => [createLanguagePlugin(ts, header)])({
		rootNames: [`${root}/lib.d.ts`, `${root}/index.ts`],
		options,
		host: ts.createCompilerHost(options),
	});
	const getText = ({ file, start, length }: ts.DiagnosticRelatedInformation) => file!.text.substr(start!, length!);
	const { text } = program.getSourceFile(`${root}/comp.vfile`)!;

	const [error] = program.getSemanticDiagnostics(program.getSourceFile(`${root}/index.ts`));
	expect(error.relatedInformation!.map(getText)).toEqual(['option: number']);
	expect(program.getSemanticDiagnostics(program.getSourceFile(`${root}/comp.vfile`)).map(getText)).toEqual([
		`import type { T } from './types';`,
	]);
	expect(program.getSourceFile(`${root}/comp.vfile`)!.text).toBe(text);
});
