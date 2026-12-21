import {
	createScriptReader,
	FileMap,
	type LanguagePlugin,
	type ScriptInput,
	type ScriptVersion,
	type SourceScript,
} from '@volar/language-core';
import type { TypeScriptServiceScript } from '../..';

/**
 * Gives the code that TypeScript has for a file, if a language plugin generates it.
 *
 * - `serviceScript`: that code.
 * - `targetScript`: the script it is generated from, which TypeScript knows by its file name.
 * - `sourceScript`: the file itself: the target, or a script associated with it, in the version the code was generated from.
 *
 * A file that exists only for others to be generated from, and that none is, is its own target without a service script.
 */
export type ServiceScriptReader = (fileName: string) =>
	| [serviceScript: TypeScriptServiceScript, targetScript: SourceScript<string>, sourceScript: ScriptVersion<string>]
	| [serviceScript: undefined, targetScript: SourceScript<string>, sourceScript: ScriptVersion<string>]
	| [serviceScript: undefined, targetScript: undefined, sourceScript: undefined];

/** What a TypeScript plugin and `runTsc` give the `setup` of an author of language plugins. */
export interface SetupContext {
	/** The current version of a file, with the code that a language plugin generated from it. */
	getScript: (fileName: string) => SourceScript<string> | undefined;
	getServiceScript: ServiceScriptReader;
}

/**
 * The scripts of a TypeScript program or language service, each kept in its last version.
 *
 * `read` gives the current text of a file, from what TypeScript itself reads.
 */
export function createServiceScripts(
	languagePlugins: LanguagePlugin<string>[],
	read: (fileName: string) => ScriptInput<string> | undefined,
	useCaseSensitiveFileNames: boolean,
): SetupContext {
	const scripts = new FileMap<SourceScript<string>>(useCaseSensitiveFileNames);
	const readScript = createScriptReader(languagePlugins, read, scripts);
	// The scripts whose code is generated from a script too, by that script.
	const associatedToTargets = new FileMap<FileMap<true>>(useCaseSensitiveFileNames);

	return { getScript, getServiceScript };

	function getScript(fileName: string) {
		const old = scripts.get(fileName);
		const script = readScript(fileName);
		if (script !== old) {
			for (const { id } of old?.associatedScripts ?? []) {
				associatedToTargets.get(id)?.delete(fileName);
			}
			for (const { id } of script?.associatedScripts ?? []) {
				let targets = associatedToTargets.get(id);
				if (!targets) {
					associatedToTargets.set(id, targets = new FileMap(useCaseSensitiveFileNames));
				}
				targets.set(fileName, true);
			}
		}
		return script;
	}

	function getServiceScript(fileName: string): ReturnType<ServiceScriptReader> {
		for (const targetFileName of [...associatedToTargets.get(fileName)?.keys() ?? []]) {
			const target = getScript(targetFileName);
			const serviceScript = target && toServiceScript(target);
			// Not among them any more if the target is another version now.
			const source = target?.associatedScripts.find(({ id }) =>
				scripts.normalizeId(id) === scripts.normalizeId(fileName)
			);
			if (serviceScript && source) {
				return [serviceScript, target, source];
			}
		}
		const script = getScript(fileName);
		if (script?.associatedOnly) {
			return [undefined, script, script];
		}
		const serviceScript = script && toServiceScript(script);
		return serviceScript ? [serviceScript, script, script] : [undefined, undefined, undefined];
	}
}

function toServiceScript({ generated }: SourceScript<string>) {
	return generated?.languagePlugin.typescript?.getServiceScript(generated.root);
}
