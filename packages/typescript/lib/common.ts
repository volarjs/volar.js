import type { LanguagePlugin } from '@volar/language-core';
import type * as ts from 'typescript';

/** The file extensions of the plugins, as TypeScript takes them to parse a tsconfig. */
export function getExtraFileExtensions(languagePlugins: LanguagePlugin<any>[]): ts.FileExtensionInfo[] {
	return languagePlugins
		.flatMap(plugin => plugin.typescript?.extraFileExtensions ?? [])
		.map(extension => ({
			extension,
			isMixedContent: true,
			// The only kind that is accepted whatever the compiler options are.
			scriptKind: 7 satisfies ts.ScriptKind.Deferred,
		}));
}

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
