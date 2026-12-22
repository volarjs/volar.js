export { Mapping, SourceMap } from '@volar/source-map';
export * from './lib/editor';
export * from './lib/linkedCodeMap';
export * from './lib/maps';
export * from './lib/types';
export * from './lib/utils';

import type { LanguagePlugin, ScriptInput, ScriptVersion, SourceScript, VirtualCode } from './lib/types';
import { resolveFileLanguageId } from './lib/utils';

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
): SourceScript<T> {
	if (old && isUpToDate(old, plugins, input, read)) {
		return old;
	}
	const { snapshot } = input;
	const id = old?.id ?? input.id;
	const listedId = findListedId(plugins, input);
	const script = { ...resolveVersion(plugins, input), id, associatedOnly: false, associatedScripts: [] };
	if (listedId === undefined) {
		return script;
	}
	const languagePlugins = findLanguagePlugins(plugins, input.id, listedId);
	if (languagePlugins.some(plugin => plugin.isAssociatedFileOnly?.(id, listedId))) {
		return { ...script, languageId: listedId, associatedOnly: true };
	}
	for (const languagePlugin of languagePlugins) {
		const associatedScripts = new Map<string, ScriptVersion<T>>();
		const root = languagePlugin.createVirtualCode?.(
			id,
			listedId,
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
			old?.generated?.languagePlugin === languagePlugin && old.languageId === listedId
				? old.generated.root
				: undefined,
		);
		if (root) {
			const embeddedCodes = new Map<string, VirtualCode>();
			for (const code of forEachEmbeddedCode(root)) {
				embeddedCodes.set(code.id, code);
			}
			return {
				...script,
				languageId: listedId,
				associatedScripts: [...associatedScripts.values()],
				generated: { root, languagePlugin, embeddedCodes },
			};
		}
	}
	return script;
}

/**
 * Whether `createSourceScript`, given `script` as the old version, returns it itself: nothing that it was made from changed.
 */
export function isUpToDate<T>(
	script: Omit<SourceScript<T>, 'generated'> & { generated?: unknown },
	plugins: LanguagePlugin<T>[],
	input: ScriptInput<T>,
	read?: (id: T) => ScriptInput<T> | undefined,
): boolean {
	const isTaken = script.generated || script.associatedOnly;
	return script.snapshot === input.snapshot
		&& script.languageId === (isTaken ? findListedId(plugins, input) : resolveVersion(plugins, input).languageId)
		&& script.associatedScripts.every(associated => {
			const input = read?.(associated.id);
			return input
				&& associated.snapshot === input.snapshot
				&& associated.languageId === resolveVersion(plugins, input).languageId;
		});
}

/** With the language that a script has if no plugin takes it. An editor also has IDs that no plugin lists, as `jsonc`. */
function resolveVersion<T>(plugins: LanguagePlugin<T>[], input: ScriptInput<T>): ScriptVersion<T> {
	const { id, snapshot } = input;
	const languageId = input.languageId ?? findListedId(plugins, input) ?? resolveFileLanguageId(String(id))
		?? 'plaintext';
	return { id, languageId, snapshot };
}

/**
 * The language as which the plugins are given a script: the one that the host gives, if a plugin lists it, else the one that
 * is listed with the longest extension that the file name has.
 */
function findListedId(plugins: LanguagePlugin<any>[], { id, languageId }: ScriptInput): string | undefined {
	if (languageId !== undefined && plugins.some(plugin => Object.keys(plugin.languages).includes(languageId))) {
		return languageId;
	}
	const fileName = String(id);
	let listedId: string | undefined;
	let longest = -1;
	for (const { languages } of plugins) {
		for (const languageId in languages) {
			const length = getExtensionLength(fileName, languages[languageId]);
			if (length > longest) {
				longest = length;
				listedId = languageId;
			}
		}
	}
	return listedId;
}

/**
 * The plugins that list a language. If the file name has an extension that they list for it, those with the longest one:
 * `a.vue.md` is not for a plugin that lists `.md`, if another lists `.vue.md`.
 */
function findLanguagePlugins<T>(plugins: LanguagePlugin<T>[], id: T, languageId: string) {
	const lengths = new Map(
		plugins
			.filter(plugin => Object.keys(plugin.languages).includes(languageId))
			.map(plugin => [plugin, getExtensionLength(String(id), plugin.languages[languageId])]),
	);
	const longest = Math.max(...lengths.values());
	return [...lengths.keys()].filter(plugin => lengths.get(plugin) === longest);
}

/** The length of the longest of the extensions that the file name has, or -1. */
function getExtensionLength(fileName: string, extensions: readonly string[]) {
	let longest = -1;
	for (const extension of extensions) {
		if (extension.length > longest && fileName.endsWith(extension)) {
			longest = extension.length;
		}
	}
	return longest;
}

export function* forEachEmbeddedCode(virtualCode: VirtualCode): Generator<VirtualCode> {
	yield virtualCode;
	if (virtualCode.embeddedCodes) {
		for (const embeddedCode of virtualCode.embeddedCodes) {
			yield* forEachEmbeddedCode(embeddedCode);
		}
	}
}
