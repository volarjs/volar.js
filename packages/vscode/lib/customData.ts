import type * as vscode from 'vscode';

/**
 * A server reads the files with more tags, attributes and properties from the settings `html.customData` and `css.customData`.
 * Extensions contribute such files too (`contributes.html.customData`), and only the client knows them: they are added here, as URIs.
 */
export function addContributedCustomData(
	section: string | undefined,
	value: unknown,
	{ extensions, Uri }: {
		extensions: Pick<typeof vscode.extensions, 'all'>;
		Uri: Pick<typeof vscode.Uri, 'joinPath'>;
	},
) {
	const language = section?.match(/^(html|css)\.customData$/)?.[1];
	if (!language) {
		return value;
	}
	const files: unknown[] = Array.isArray(value) ? [...value] : [];
	for (const { extensionUri, packageJSON } of extensions.all) {
		const contributed: unknown = packageJSON?.contributes?.[language]?.customData;
		if (Array.isArray(contributed)) {
			for (const file of contributed.filter(file => typeof file === 'string')) {
				files.push(/^\w[\w\d+.-]*:/.test(file) ? file : Uri.joinPath(extensionUri, file).toString());
			}
		}
	}
	return files;
}
