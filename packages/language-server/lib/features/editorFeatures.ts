import type { EmbeddedDocument } from '@volar/language-service';
import { URI } from 'vscode-uri';
import {
	GetServicePluginsRequest,
	GetVirtualCodeRequest,
	GetVirtualFileRequest,
	UpdateServicePluginStateNotification,
	UpdateVirtualCodeStateNotification,
} from '../../protocol';
import type { LanguageServerState } from '../types';
import { getLanguageService } from '../utils/getLanguageService';

export function register(server: LanguageServerState) {
	server.onInitialize(() => {
		const { project } = server;

		server.connection.onRequest(GetVirtualFileRequest.type, async document => {
			const uri = URI.parse(document.uri);
			const languageService = await getLanguageService(server.connection, project, uri);
			if (!languageService) {
				return;
			}
			const script = languageService.context.getScript(uri);
			if (script?.generated) {
				return prune(script.documents.get(undefined)!);
			}

			function prune({ script, code, document }: EmbeddedDocument): GetVirtualFileRequest.VirtualCodeInfo {
				return {
					fileUri: script.document.uri,
					virtualCodeId: code?.id,
					languageId: document.languageId,
					embeddedCodes: (code ?? script.generated!.root).embeddedCodes?.map(({ id }) =>
						prune(script.documents.get(id)!)
					) ?? [],
					version: document.version,
					disabled: languageService!.context.disabledEmbeddedDocumentUris.has(document.uri),
				};
			}
		});
		server.connection.onRequest(GetVirtualCodeRequest.type, async params => {
			const uri = URI.parse(params.fileUri);
			const languageService = await getLanguageService(server.connection, project, uri);
			if (!languageService) {
				return;
			}
			const embedded = languageService.context.getScript(uri)?.documents.get(params.virtualCodeId);
			if (embedded) {
				return {
					content: embedded.document.getText(),
					mappings: embedded.map.segments,
				};
			}
		});
		server.connection.onNotification(UpdateVirtualCodeStateNotification.type, async params => {
			const uri = URI.parse(params.fileUri);
			const languageService = await getLanguageService(server.connection, project, uri);
			if (!languageService) {
				return;
			}
			const virtualFileUri = params.virtualCodeId === undefined
				? uri.toString()
				: languageService.context.encodeEmbeddedDocumentUri(uri, params.virtualCodeId).toString();
			if (params.disabled) {
				languageService.context.disabledEmbeddedDocumentUris.add(virtualFileUri);
			}
			else {
				languageService.context.disabledEmbeddedDocumentUris.delete(virtualFileUri);
			}
		});
		server.connection.onNotification(UpdateServicePluginStateNotification.type, async params => {
			const uri = URI.parse(params.uri);
			const languageService = await getLanguageService(server.connection, project, uri);
			if (!languageService) {
				return;
			}
			const plugin = languageService.context.plugins[params.serviceId][1];
			if (params.disabled) {
				languageService.context.disabledServicePlugins.add(plugin);
			}
			else {
				languageService.context.disabledServicePlugins.delete(plugin);
			}
		});
		server.connection.onRequest(GetServicePluginsRequest.type, async params => {
			const uri = URI.parse(params.uri);
			const languageService = await getLanguageService(server.connection, project, uri);
			if (!languageService) {
				return [];
			}
			const result: GetServicePluginsRequest.ResponseType = [];
			for (let pluginIndex = 0; pluginIndex < languageService.context.plugins.length; pluginIndex++) {
				const [{ name, capabilities }, instance] = languageService.context.plugins[pluginIndex];
				result.push({
					id: pluginIndex,
					name,
					disabled: languageService.context.disabledServicePlugins.has(instance),
					features: Object.entries(capabilities).filter(([, declared]) => declared).map(([capability]) => capability),
				});
			}
			return result;
		});
	});
}
