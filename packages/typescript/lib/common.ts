import type { FileMap, SourceScript } from '@volar/language-core';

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

// Disposes the code generated for the scripts of a language that no program uses, as deleting the scripts from the
// language would, without keeping the language itself: nothing reads it anymore.
export function disposeGeneratedCode(scripts: FileMap<SourceScript<string>>) {
	for (const { id, generated } of scripts.values()) {
		generated?.languagePlugin.disposeVirtualCode?.(id, generated.root);
	}
	scripts.clear();
}
