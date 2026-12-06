import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it } from 'vitest';

// The plugin file's source and the code generated from it: a header with no source, a statement copied from the
// source, and statements with no source. The declaration of `spread` reuses the callback type of `Reused` from
// lib.d.ts, and tsc's declaration map gives its rest parameter its position in lib.d.ts, read as a position in this
// file: past the end of its text, as lib.d.ts is the longer file.
const mappedCode = 'export const value: number = 1;';
const source = '// source text\n' + mappedCode + '\n';
const generatedCode = '// header 1\n// header 2\n// header 3\n' + mappedCode + '\nexport const extra: string = "";\n'
	+ 'declare const reused: Reused;\nexport const spread = { ...reused };\n';

// The text tsc parses for the plugin file (proxyCreateProgram): the source's lines blanked, then the generated code.
const virtualText = source.split('\n').map(line => ' '.repeat(line.length)).join('\n') + generatedCode;

const { devDependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
const typescriptVersions = Object.keys(devDependencies).filter(name => /^typescript-\d+\.\d+$/.test(name));

function createRunner(typescriptPackage: string) {
	return `
const ts = require(${JSON.stringify(require.resolve(typescriptPackage))});
const { runTsc } = require(${JSON.stringify(require.resolve('../lib/quickstart/runTsc'))});

const source = ${JSON.stringify(source)};
const generatedCode = ${JSON.stringify(generatedCode)};
const mappedCode = ${JSON.stringify(mappedCode)};

runTsc(${JSON.stringify(require.resolve(`${typescriptPackage}/lib/tsc`))}, {
	extraSupportedExtensions: ['.vfile'],
	extraExtensionsToRemove: [],
}, () => [{
	getLanguageId: fileName => fileName.endsWith('.vfile') ? 'vfile' : undefined,
	createVirtualCode: (_fileName, languageId) => languageId === 'vfile'
		? {
			id: 'main',
			languageId: 'typescript',
			snapshot: ts.ScriptSnapshot.fromString(generatedCode),
			mappings: [{
				sourceOffsets: [source.indexOf(mappedCode)],
				generatedOffsets: [generatedCode.indexOf(mappedCode)],
				lengths: [mappedCode.length],
				data: { verification: true, navigation: true },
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

const base64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Decodes the mappings of a source map into [generatedLine, generatedColumn, sourceLine?, sourceColumn?] entries.
function decodeMappings(mappings: string) {
	const result: number[][] = [];
	let sourceIndex = 0, sourceLine = 0, sourceColumn = 0;
	mappings.split(';').forEach((line, generatedLine) => {
		let generatedColumn = 0;
		for (const segment of line.split(',').filter(Boolean)) {
			const fields: number[] = [];
			let value = 0, shift = 0;
			for (const char of segment) {
				const digit = base64Chars.indexOf(char);
				value += (digit & 31) << shift;
				if (digit & 32) {
					shift += 5;
				}
				else {
					fields.push(value & 1 ? -(value >> 1) : value >> 1);
					value = shift = 0;
				}
			}
			generatedColumn += fields[0];
			if (fields.length >= 4) {
				sourceIndex += fields[1];
				sourceLine += fields[2];
				sourceColumn += fields[3];
				expect(sourceIndex).toBe(0);
				result.push([generatedLine, generatedColumn, sourceLine, sourceColumn]);
			}
			else {
				result.push([generatedLine, generatedColumn]);
			}
		}
	});
	return result;
}

function readInlineSourceMap(jsFile: string) {
	const match = /\/\/# sourceMappingURL=data:application\/json;base64,(.*)$/.exec(fs.readFileSync(jsFile, 'utf8'));
	expect(match).not.toBeNull();
	return JSON.parse(Buffer.from(match![1], 'base64').toString('utf8'));
}

describe.each(typescriptVersions)('runTsc source maps of plugin files on %s', typescriptPackage => {
	const roots: string[] = [];

	afterAll(() => {
		for (const root of roots) {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	// `virtual.ts` is a plain file holding the text tsc parses for `comp.vfile`, so tsc emits the same entries for
	// both, with positions in that text. It also shows that the maps of plain files stay as stock tsc emits them.
	function createProject(compilerOptions: object) {
		const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-source-maps-'))).replace(
			/\\/g,
			'/',
		);
		roots.push(root);
		fs.writeFileSync(`${root}/run.js`, createRunner(typescriptPackage));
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
				.join('')
				+ `// ${'.'.repeat(virtualText.length)}\n`
				+ 'interface Reused { method(callback: (...args: any[]) => void): void }\n',
		);
		fs.writeFileSync(`${root}/virtual.ts`, virtualText);
		fs.writeFileSync(`${root}/comp.vfile`, source);
		const options = {
			...compilerOptions,
			declaration: true,
			declarationMap: true,
			module: 'esnext',
			target: 'esnext',
			noLib: true,
			types: [],
		};
		fs.writeFileSync(
			`${root}/tsconfig.json`,
			JSON.stringify({
				compilerOptions: { ...options, outDir: 'out' },
				files: ['lib.d.ts', 'virtual.ts', 'comp.vfile'],
			}),
		);
		fs.writeFileSync(
			`${root}/tsconfig.stock.json`,
			JSON.stringify({ compilerOptions: { ...options, outDir: 'stock' }, files: ['lib.d.ts', 'virtual.ts'] }),
		);
		return root;
	}

	function run(root: string, script: string, args: string[]) {
		const { stdout, stderr, status } = spawnSync(process.execPath, [script, ...args, '--pretty', 'false'], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(stderr).toBe('');
		expect(stdout).toBe('');
		expect(status).toBe(0);
	}

	function build(root: string, mode: '-p' | '-b') {
		run(root, `${root}/run.js`, [mode, `${root}/tsconfig.json`]);
		run(root, require.resolve(`${typescriptPackage}/lib/tsc`), [mode, `${root}/tsconfig.stock.json`]);
	}

	// The entries tsc emits for the virtual text, each moved to the source position the plugin's mapping gives
	// for it, or left without a source position where the mapping gives none.
	function expectedEntries(virtualMap: any) {
		const lineStarts = (text: string) => [0, ...[...text.matchAll(/\n/g)].map(match => match.index! + 1)];
		const virtualLineStarts = lineStarts(virtualText);
		const sourceLineStarts = lineStarts(source);
		const generatedStart = generatedCode.indexOf(mappedCode);
		const sourceStart = source.indexOf(mappedCode);
		return decodeMappings(virtualMap.mappings).map(([generatedLine, generatedColumn, line, column]) => {
			if (line === undefined) {
				return [generatedLine, generatedColumn];
			}
			const generatedOffset = virtualLineStarts[line] + column - source.length;
			if (generatedOffset < generatedStart || generatedOffset > generatedStart + mappedCode.length) {
				return [generatedLine, generatedColumn];
			}
			const sourceOffset = sourceStart + generatedOffset - generatedStart;
			const sourceLine = sourceLineStarts.filter(start => start <= sourceOffset).length - 1;
			return [generatedLine, generatedColumn, sourceLine, sourceOffset - sourceLineStarts[sourceLine]];
		});
	}

	function expectPluginMap(map: any, virtualMap: any) {
		expect(map.sources).toEqual(['../comp.vfile']);
		const expected = expectedEntries(virtualMap);
		// The case is only meaningful when it has entries of both kinds.
		expect(expected.some(entry => entry.length === 4)).toBe(true);
		expect(expected.some(entry => entry.length === 2)).toBe(true);
		expect(decodeMappings(map.mappings)).toEqual(expected);
	}

	function expectPlainFilesAsStock(root: string, files: string[]) {
		for (const file of files) {
			expect(fs.readFileSync(`${root}/out/${file}`, 'utf8')).toBe(fs.readFileSync(`${root}/stock/${file}`, 'utf8'));
		}
	}

	it('maps declaration maps and source maps to the source file', { timeout: 60_000 }, () => {
		const root = createProject({ sourceMap: true });
		build(root, '-p');

		const readMap = (file: string) => JSON.parse(fs.readFileSync(`${root}/out/${file}`, 'utf8'));
		// tsc 5.5 and later emit an entry past the end of the virtual text for the reused node; earlier ones do not.
		const lastLine = virtualText.split('\n').length - 1;
		const lastLineLength = virtualText.length - virtualText.lastIndexOf('\n') - 1;
		expect(
			decodeMappings(readMap('virtual.d.ts.map').mappings).some(([, , line, column]) =>
				line > lastLine || (line === lastLine && column > lastLineLength)
			),
		).toBe(Number(typescriptPackage.slice('typescript-'.length)) >= 5.5);
		expectPluginMap(readMap('comp.vfile.d.ts.map'), readMap('virtual.d.ts.map'));
		expectPluginMap(readMap('comp.vfile.js.map'), readMap('virtual.js.map'));
		expectPlainFilesAsStock(root, ['virtual.js', 'virtual.js.map', 'virtual.d.ts', 'virtual.d.ts.map']);
	});

	// Build mode fills the source text into the parsed plugin file (`fillSourceFileText`), which changes the
	// comments and some positions tsc emits for it, so this case checks the names instead of every entry.
	function expectNames(map: any, outputText: string) {
		expect(map.sources).toEqual(['../comp.vfile']);
		const outputLines = outputText.split('\n');
		const entryAt = (name: string) => {
			const line = outputLines.findIndex(text => text.includes(` ${name}`));
			const column = outputLines[line].indexOf(` ${name}`) + 1;
			return decodeMappings(map.mappings).find(entry => entry[0] === line && entry[1] === column);
		};
		const sourceLine = source.split('\n').findIndex(text => text.includes(' value'));
		const sourceColumn = source.split('\n')[sourceLine].indexOf(' value') + 1;
		const extraLine = outputLines.findIndex(text => text.includes(' extra'));
		expect(entryAt('value')?.slice(2)).toEqual([sourceLine, sourceColumn]);
		expect(entryAt('extra')).toBeDefined();
		expect(decodeMappings(map.mappings).filter(entry => entry[0] === extraLine && entry.length > 2)).toEqual([]);
	}

	it('maps inline source maps to the source file and its text in build mode', { timeout: 60_000 }, () => {
		const root = createProject({ composite: true, inlineSourceMap: true, inlineSources: true });
		build(root, '-b');

		const map = readInlineSourceMap(`${root}/out/comp.vfile.js`);
		expectNames(map, fs.readFileSync(`${root}/out/comp.vfile.js`, 'utf8'));
		expect(map.sourcesContent).toEqual([source]);
		expectNames(
			JSON.parse(fs.readFileSync(`${root}/out/comp.vfile.d.ts.map`, 'utf8')),
			fs.readFileSync(`${root}/out/comp.vfile.d.ts`, 'utf8'),
		);
		expectPlainFilesAsStock(root, ['virtual.js', 'virtual.d.ts', 'virtual.d.ts.map']);
	});
});
