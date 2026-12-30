import { expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import { createLanguageService } from '../index';
import { createHost } from './host';

const start = { line: 0, character: 0 };

it('a request for diagnostics that is still busy with an earlier text gives and keeps nothing of another one', async () => {
	const uri = URI.parse('file:///a.txt');
	const host = createHost(undefined, 'txt');
	const waiting = new Map<string, () => void>();
	const service = createLanguageService(
		host,
		[false, true].map(interFileDependencies => ({
			capabilities: { diagnosticProvider: { interFileDependencies, workspaceDiagnostics: false } },
			create: () => ({
				async provideDiagnostics(document) {
					const message = `${interFileDependencies ? 'types' : 'syntax'} of ${document.getText()}`;
					await new Promise<void>(resolve => waiting.set(message, resolve));
					return [{ message, range: { start, end: start } }];
				},
			}),
		})),
		{ workspaceFolders: [] },
	);
	const goOn = async (message: string) => {
		await expect.poll(() => waiting.has(message)).toBe(true);
		waiting.get(message)!();
	};
	const getMessages = async () => (await service.getDiagnostics(uri)).map(({ message }) => message);

	host.set(uri, 'one');
	const first = getMessages();
	await expect.poll(() => waiting.has('syntax of one')).toBe(true);
	host.set(uri, 'two');
	const second = getMessages();
	await goOn('syntax of two');
	await expect.poll(() => waiting.has('types of two')).toBe(true);
	await goOn('syntax of one');
	await expect.poll(() => waiting.has('types of one')).toBe(true);
	await goOn('types of two');
	expect(await second).toEqual(['types of two', 'syntax of two']);
	await goOn('types of one');
	expect(await first).toEqual(['types of one', 'syntax of one']);
});
