import type { LanguagePlugin } from '@volar/language-core';
import type * as ts from 'typescript';

export { resolveFileLanguageId } from '@volar/language-core';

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
