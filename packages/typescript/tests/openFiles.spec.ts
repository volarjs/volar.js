import type { IScriptSnapshot, LanguagePlugin, VirtualCode } from '@volar/language-core';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { queryObjects } from 'v8';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { SetupContext } from '../lib/node/serviceScripts';
import { startSession } from './startSession';

class Root implements VirtualCode {
	id = 'root';
	languageId = 'typescript';
	text: string;
	mappings: VirtualCode['mappings'];

	constructor(snapshot: IScriptSnapshot) {
		this.text = snapshot.getText(0, snapshot.getLength());
		this.mappings = [{
			sourceOffsets: [0],
			generatedOffsets: [0],
			lengths: [this.text.length],
			data: { verification: true, navigation: true, semantic: true },
		}];
	}
}

const count = 5;
let root: string;
let file: (i: number) => string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'volar-open-files-'))).replace(/\\/g, '/');
	file = i => `${root}/${i}.vfile`;
	fs.writeFileSync(file(0), 'export const value = 1;\n');
	for (let i = 1; i < count; i++) {
		fs.writeFileSync(file(i), `import { value } from './0.vfile';\nvalue;\n`);
	}
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

it('keeps all that the plugin generated for the open files only', { timeout: 60_000 }, async () => {
	const generated: string[] = [];
	let getScript!: SetupContext['getScript'];
	const languagePlugin: LanguagePlugin = {
		languages: { vfile: ['.vfile'] },
		createVirtualCode(fileName, languageId, snapshot, _ctx, old) {
			if (languageId === 'vfile') {
				generated.push(path.basename(fileName, '.vfile') + (old ? ' from old' : ''));
				return new Root(snapshot);
			}
		},
		typescript: {
			extraFileExtensions: ['.vfile'],
			getServiceScript: code => ({ code, extension: '.ts', scriptKind: ts.ScriptKind.TS }),
		},
	};
	const { request, getErrors } = startSession(root, ['*'], () => ({
		languagePlugins: [languagePlugin],
		setup: context => getScript = context.getScript,
	}));
	const step = async (run: () => void) => {
		generated.length = 0;
		run();
		// Each request is a job of its own.
		await new Promise(resolve => setTimeout(resolve));
		return { generated: [...generated].sort(), kept: queryObjects(Root, { format: 'count' }) };
	};
	const open = (i: number) => request('open', { file: file(i), fileContent: fs.readFileSync(file(i), 'utf8') });
	const edit = (i: number) => {
		request('change', { file: file(i), line: 1, offset: 1, endLine: 1, endOffset: 1, insertString: ' ' });
		expect(getErrors(file(i))).toEqual([]);
	};
	const references = () => {
		const { refs } = request<{ refs: unknown[] }>('references', { file: file(0), line: 1, offset: 14 });
		expect(refs.length).toBe(1 + 2 * (count - 1));
	};

	expect(
		await step(() => {
			open(0);
			for (let i = 0; i < count; i++) {
				expect(getErrors(file(i))).toEqual([]);
			}
		}),
	).toEqual({ generated: ['0', '1', '2', '3', '4'], kept: 1 });
	expect(await step(references)).toEqual({ generated: [], kept: 1 });

	// a file that is opened is generated once, and its next versions from that
	expect(
		await step(() => {
			open(1);
			expect(getErrors(file(1))).toEqual([]);
		}),
	).toEqual({ generated: ['1'], kept: 2 });
	expect(await step(() => edit(1))).toEqual({ generated: ['1 from old'], kept: 2 });
	expect(await step(() => edit(1))).toEqual({ generated: ['1 from old'], kept: 2 });

	// a request that reads other files
	expect(
		await step(() => {
			for (let i = 0; i < count; i++) {
				expect(getScript(file(i))!.generated!.root).toBeInstanceOf(Root);
			}
		}),
	).toEqual({ generated: ['2', '3', '4'], kept: 2 });

	const text = fs.readFileSync(file(1), 'utf8');
	request('change', { file: file(1), line: 1, offset: 1, endLine: 1, endOffset: 3, insertString: '' });
	await step(() => getErrors(file(1)));
	expect(getScript(file(1))!.snapshot.getText(0, text.length)).toBe(text);
	expect(
		await step(() => {
			request('close', { file: file(1) });
			expect(getErrors(file(2))).toEqual([]);
		}),
	).toMatchObject({ kept: 1 });
	expect(await step(references)).toMatchObject({ kept: 1 });
	expect(
		await step(() => {
			open(1);
			expect(getErrors(file(1))).toEqual([]);
		}),
	).toMatchObject({ kept: 2 });
	expect(
		await step(() => {
			request('close', { file: file(0) });
			request('close', { file: file(1) });
			open(3);
			references();
		}),
	).toMatchObject({ kept: 1 });

	// only looked at: nothing changes in the project
	expect(
		await step(() => {
			for (const i of [1, 2, 4]) {
				open(i);
				expect(getErrors(file(i))).toEqual([]);
			}
		}),
	).toMatchObject({ kept: 4 });
	expect(
		await step(() => {
			[1, 2, 4].forEach(i => request('close', { file: file(i) }));
			expect(getErrors(file(3))).toEqual([]);
		}),
	).toEqual({ generated: [], kept: 1 });
});
