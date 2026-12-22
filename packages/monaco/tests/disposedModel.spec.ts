import type { editor, languages, MonacoEditor, Position, Uri } from 'monaco-types';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { URI } from 'vscode-uri';
import { activateAutoInsertion, activateMarkers } from '../lib/editor.js';
import { createLanguageFeaturesProvider } from '../lib/provider.js';
import type { WorkerLanguageService } from '../worker.js';

// As in Monaco, a disposed model throws when it is read.
function createModel() {
	const changeListeners = new Set<(event: unknown) => void>();
	const disposeListeners = new Set<() => void>();
	let disposed = false;
	let version = 1;
	const read = <T>(value: () => T) => () => {
		if (disposed) {
			throw new Error('Model is disposed!');
		}
		return value();
	};
	const listen = <T>(listeners: Set<T>) => (listener: T) => {
		listeners.add(listener);
		return { dispose: () => listeners.delete(listener) };
	};
	return {
		uri: URI.parse('file:///a.test'),
		isDisposed: () => disposed,
		isAttachedToEditor: () => true,
		getLanguageId: read(() => 'test'),
		getVersionId: read(() => version),
		getWordUntilPosition: read(() => ({ word: 'a', startColumn: 1, endColumn: 2 })),
		getValueLength: read(() => 1),
		getPositionAt: read(() => ({ lineNumber: 1, column: 1 })),
		onDidChangeContent: listen(changeListeners),
		onDidChangeAttached: () => ({ dispose() {} }),
		onWillDispose: listen(disposeListeners),
		listeners: () => changeListeners.size + disposeListeners.size,
		type(text: string) {
			version++;
			const range = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };
			for (const listener of changeListeners) {
				listener({ changes: [{ range, rangeOffset: 0, rangeLength: 0, text }] });
			}
		},
		dispose() {
			disposeListeners.forEach(listener => listener());
			disposed = true;
		},
	};
}

type Model = ReturnType<typeof createModel>;

// The worker answers a request once `answer` is called.
function createWorker() {
	let answer!: () => void;
	const answered = new Promise<void>(resolve => answer = resolve);
	const requests: string[] = [];
	const cancelled: number[] = [];
	const respond = (name: string, result: unknown) => async () => {
		requests.push(name);
		await answered;
		return result;
	};
	const languageService = {
		getDiagnostics: respond('getDiagnostics', []),
		getAutoInsertSnippet: respond('getAutoInsertSnippet', 'inserted'),
		getCompletionItems: respond('getCompletionItems', { items: [], isIncomplete: false }),
		cancelRequest: (id: number) => cancelled.push(id),
		getSemanticTokenLegend: () => undefined,
		getTriggerCharacters: () => [],
		getAutoFormatTriggerCharacters: () => [],
		getSignatureHelpTriggerCharacters: () => [],
		getSignatureHelpRetriggerCharacters: () => [],
	};
	return {
		answer,
		requests,
		cancelled,
		worker: {
			getProxy: async () => languageService,
			withSyncedResources: async () => languageService,
		} as unknown as editor.MonacoWebWorker<
			WorkerLanguageService
		>,
	};
}

function createEditor(model: Model) {
	const none = () => ({ dispose() {} });
	const setModelMarkers = vi.fn();
	return {
		setModelMarkers,
		editor: {
			getModels: () => [model],
			getEditors: () => [],
			onDidCreateModel: none,
			onWillDisposeModel: none,
			onDidChangeModelLanguage: none,
			setModelMarkers,
		} as unknown as MonacoEditor['editor'],
	};
}

const errors: unknown[] = [];
const onError = (error: unknown) => errors.push(error);
const getSyncUris = (): Uri[] => [];
const settle = () => new Promise(resolve => setImmediate(resolve));

beforeEach(() => {
	errors.length = 0;
	process.on('unhandledRejection', onError);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
	vi.useRealTimers();
	process.off('unhandledRejection', onError);
});

it.each(['before the request', 'before the answer'])(
	'inserts nothing into a model that is disposed %s',
	async disposed => {
		const model = createModel();
		const { worker, answer, requests, cancelled } = createWorker();
		activateAutoInsertion(worker, ['test'], getSyncUris, createEditor(model).editor);
		model.type('>');
		if (disposed === 'before the request') {
			model.dispose();
		}
		vi.advanceTimersByTime(100);
		await settle();
		model.dispose();
		answer();
		await settle();
		expect(errors).toEqual([]);
		expect(requests).toEqual(disposed === 'before the request' ? [] : ['getAutoInsertSnippet']);
		expect(cancelled).toEqual(disposed === 'before the request' ? [] : [1]);
		// That of the auto insertion itself.
		expect(model.listeners()).toBe(1);
	},
);

it('sets no markers on a model that is disposed before the answer', async () => {
	const model = createModel();
	const { worker, answer, cancelled } = createWorker();
	const { editor, setModelMarkers } = createEditor(model);
	activateMarkers(worker, ['test'], 'test', getSyncUris, editor);
	await settle();
	model.dispose();
	answer();
	await settle();
	expect(errors).toEqual([]);
	expect(cancelled).toEqual([1]);
	expect(setModelMarkers).not.toBeCalled();
});

it('completes in a model that is disposed before the answer', async () => {
	const model = createModel();
	const { worker, answer } = createWorker();
	const provider = await createLanguageFeaturesProvider(worker, getSyncUris);
	const completion = provider.provideCompletionItems!(
		model as unknown as editor.ITextModel,
		{ lineNumber: 1, column: 2 } as Position,
		{ triggerKind: 0 } as languages.CompletionContext,
		{ isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
	);
	await settle();
	model.dispose();
	answer();
	expect(await completion).toEqual({ incomplete: false, suggestions: [] });
});
