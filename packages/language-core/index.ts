export { Mapping, SourceMap } from '@volar/source-map';
export * from './lib/editor';
export * from './lib/linkedCodeMap';
export * from './lib/types';
export * from './lib/utils';

import { type Mapping, SourceMap } from '@volar/source-map';
import { LinkedCodeMap } from './lib/linkedCodeMap';
import type {
	CodeMapping,
	Language,
	LanguagePlugin,
	Mapper,
	MapperFactory,
	ScriptVersion,
	SourceScript,
	VirtualCode,
} from './lib/types';

export const defaultMapperFactory: MapperFactory = mappings => new SourceMap(mappings);

export function createLanguage<T>(
	plugins: LanguagePlugin<T>[],
	scriptRegistry: Map<T, SourceScript<T>>,
	sync: (id: T, includeFsFiles: boolean, shouldRegister: boolean) => void,
	onAssociationDirty?: (targetId: T) => void,
) {
	const associatedToTargetIds = new Map<T, Set<T>>();
	const noIds: ReadonlySet<T> = new Set();
	// A code is never changed, so what is made of its mappings holds for as long as they are used.
	const mappers = new WeakMap<CodeMapping[], Mapper>();
	const linkedCodeMaps = new WeakMap<Mapping[], LinkedCodeMap>();
	const language: Language<T> = {
		mapperFactory: defaultMapperFactory,
		plugins,
		scripts: {
			get(id, includeFsFiles = true, shouldRegister = false) {
				sync(id, includeFsFiles, shouldRegister);
				const script = scriptRegistry.get(id);
				// The sync function provider may not always call the set function due to caching.
				return script && isAssociationDirty(script) ? this.set(id, script.snapshot, script.languageId) : script;
			},
			set(id, snapshot, languageId, _plugins = plugins) {
				const scriptPlugins = filterPluginsByExtension(id, _plugins);
				if (!languageId) {
					for (const plugin of scriptPlugins) {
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
				const old = scriptRegistry.get(id);
				const associatedOnly = scriptPlugins.some(plugin => plugin.isAssociatedFileOnly?.(id, languageId));
				if (
					old?.snapshot === snapshot
					&& old.languageId === languageId
					&& old.associatedOnly === associatedOnly
					&& !isAssociationDirty(old)
				) {
					return old;
				}
				// Known without its code first, for a plugin that reads this script again while it generates the code.
				const base = {
					id: old?.id ?? id,
					languageId,
					snapshot,
					associatedOnly,
					associatedScripts: new Map<T, ScriptVersion<T>>(),
				};
				scriptRegistry.set(id, base);
				if (old) {
					for (const associatedId of old.associatedScripts.keys()) {
						associatedToTargetIds.get(associatedId)?.delete(old.id);
					}
					if (old.snapshot !== snapshot || old.languageId !== languageId) {
						triggerTargetsDirty(old);
					}
				}
				if (associatedOnly) {
					return base;
				}
				for (const languagePlugin of scriptPlugins) {
					const associatedScripts = new Map<T, ScriptVersion<T>>();
					const root = generate(
						languagePlugin,
						base,
						associatedScripts,
						old?.generated?.languagePlugin === languagePlugin && old.languageId === languageId
							? old.generated.root
							: undefined,
					);
					if (root) {
						const embeddedCodes = new Map<string, VirtualCode>();
						const script: SourceScript<T> = {
							...base,
							associatedScripts,
							generated: { root, languagePlugin, embeddedCodes },
						};
						for (const code of forEachEmbeddedCode(root)) {
							embeddedCodes.set(code.id, code);
						}
						scriptRegistry.set(id, script);
						return script;
					}
				}
				return base;
			},
			delete(id) {
				const script = scriptRegistry.get(id);
				if (script) {
					for (const associatedId of script.associatedScripts.keys()) {
						associatedToTargetIds.get(associatedId)?.delete(script.id);
					}
					scriptRegistry.delete(id);
					triggerTargetsDirty(script);
				}
			},
			getTargetIds(id) {
				const script = scriptRegistry.get(id);
				return script && associatedToTargetIds.get(script.id) || noIds;
			},
		},
		maps: {
			get(virtualCode, sourceScript) {
				const mappings = virtualCode.associatedScriptMappings?.get(sourceScript.id) ?? virtualCode.mappings;
				let mapper = mappers.get(mappings);
				if (!mapper) {
					mappers.set(mappings, mapper = language.mapperFactory(mappings));
				}
				return mapper;
			},
			*forEach(virtualCode, sourceScript) {
				yield [
					sourceScript,
					this.get(virtualCode, sourceScript),
				];
				if (virtualCode.associatedScriptMappings) {
					for (const [relatedScriptId] of virtualCode.associatedScriptMappings) {
						const relatedSourceScript = sourceScript.associatedScripts.get(relatedScriptId as T);
						if (relatedSourceScript) {
							yield [
								relatedSourceScript,
								this.get(virtualCode, relatedSourceScript),
							];
						}
					}
				}
			},
		},
		linkedCodeMaps: {
			get({ linkedCodeMappings }) {
				if (!linkedCodeMappings) {
					return;
				}
				let map = linkedCodeMaps.get(linkedCodeMappings);
				if (!map) {
					linkedCodeMaps.set(linkedCodeMappings, map = new LinkedCodeMap(linkedCodeMappings));
				}
				return map;
			},
		},
	};

	return language;

	function generate(
		languagePlugin: LanguagePlugin<T>,
		{ id, languageId, snapshot }: ScriptVersion<T>,
		associatedScripts: Map<T, ScriptVersion<T>>,
		old: VirtualCode | undefined,
	) {
		return languagePlugin.createVirtualCode?.(
			id,
			languageId,
			snapshot,
			{
				getAssociatedScript(associatedId) {
					sync(associatedId, true, true);
					const script = scriptRegistry.get(associatedId);
					if (script) {
						let targetIds = associatedToTargetIds.get(script.id);
						if (!targetIds) {
							associatedToTargetIds.set(script.id, targetIds = new Set());
						}
						targetIds.add(id);
						// Not the script itself, which keeps the code of its version, and the scripts that code is made from.
						associatedScripts.set(script.id, {
							id: script.id,
							languageId: script.languageId,
							snapshot: script.snapshot,
						});
					}
					return script;
				},
			},
			old,
		);
	}

	function isAssociationDirty(script: SourceScript<T>) {
		for (const { id, snapshot, languageId } of script.associatedScripts.values()) {
			const associated = scriptRegistry.get(id);
			if (associated?.snapshot !== snapshot || associated.languageId !== languageId) {
				return true;
			}
		}
		return false;
	}

	function triggerTargetsDirty(script: ScriptVersion<T>) {
		for (const targetId of [...associatedToTargetIds.get(script.id) ?? []]) {
			if (scriptRegistry.has(targetId)) {
				onAssociationDirty?.(targetId);
			}
		}
	}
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
