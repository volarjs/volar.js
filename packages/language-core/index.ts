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
					for (const plugin of _plugins) {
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
				const existing = scriptRegistry.get(id);
				if (existing?.languageId === languageId) {
					if (existing.snapshot === snapshot) {
						return existing;
					}
					if (existing.generated) {
						const { languagePlugin, root } = existing.generated;
						const { updateVirtualCode, createVirtualCode } = languagePlugin;
						const newRoot = updateVirtualCode
							? updateVirtualCode(id, root, snapshot)
							: createVirtualCode?.(id, languageId, snapshot);
						if (newRoot) {
							existing.snapshot = snapshot;
							setGenerated(existing, languagePlugin, newRoot);
							return existing;
						}
					}
				}
				if (existing) {
					this.delete(id);
				}
				const sourceScript: SourceScript<T> = { id, languageId, snapshot };
				for (const languagePlugin of _plugins) {
					const root = languagePlugin.createVirtualCode?.(id, languageId, snapshot);
					if (root) {
						setGenerated(sourceScript, languagePlugin, root);
						break;
					}
				}
				// last, so that a script whose plugin threw is not taken for one without generated code
				scriptRegistry.set(id, sourceScript);
				return sourceScript;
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

	function setGenerated(sourceScript: SourceScript<T>, languagePlugin: LanguagePlugin<T>, root: VirtualCode) {
		const embeddedCodes = new Map<string, VirtualCode>();
		for (const code of forEachEmbeddedCode(root)) {
			virtualCodeToSourceScriptMap.set(code, sourceScript);
			embeddedCodes.set(code.id, code);
		}
		sourceScript.generated = { root, languagePlugin, embeddedCodes };
	}
}

export function* forEachEmbeddedCode(virtualCode: VirtualCode): Generator<VirtualCode> {
	yield virtualCode;
	if (virtualCode.embeddedCodes) {
		for (const embeddedCode of virtualCode.embeddedCodes) {
			yield* forEachEmbeddedCode(embeddedCode);
		}
	}
}
