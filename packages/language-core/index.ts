export { SpanMap, SpanMapFeature, SpanMapFidelity, SpanMapKind } from '@volar/source-map';
export * from './lib/editor';
export * from './lib/types';
export * from './lib/utils';

import { getSegmentError, SpanMap } from '@volar/source-map';
import type {
	IScriptSnapshot,
	Language,
	LanguagePlugin,
	Mapper,
	MapperFactory,
	SourceScript,
	VirtualCode,
} from './lib/types';

export const defaultMapperFactory: MapperFactory = segments => new SpanMap(segments);

/** The map between `virtualCode` and `sourceSnapshot`, the text that the script `scriptId` had when it was generated. */
export function createMapper<T>(
	mapperFactory: MapperFactory,
	scriptId: T,
	sourceSnapshot: IScriptSnapshot,
	virtualCode: VirtualCode,
) {
	const map = mapperFactory(virtualCode.mappings);
	const error = getSegmentError(map.segments, getText(virtualCode.snapshot), getText(sourceSnapshot));
	if (error) {
		throw new Error(`Invalid mappings of the virtual code "${virtualCode.id}" of ${scriptId}: ${error}.`);
	}
	return map;
}

function getText(snapshot: IScriptSnapshot) {
	return snapshot.getText(0, snapshot.getLength());
}

export function createLanguage<T>(
	plugins: LanguagePlugin<T>[],
	scriptRegistry: Map<T, SourceScript<T>>,
	sync: (id: T) => void,
) {
	const virtualCodeToSourceScriptMap = new WeakMap<VirtualCode, SourceScript<T>>();
	const virtualCodeToSourceMap = new WeakMap<IScriptSnapshot, WeakMap<IScriptSnapshot, Mapper>>();
	const language: Language<T> = {
		mapperFactory: defaultMapperFactory,
		plugins,
		scripts: {
			fromVirtualCode(virtualCode) {
				return virtualCodeToSourceScriptMap.get(virtualCode)!;
			},
			get(id) {
				sync(id);
				return scriptRegistry.get(id);
			},
			set(id, snapshot, languageId, _plugins = plugins) {
				if (!languageId) {
					for (const plugin of filterPluginsByExtension(id, plugins)) {
						languageId = plugin.getLanguageId?.(id);
						if (languageId) {
							break;
						}
					}
				}
				if (!languageId) {
					console.warn(`languageId not found for ${String(id)}`);
					return;
				}
				if (scriptRegistry.has(id)) {
					const sourceScript = scriptRegistry.get(id)!;
					if (sourceScript.languageId !== languageId) {
						this.delete(id);
						return this.set(id, snapshot, languageId);
					}
					else if (sourceScript.snapshot !== snapshot) {
						sourceScript.snapshot = snapshot;
						if (sourceScript.generated) {
							const { updateVirtualCode, createVirtualCode } = sourceScript.generated.languagePlugin;
							const newVirtualCode = updateVirtualCode
								? updateVirtualCode(id, sourceScript.generated.root, snapshot)
								: createVirtualCode?.(id, languageId, snapshot);
							if (newVirtualCode) {
								sourceScript.generated.root = newVirtualCode;
								sourceScript.generated.embeddedCodes.clear();
								for (const code of forEachEmbeddedCode(sourceScript.generated.root)) {
									virtualCodeToSourceScriptMap.set(code, sourceScript);
									sourceScript.generated.embeddedCodes.set(code.id, code);
								}
								return sourceScript;
							}
							else {
								this.delete(id);
								return;
							}
						}
					}
					else {
						// not changed
						return sourceScript;
					}
				}
				else {
					// created
					const sourceScript: SourceScript<T> = {
						id: id,
						languageId,
						snapshot,
					};
					scriptRegistry.set(id, sourceScript);
					for (const languagePlugin of filterPluginsByExtension(id, _plugins)) {
						const virtualCode = languagePlugin.createVirtualCode?.(id, languageId, snapshot);
						if (virtualCode) {
							sourceScript.generated = {
								root: virtualCode,
								languagePlugin,
								embeddedCodes: new Map(),
							};
							for (const code of forEachEmbeddedCode(virtualCode)) {
								virtualCodeToSourceScriptMap.set(code, sourceScript);
								sourceScript.generated.embeddedCodes.set(code.id, code);
							}
							break;
						}
					}

					return sourceScript;
				}
			},
			delete(id) {
				const sourceScript = scriptRegistry.get(id);
				if (sourceScript) {
					sourceScript.generated?.languagePlugin.disposeVirtualCode?.(id, sourceScript.generated.root);
					scriptRegistry.delete(id);
				}
			},
		},
		maps: {
			get(virtualCode) {
				const sourceScript = virtualCodeToSourceScriptMap.get(virtualCode)!;
				let mapCache = virtualCodeToSourceMap.get(virtualCode.snapshot);
				if (!mapCache) {
					virtualCodeToSourceMap.set(
						virtualCode.snapshot,
						mapCache = new WeakMap(),
					);
				}
				if (!mapCache.has(sourceScript.snapshot)) {
					mapCache.set(
						sourceScript.snapshot,
						createMapper(language.mapperFactory, sourceScript.id, sourceScript.snapshot, virtualCode),
					);
				}
				return mapCache.get(sourceScript.snapshot)!;
			},
		},
	};

	return language;
}

function filterPluginsByExtension<T>(id: T, plugins: LanguagePlugin<T>[]) {
	const fileName = String(id);
	let longestExtension: string | undefined;
	for (const plugin of plugins) {
		for (const extension of plugin.extensions ?? []) {
			if (fileName.endsWith(extension) && extension.length > (longestExtension?.length ?? -1)) {
				longestExtension = extension;
			}
		}
	}
	return plugins.filter(plugin =>
		!plugin.extensions || (longestExtension !== undefined && plugin.extensions.includes(longestExtension))
	);
}

export function* forEachEmbeddedCode(virtualCode: VirtualCode): Generator<VirtualCode> {
	yield virtualCode;
	if (virtualCode.embeddedCodes) {
		for (const embeddedCode of virtualCode.embeddedCodes) {
			yield* forEachEmbeddedCode(embeddedCode);
		}
	}
}
