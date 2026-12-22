import type { URI } from 'vscode-uri';

/**
 * The name by which a language plugin knows a document. That of a file is the one that TypeScript has for it. A document that is not
 * a file, as an untitled one, has a name that begins with `^/`, so that nothing on the disk is taken for it or for its neighbours.
 */
export function getFileName({ scheme, authority, path, fragment, fsPath }: URI): string {
	if (scheme === 'file') {
		return fsPath.replace(/\\/g, '/');
	}
	return `^/${scheme}/${authority || 'ts-nul-authority'}${path.startsWith('/') ? '' : '/'}${path}${
		fragment && `#${fragment}`
	}`;
}
