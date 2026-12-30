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

function createLanguagePlugin(header: string): LanguagePlugin {
	return {
		languages: { vfile: ['.vfile'] },
		createVirtualCode: (_fileName, languageId, snapshot) =>
			languageId === 'vfile'
				? {
					id: 'main',
					languageId: 'typescript',
					text: header + snapshot.getText(0, snapshot.getLength()),
					mappings: [{
						sourceOffsets: [0],
						generatedOffsets: [header.length],
						lengths: [snapshot.getLength()],
						data: { verification: true },
					}],
				}
				: undefined,
		typescript: {
			extraFileExtensions: ['.vfile'],
			getServiceScript: root => ({ code: root, extension: '.ts', scriptKind: 3 satisfies ts.ScriptKind.TS }),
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
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, {
	extraSupportedExtensions: ['.vfile'],
	extraExtensionsToRemove: [],
}, () => [(${createLanguagePlugin})(${JSON.stringify(header)})]);
`;

	function createProject(source: string) {
		const root = createRoot({
			'run.js': runner,
			'tsconfig.json': JSON.stringify({
				compilerOptions: { incremental: true, noEmit: true, noLib: true, types: [], noUnusedLocals: true },
				files: ['lib.d.ts', 'comp.vfile'],
			}),
			'lib.d.ts': lib,
			'types.ts': 'export type T = 1;\n',
			'comp.vfile': source,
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
		return { root, tsc };
	}

	it('reports the same errors with build info as without', { timeout: 60_000 }, () => {
		const { root, tsc } = createProject('export const value: string = "";\n');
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

	it('shows only the source text of a last line without a line break', { timeout: 60_000 }, () => {
		const { tsc } = createProject('export const a = 1;\nexport const b: string = a, c = nope');
		const errors = `comp.vfile:2:14 - error TS2322: Type 'number' is not assignable to type 'string'.

2 export const b: string = a, c = nope
               ~

comp.vfile:2:33 - error TS2304: Cannot find name 'nope'.

2 export const b: string = a, c = nope
                                  ~~~~
`;
		expect(tsc()).toBe(errors);
		expect(tsc(), 'the errors are in the build info').toBe(errors);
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
	const program = proxyCreateProgram(ts, ts.createProgram, () => [createLanguagePlugin(header)])({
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
