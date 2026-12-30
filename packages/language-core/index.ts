export { Mapping, SourceMap } from '@volar/source-map';
export * from './lib/editor';
export * from './lib/linkedCodeMap';
export * from './lib/maps';
export * from './lib/types';
export * from './lib/utils';

import type {
	CodegenContext,
	IScriptSnapshot,
	LanguagePlugin,
	ScriptInput,
	ScriptVersion,
	SourceScript,
	VirtualCode,
} from './lib/types';
import { resolveFileLanguageId } from './lib/utils';

const noScripts: ReadonlyMap<string, never> = new Map<string, never>();

/**
 * The function that gives the current version of a script, for a host that keeps the versions in `scripts`.
 *
 * `read` gives what a script is now, from the documents of the host. A script is generated again only when that, or what
 * `read` gives of a script associated with it, has changed.
 *
 * `asId` gives the ID that the host has for a file name: a language plugin asks for associated scripts by file name.
 *
 * The last version of a script stays in `scripts` until it is read again: the host deletes a file from there that it is done
 * with, as one that was closed.
 *
 * `version` asks for the script with a text that it had before, or as another language, instead of what `read` gives for it. It
 * does not replace the current version in `scripts`, and is generated once, however many requests ask for it.
 */
export function createScriptReader<T>(
	plugins: LanguagePlugin[],
	read: (id: T) => ScriptInput<T> | undefined,
	asId: (fileName: string) => T,
	scripts: Map<T, SourceScript<T>>,
): (id: T, version?: Pick<ScriptInput, 'snapshot' | 'languageId'>) => SourceScript<T> | undefined {
	assertLanguagePlugins(plugins);
	const readFile = (fileName: string) => read(asId(fileName));
	const requested = new WeakMap<IScriptSnapshot, SourceScript<T>>();
	return (id, version) => {
		const current = read(id);
		if (!current) {
			scripts.delete(id);
			return;
		}
		const last = scripts.get(id);
		if (!version) {
			const script = createSourceScript(plugins, current, readFile, last);
			scripts.set(id, script);
			return script;
		}
		const { snapshot } = version;
		// `old` is never the current version: a plugin may move state from it to the result, which the next version is made with.
		const isCurrentRead = last?.snapshot === current.snapshot && snapshot !== current.snapshot;
		const known = requested.get(snapshot);
		const old = known?.fileName === current.fileName ? known : isCurrentRead ? undefined : last;
		const script = createSourceScript(plugins, { ...current, ...version }, readFile, old);
		requested.set(snapshot, script);
		if (!isCurrentRead) {
			scripts.set(id, script);
		}
		return script;
	};
}

/**
 * For a host that is given language plugins: throws if one of them has no `languages`, as one that is written for an earlier
 * version. It would never be asked for a file, and nobody would be told why.
 */
export function assertLanguagePlugins(plugins: LanguagePlugin[]) {
	// The types say that it is there: the plugin may have been written against others.
	const index = plugins.findIndex(({ languages }) => !(languages as LanguagePlugin['languages'] | undefined));
	if (index >= 0) {
		throw new Error(
			`Language plugin ${index + 1} of ${plugins.length} has no "languages": it is written for Volar 2.4 and needs `
				+ `an update, see https://github.com/volarjs/volar.js/blob/master/MIGRATION.md#language-plugins`,
		);
	}
}

/**
 * Makes a version of a script, with the code that the first plugin to take it generates.
 *
 * `readFile` gives the scripts that a plugin asks for to generate the code from them too.
 *
 * `old` is an earlier version of the same script, made with the same plugins, if the host kept one. It only saves time, and
 * gives the `id` and the `fileName`: it is returned itself if nothing changed since, and else given to the plugin that generated
 * it. It is not changed: a request that is not answered yet can still read it.
 */
export function createSourceScript<T>(
	plugins: LanguagePlugin[],
	input: ScriptInput<T>,
	readFile?: (fileName: string) => ScriptInput<T> | undefined,
	old?: SourceScript<T>,
): SourceScript<T> {
	if (old && isUpToDate(old, plugins, input, readFile)) {
		return old;
	}
	const { snapshot } = input;
	const { id, fileName } = old ?? input;
	const listedId = findListedId(plugins, input);
	const script = {
		...resolveVersion(plugins, input),
		id,
		fileName,
		associatedOnly: false,
		associatedScripts: noScripts,
	};
	if (listedId === undefined) {
		return script;
	}
	const languagePlugins = findLanguagePlugins(plugins, input.fileName, listedId);
	if (languagePlugins.some(plugin => plugin.isAssociatedFileOnly?.(fileName, listedId))) {
		return { ...script, languageId: listedId, associatedOnly: true };
	}
	// Also what is not there, and what a plugin asked for that then took nothing: the result depends on all of them.
	const associatedScripts = new Map<string, ScriptVersion<T> | undefined>();
	const ctx: CodegenContext = {
		getAssociatedScript(fileName) {
			const input = readFile?.(fileName);
			const associated = input && resolveVersion(plugins, input);
			associatedScripts.set(fileName, associated);
			return associated;
		},
	};
	for (const languagePlugin of languagePlugins) {
		const root = languagePlugin.createVirtualCode?.(
			fileName,
			listedId,
			snapshot,
			ctx,
			old?.generated?.languagePlugin === languagePlugin && old.languageId === listedId
				? old.generated.root
				: undefined,
		);
		if (root) {
			const embeddedCodes = getEmbeddedCodes(root);
			assertCodes(embeddedCodes.values(), fileName, snapshot);
			return {
				...script,
				languageId: listedId,
				associatedScripts,
				generated: { root, languagePlugin, embeddedCodes },
			};
		}
	}
	return { ...script, associatedScripts };
}

/** Throws for what the types refuse too, and for `mappings` that were forgotten: each answer would be at a wrong place. */
function assertCodes(codes: Iterable<VirtualCode>, fileName: string, snapshot: ScriptInput['snapshot']) {
	let sourceText: string | undefined;
	for (const code of codes) {
		if (!('text' in code)) {
			throw new Error(
				`The code "${
					(code as VirtualCode).id
				}" of ${fileName} has no "text", which replaces the "snapshot" of Volar 2.4, see `
					+ `https://github.com/volarjs/volar.js/blob/master/MIGRATION.md#language-plugins`,
			);
		}
		if (!code.mappings && code.text !== (sourceText ??= snapshot.getText(0, snapshot.getLength()))) {
			throw new Error(`The code "${code.id}" of ${fileName} has no "mappings", and its text is not that of the file.`);
		}
	}
}

/**
 * Whether `createSourceScript`, given `script` as the old version, returns it itself: nothing that it was made from changed.
 */
export function isUpToDate<T>(
	script: Omit<SourceScript<T>, 'generated'> & { generated?: unknown },
	plugins: LanguagePlugin[],
	input: ScriptInput<T>,
	readFile?: (fileName: string) => ScriptInput<T> | undefined,
): boolean {
	const isTaken = script.generated || script.associatedOnly;
	return script.snapshot === input.snapshot
		&& script.languageId === (isTaken ? findListedId(plugins, input) : resolveVersion(plugins, input).languageId)
		&& [...script.associatedScripts].every(([associatedFileName, associated]) => {
			const input = readFile?.(associatedFileName);
			return input && associated
				? associated.snapshot === input.snapshot
					&& associated.languageId === resolveVersion(plugins, input).languageId
				: !input && !associated;
		});
}

/** With the language that a script has if no plugin takes it. An editor also has IDs that no plugin lists, as `jsonc`. */
function resolveVersion<T>(plugins: LanguagePlugin[], input: ScriptInput<T>): ScriptVersion<T> {
	const { id, fileName, snapshot } = input;
	const languageId = input.languageId ?? findListedId(plugins, input) ?? resolveFileLanguageId(fileName) ?? 'plaintext';
	return { id, fileName, languageId, snapshot };
}

/**
 * The language as which the plugins are given a script: the one that the host gives, if a plugin lists it, else the one that
 * is listed with the longest extension that the file name has.
 */
function findListedId(plugins: LanguagePlugin[], { fileName, languageId }: ScriptInput): string | undefined {
	if (languageId !== undefined && plugins.some(plugin => Object.keys(plugin.languages).includes(languageId))) {
		return languageId;
	}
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
function findLanguagePlugins(plugins: LanguagePlugin[], fileName: string, languageId: string) {
	const lengths = new Map(
		plugins
			.filter(plugin => Object.keys(plugin.languages).includes(languageId))
			.map(plugin => [plugin, getExtensionLength(fileName, plugin.languages[languageId])]),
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

// A code is never changed, and neither is what is embedded in it.
const embeddedCodes = new WeakMap<VirtualCode, ReadonlyMap<string, VirtualCode>>();

/** The code itself and all that is embedded in it, by their IDs. Of those with the same ID, it has the first. */
export function getEmbeddedCodes(root: VirtualCode): ReadonlyMap<string, VirtualCode> {
	const known = embeddedCodes.get(root);
	if (known) {
		return known;
	}
	const codes = new Map<string, VirtualCode>();
	for (const code of forEachEmbeddedCode(root)) {
		if (!codes.has(code.id)) {
			codes.set(code.id, code);
		}
	}
	embeddedCodes.set(root, codes);
	return codes;
}

export function* forEachEmbeddedCode(virtualCode: VirtualCode): Generator<VirtualCode> {
	yield virtualCode;
	if (virtualCode.embeddedCodes) {
		for (const embeddedCode of virtualCode.embeddedCodes) {
			yield* forEachEmbeddedCode(embeddedCode);
		}
	}
}
