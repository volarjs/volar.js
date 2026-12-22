import { URI } from 'vscode-uri';

/**
 * Converts between the URIs of the editor and the file names that a project has for them. A document that is not in the root
 * folders gets a name made from its URI, in a folder that nothing else is in.
 */
export function createUriConverter(rootFolders: URI[]) {
	const encodeds = new Map<string, URI>();
	const isFileScheme = rootFolders.every(folder => folder.scheme === 'file');
	const fragmentPrefix = '/' + encodeURIComponent('#');

	return {
		asFileName,
		asUri,
	};

	function asFileName(parsed: URI) {
		if (
			rootFolders.length
				? rootFolders.every(folder => folder.scheme === parsed.scheme && folder.authority === parsed.authority)
				: parsed.scheme === 'file'
		) {
			if (isFileScheme) {
				return parsed.fsPath.replace(/\\/g, '/');
			}
			else {
				return parsed.path;
			}
		}
		const encoded = encodeURIComponent(`${parsed.scheme}://${parsed.authority}`);
		encodeds.set(encoded, parsed);
		const fragment = parsed.fragment ? fragmentPrefix + encodeURIComponent(parsed.fragment) : '';
		return `/${encoded}${parsed.path}${fragment}`;
	}

	function asUri(fileName: string) {
		for (const [encoded, uri] of encodeds) {
			const prefix = `/${encoded}`;
			if (fileName === prefix) {
				return URI.from({
					scheme: uri.scheme,
					authority: uri.authority,
				});
			}
			if (uri.authority) {
				if (fileName.startsWith(prefix + '/')) {
					return URI.from({
						scheme: uri.scheme,
						authority: uri.authority,
						...getComponents(fileName, prefix.length),
					});
				}
			}
			else {
				if (fileName.startsWith(prefix)) {
					return URI.from({
						scheme: uri.scheme,
						authority: uri.authority,
						...getComponents(fileName, prefix.length),
					});
				}
			}
		}
		if (!isFileScheme) {
			for (const folder of rootFolders) {
				return URI.parse(`${folder.scheme}://${folder.authority}${fileName}`);
			}
		}
		return URI.file(fileName);
	}

	function getComponents(fileName: string, prefixLength: number) {
		// Fragment is present when the fileName contains the fragment prefix and is not followed by a slash.
		const fragmentPosition = fileName.lastIndexOf(fragmentPrefix);
		if (fragmentPosition >= prefixLength) {
			if (fileName.indexOf('/', fragmentPosition + fragmentPrefix.length) < 0) {
				return {
					path: fileName.substring(prefixLength, fragmentPosition),
					fragment: decodeURIComponent(fileName.substring(fragmentPosition + fragmentPrefix.length)),
				};
			}
		}
		return {
			path: fileName.substring(prefixLength),
		};
	}
}
