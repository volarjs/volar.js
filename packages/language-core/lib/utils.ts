import type { LanguagePlugin } from './types';

export class FileMap<T> extends Map<string, T> {
	private originalFileNames = new Map<string, string>();

	constructor(private caseSensitive: boolean) {
		super();
	}

	keys() {
		return this.originalFileNames.values();
	}

	get(key: string) {
		return super.get(this.normalizeId(key));
	}

	has(key: string) {
		return super.has(this.normalizeId(key));
	}

	set(key: string, value: T) {
		this.originalFileNames.set(this.normalizeId(key), key);
		return super.set(this.normalizeId(key), value);
	}

	delete(key: string) {
		this.originalFileNames.delete(this.normalizeId(key));
		return super.delete(this.normalizeId(key));
	}

	clear() {
		this.originalFileNames.clear();
		return super.clear();
	}

	normalizeId(id: string) {
		return this.caseSensitive ? id : id.toLowerCase();
	}
}

/** What an editor names as the source of the errors that a language plugin found in a script. */
export function getDiagnosticSource(languagePlugin: LanguagePlugin, languageId: string): string {
	return languagePlugin.diagnosticSource ?? languageId;
}

/** The language of a file that TypeScript reads itself. */
export function resolveFileLanguageId(path: string): string | undefined {
	const ext = path.split('.').pop();
	switch (ext) {
		case 'js':
			return 'javascript';
		case 'cjs':
			return 'javascript';
		case 'mjs':
			return 'javascript';
		case 'ts':
			return 'typescript';
		case 'cts':
			return 'typescript';
		case 'mts':
			return 'typescript';
		case 'jsx':
			return 'javascriptreact';
		case 'tsx':
			return 'typescriptreact';
		case 'json':
			return 'json';
	}
}
