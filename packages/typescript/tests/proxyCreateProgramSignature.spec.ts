import type { LanguagePlugin } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { proxyCreateProgram } from '../lib/node/proxyCreateProgram';

const plugin: LanguagePlugin = {
	languages: { vfile: ['.vfile'] },
	createVirtualCode: (_fileName, languageId, snapshot) =>
		languageId === 'vfile'
			? {
				id: 'main',
				languageId: 'typescript',
				text: snapshot.getText(0, snapshot.getLength()),
				mappings: [{
					sourceOffsets: [0],
					generatedOffsets: [0],
					lengths: [snapshot.getLength()],
					data: { verification: true },
				}],
			}
			: undefined,
	typescript: {
		extraFileExtensions: ['.vfile'],
		getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
	},
};

let root: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-signature-'))).replace(/\\/g, '/');
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

// The declaration file of this has an error (TS4094), which `--noEmit` does not report.
const code = 'export const Base = class { private value = 1 };\n';

it('checks the files that import a file with an error in its declaration file again only when that changed', () => {
	fs.writeFileSync(`${root}/index.ts`, `import { Base } from './comp.vfile';\nnew Base();\n`);
	const createProgram = proxyCreateProgram(ts, ts.createProgram, () => [plugin]);
	let builder: ts.SemanticDiagnosticsBuilderProgram | undefined;

	// The files that `tsc --incremental` checks after the plugin file got this text.
	function getCheckedFiles(text: string) {
		fs.writeFileSync(`${root}/comp.vfile`, text);
		const options: ts.CompilerOptions = { noEmit: true, incremental: true, noLib: true, types: [] };
		const host = ts.createIncrementalCompilerHost(options);
		const program = createProgram({
			rootNames: [`${root}/index.ts`],
			options,
			host,
			oldProgram: builder?.getProgram(),
		});
		builder = ts.createSemanticDiagnosticsBuilderProgram(program, host, builder);
		const files: string[] = [];
		for (let result; result = builder.getSemanticDiagnosticsOfNextAffectedFile();) {
			files.push(path.basename((result.affected as ts.SourceFile).fileName));
		}
		return files.sort();
	}

	expect(getCheckedFiles(code)).toEqual(['comp.vfile', 'index.ts']);
	// TypeScript knows what other files see of a file from its first change on.
	expect(getCheckedFiles(`${code}// a comment\n`)).toEqual(['comp.vfile', 'index.ts']);
	expect(getCheckedFiles(`${code}// a longer comment\n`)).toEqual(['comp.vfile']);
	expect(getCheckedFiles(code.replace('value', 'other'))).toEqual(['comp.vfile', 'index.ts']);
	// As for a TypeScript file, the position of the error is a part of it.
	expect(getCheckedFiles(`\n${code.replace('value', 'other')}`)).toEqual(['comp.vfile', 'index.ts']);
});
