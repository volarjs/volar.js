import { URI } from 'vscode-uri';

const embeddedContentScheme = 'volar-embedded-content';

export function decodeEmbeddedDocumentUri(maybeEmbeddedContentUri: URI): [
	documentUri: URI,
	embeddedCodeId: string,
] | undefined {
	if (maybeEmbeddedContentUri.scheme === embeddedContentScheme) {
		const [embeddedCodeId, documentUri] = maybeEmbeddedContentUri.path.slice(1).split('/').map(decodeURIComponent);
		return [
			URI.parse(documentUri),
			embeddedCodeId,
		];
	}
}

/** Both parts are in the path, as a client may change the case of an authority. */
export function encodeEmbeddedDocumentUri(documentUri: URI, embeddedCodeId: string): URI {
	return URI.from({
		scheme: embeddedContentScheme,
		path: `/${encodeURIComponent(embeddedCodeId)}/${encodeURIComponent(documentUri.toString())}`,
	});
}
