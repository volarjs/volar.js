export { Mapping, SourceMap } from '@volar/source-map';
export * from './lib/editor';
export * from './lib/linkedCodeMap';
export * from './lib/maps';
export * from './lib/types';
export * from './lib/utils';

import type { LanguagePlugin, ScriptInput, ScriptVersion, SourceScript, VirtualCode } from './lib/types';

/**
 * The function that gives the current version of a script, for a host that keeps the versions in `scripts`.
 *
 * `read` gives what a script is now, from the documents of the host. A script is generated again only when that, or what
 * `read` gives of a script associated with it, has changed.
 *
 * The last version of a script stays in `scripts` until it is read again: the host deletes a file from there that it is done
 * with, as one that was closed.
 */
export function createScriptReader<T>(
	plugins: LanguagePlugin<T>[],
	read: (id: T) => ScriptInput<T> | undefined,
	scripts: Map<T, SourceScript<T>>,
): (id: T) => SourceScript<T> | undefined {
	return id => {
		const input = read(id);
		const script = input && createSourceScript(plugins, input, read, scripts.get(id));
		if (script) {
			scripts.set(id, script);
		}
		else {
			scripts.delete(id);
		}
		return script;
	};
}

/**
 * Makes a version of a script, with the code that the first plugin to take it generates.
 *
 * `read` gives the scripts that a plugin asks for to generate the code from them too.
 *
 * `old` is an earlier version of the same script, made with the same plugins, if the host kept one. It only saves time: it
 * is returned itself if nothing changed since, and else given to the plugin that generated it.
 */
export function createSourceScript<T>(
	plugins: LanguagePlugin<T>[],
	input: ScriptInput<T>,
	read?: (id: T) => ScriptInput<T> | undefined,
	old?: SourceScript<T>,
): SourceScript<T> | undefined {
	if (old && isUpToDate(old, plugins, input, read)) {
		return old;
	}
	const version = resolveVersion(plugins, input);
	if (!version) {
		console.warn(`languageId not found for ${String(input.id)}`);
		return;
	}
	const { languageId, snapshot } = version;
	const id = old?.id ?? version.id;
	const scriptPlugins = filterPluginsByExtension(id, plugins);
	if (scriptPlugins.some(plugin => plugin.isAssociatedFileOnly?.(id, languageId))) {
		return { id, languageId, snapshot, associatedOnly: true, associatedScripts: [] };
	}
	for (const languagePlugin of scriptPlugins) {
		const associatedScripts = new Map<string, ScriptVersion<T>>();
		const root = languagePlugin.createVirtualCode?.(
			id,
			languageId,
			snapshot,
			{
				getAssociatedScript(associatedId) {
					const input = read?.(associatedId);
					const associated = input && resolveVersion(plugins, input);
					if (associated) {
						associatedScripts.set(String(associated.id), associated);
					}
					return associated;
				},
			},
			old?.generated?.languagePlugin === languagePlugin && old.languageId === languageId
				? old.generated.root
				: undefined,
		);
		if (root) {
			const embeddedCodes = new Map<string, VirtualCode>();
			for (const code of forEachEmbeddedCode(root)) {
				embeddedCodes.set(code.id, code);
			}
			return {
				id,
				languageId,
				snapshot,
				associatedOnly: false,
				associatedScripts: [...associatedScripts.values()],
				generated: { root, languagePlugin, embeddedCodes },
			};
		}
	}
	return { id, languageId, snapshot, associatedOnly: false, associatedScripts: [] };
}

/**
 * Whether `createSourceScript`, given `script` as the old version, returns it itself: nothing that it was made from changed.
 */
export function isUpToDate<T>(
	script: ScriptVersion<T> & Pick<SourceScript<T>, 'associatedScripts'>,
	plugins: LanguagePlugin<T>[],
	input: ScriptInput<T>,
	read?: (id: T) => ScriptInput<T> | undefined,
): boolean {
	return isSameVersion(script, input) && script.associatedScripts.every(associated => {
		const input = read?.(associated.id);
		return input && isSameVersion(associated, input);
	});

	function isSameVersion(version: ScriptVersion<T>, input: ScriptInput<T>) {
		return version.snapshot === input.snapshot
			&& version.languageId === resolveVersion(plugins, input)?.languageId;
	}
}

function resolveVersion<T>(
	plugins: LanguagePlugin<T>[],
	{ id, snapshot, languageId }: ScriptInput<T>,
): ScriptVersion<T> | undefined {
	if (!languageId) {
		for (const plugin of filterPluginsByExtension(id, plugins)) {
			languageId = plugin.getLanguageId(id);
			if (languageId) {
				break;
			}
		}
	}
	return languageId ? { id, languageId, snapshot } : undefined;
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
