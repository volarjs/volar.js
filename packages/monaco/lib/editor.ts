import { fromPosition, toMarkerData, toTextEdit } from 'monaco-languageserver-types';
import type { CancellationToken, editor, IDisposable, MonacoEditor, Uri } from 'monaco-types';
import { type WorkerLanguageService } from '../worker.js';
import { markers } from './markers.js';
import { getRequestId } from './requestId.js';

interface IInternalEditorModel extends editor.IModel {
	onDidChangeAttached(listener: () => void): IDisposable;
	isAttachedToEditor(): boolean;
}

export function activateMarkers(
	worker: editor.MonacoWebWorker<WorkerLanguageService>,
	languages: string[],
	markersOwn: string,
	getSyncUris: () => Uri[],
	editor: MonacoEditor['editor'],
): IDisposable {
	const disposables: IDisposable[] = [];
	const listener = new Map<string, IDisposable>();

	disposables.push(
		editor.onDidCreateModel(model => hostingMarkers(model)),
		editor.onWillDisposeModel(stopHostingMarkers),
		editor.onDidChangeModelLanguage(event => {
			stopHostingMarkers(event.model);
			hostingMarkers(event.model);
		}),
		{
			dispose: () => {
				for (const model of editor.getModels()) {
					stopHostingMarkers(model);
				}
			},
		},
	);

	for (const model of editor.getModels()) {
		hostingMarkers(model);
	}

	return { dispose: () => disposables.forEach(d => d.dispose()) };

	function stopHostingMarkers(model: editor.IModel): void {
		editor.setModelMarkers(model, markersOwn, []);
		const key = model.uri.toString();
		if (listener.has(key)) {
			listener.get(key)?.dispose();
			listener.delete(key);
		}
	}

	function hostingMarkers(model: IInternalEditorModel): void {
		if (!languages.includes(model.getLanguageId?.() ?? (model as any).getModeId?.())) {
			return;
		}

		let timer: ReturnType<typeof setTimeout> | undefined;
		const changeSubscription = model.onDidChangeContent(() => {
			clearTimeout(timer);
			timer = setTimeout(() => doValidation(model), 250);
		});
		const visibleSubscription = model.onDidChangeAttached(() => {
			if (model.isAttachedToEditor()) {
				doValidation(model);
			}
			else {
				editor.setModelMarkers(model, markersOwn, []);
			}
		});

		listener.set(
			model.uri.toString(),
			{
				dispose: () => {
					changeSubscription.dispose();
					visibleSubscription.dispose();
					clearTimeout(timer);
				},
			},
		);

		doValidation(model);
	}

	async function doValidation(model: editor.ITextModel) {
		if (model.isDisposed()) {
			return;
		}
		if (!model.isAttachedToEditor()) {
			return;
		}

		const token = createTokenForModelChange(model);
		const languageService = await worker.withSyncedResources(getSyncUris());
		const diagnostics = await unlessChanged(
			token,
			languageService.getDiagnostics(getRequestId(token.token, languageService), model.uri),
		);
		if (!diagnostics) {
			return;
		}
		const result = diagnostics.map(error => {
			const marker = toMarkerData(error);
			markers.set(marker, error);
			return marker;
		});

		editor.setModelMarkers(model, markersOwn, result);
	}
}

export function activateAutoInsertion(
	worker: editor.MonacoWebWorker<WorkerLanguageService>,
	languages: string[],
	getSyncUris: () => Uri[],
	editor: MonacoEditor['editor'],
): IDisposable {
	const disposables: IDisposable[] = [];
	const listener = new Map<editor.IModel, IDisposable>();

	let timeout: ReturnType<typeof setTimeout> | undefined;

	disposables.push(
		editor.onDidCreateModel(model => hostingAutoInsertion(model)),
		editor.onWillDisposeModel(stopHostingAutoInsertion),
		editor.onDidChangeModelLanguage(event => {
			stopHostingAutoInsertion(event.model);
			hostingAutoInsertion(event.model);
		}),
		{
			dispose: () => {
				for (const disposable of listener.values()) {
					disposable.dispose();
				}
				listener.clear();
			},
		},
	);

	for (const model of editor.getModels()) {
		hostingAutoInsertion(model);
	}

	return { dispose: () => disposables.forEach(d => d.dispose()) };

	function stopHostingAutoInsertion(model: editor.IModel): void {
		if (listener.has(model)) {
			listener.get(model)?.dispose();
			listener.delete(model);
		}
	}

	function hostingAutoInsertion(model: IInternalEditorModel) {
		if (!languages.includes(model.getLanguageId?.() ?? (model as any).getModeId?.())) {
			return;
		}
		listener.set(
			model,
			model.onDidChangeContent(e => {
				if (model.isDisposed()) {
					return;
				}
				if (!model.isAttachedToEditor()) {
					return;
				}
				if (e.changes.length === 0 || e.isUndoing || e.isRedoing) {
					return;
				}
				const lastChange = e.changes[e.changes.length - 1];
				doAutoInsert(model, lastChange);
			}),
		);
	}

	function doAutoInsert(
		model: editor.ITextModel,
		lastChange: editor.IModelContentChange,
	) {
		if (timeout) {
			clearTimeout(timeout);
			timeout = undefined;
		}
		const token = createTokenForModelChange(model);
		timeout = setTimeout(() => {
			(async () => {
				if (token.token.isCancellationRequested) {
					return;
				}
				const languageService = await worker.withSyncedResources(getSyncUris());
				const edit = await unlessChanged(
					token,
					languageService.getAutoInsertSnippet(
						getRequestId(token.token, languageService),
						model.uri,
						fromPosition({
							lineNumber: lastChange.range.startLineNumber,
							column: lastChange.range.startColumn + lastChange.text.length,
						}),
						{
							text: lastChange.text,
							rangeOffset: lastChange.rangeOffset,
							rangeLength: lastChange.rangeLength,
						},
					),
				);
				const codeEditor = editor.getEditors().find(e => e.getModel() === model);
				if (codeEditor && edit) {
					if (typeof edit === 'string') {
						codeEditor?.getContribution('snippetController2')
							// @ts-expect-error
							?.insert(edit);
					}
					else {
						model.pushEditOperations([], [toTextEdit(edit)], () => []);
					}
				}
			})();
			timeout = undefined;
		}, 100);
	}
}

/** `answer`, or nothing if the model changed in the meantime: then neither the answer nor an error is about the text it has now. */
async function unlessChanged<T>(
	{ token, dispose }: ReturnType<typeof createTokenForModelChange>,
	answer: Promise<T>,
): Promise<T | undefined> {
	try {
		const result = await answer;
		return token.isCancellationRequested ? undefined : result;
	}
	catch (error) {
		if (!token.isCancellationRequested) {
			throw error;
		}
	}
	finally {
		dispose();
	}
}

function createTokenForModelChange(model: editor.ITextModel) {
	const lastVersionId = model.getVersionId();
	let callbacks: Set<IDisposable> | undefined;
	const token: CancellationToken = {
		get isCancellationRequested() {
			return model.isDisposed() || model.getVersionId() !== lastVersionId;
		},
		onCancellationRequested(cb) {
			const cancel = () => {
				cb(undefined);
				disposable.dispose();
			};
			const listeners = [model.onDidChangeContent(cancel), model.onWillDispose(cancel)];
			const disposable = {
				dispose() {
					listeners.forEach(listener => listener.dispose());
					callbacks?.delete(disposable);
				},
			};
			callbacks ??= new Set();
			callbacks.add(disposable);
			return disposable;
		},
	};
	return {
		token,
		dispose() {
			if (callbacks) {
				for (const disposable of callbacks) {
					disposable.dispose();
				}
				callbacks.clear();
			}
		},
	};
}
