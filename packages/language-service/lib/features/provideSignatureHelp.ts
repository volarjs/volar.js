import { SpanMapFeature } from '@volar/language-core';
import type * as vscode from 'vscode-languageserver-protocol';
import { type URI } from 'vscode-uri';
import type { LanguageServiceContext } from '../types';
import { NoneCancellationToken } from '../utils/cancellation';
import { getGeneratedPositions, languageFeatureWorker } from '../utils/featureWorkers';

export function register(context: LanguageServiceContext) {
	return (
		uri: URI,
		position: vscode.Position,
		signatureHelpContext: vscode.SignatureHelpContext = {
			triggerKind: 1 satisfies typeof vscode.SignatureHelpTriggerKind.Invoked,
			isRetrigger: false,
		},
		token = NoneCancellationToken,
	) => {
		return languageFeatureWorker(
			context,
			({ signatureHelpProvider }) => {
				if (
					signatureHelpContext?.triggerKind === 2 satisfies typeof vscode.SignatureHelpTriggerKind.TriggerCharacter
					&& signatureHelpContext.triggerCharacter
				) {
					const triggerCharacters = signatureHelpContext.isRetrigger
						? signatureHelpProvider?.retriggerCharacters
						: signatureHelpProvider?.triggerCharacters;
					return triggerCharacters?.includes(signatureHelpContext.triggerCharacter);
				}
				return signatureHelpProvider;
			},
			uri,
			() => position,
			docs => getGeneratedPositions(docs, position, SpanMapFeature.SignatureHelp),
			(plugin, document, position) => {
				if (token.isCancellationRequested) {
					return;
				}
				return plugin[1].provideSignatureHelp?.(document, position, signatureHelpContext, token);
			},
			data => data,
		);
	};
}
