import { URI } from 'vscode-uri';

export const embeddedContentScheme = 'volar-embedded-content';

export function decodeEmbeddedDocumentUri(maybeEmbeddedContentUri: URI): [
	documentUri: URI,
	embeddedCodeId: string,
] | undefined {
	if (maybeEmbeddedContentUri.scheme === embeddedContentScheme) {
		const embeddedCodeId = decodeURIComponent(maybeEmbeddedContentUri.authority);
		const documentUri = decodeURIComponent(maybeEmbeddedContentUri.path.substring(1));
		return [
			URI.parse(documentUri),
			embeddedCodeId,
		];
	}
}

export function encodeEmbeddedDocumentUri(documentUri: URI, embeddedContentId: string): URI {
	if (embeddedContentId !== embeddedContentId.toLowerCase()) {
		console.error(`embeddedContentId must be lowercase: ${embeddedContentId}`);
	}
	return URI.from({
		scheme: embeddedContentScheme,
		authority: encodeURIComponent(embeddedContentId),
		path: '/' + encodeURIComponent(documentUri.toString()),
	});
}
