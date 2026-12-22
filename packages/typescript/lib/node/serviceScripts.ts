import {
	assertLanguagePlugins,
	createSourceScript,
	FileMap,
	forEachEmbeddedCode,
	isUpToDate,
	type LanguagePlugin,
	type ScriptDiagnostic,
	type ScriptInput,
	type ScriptVersion,
	type SourceScript,
	type VirtualCode,
} from '@volar/language-core';
import type { TypeScriptServiceScript } from '../..';
import { createTextSnapshot } from './utils';

/**
 * A file as TypeScript has it. Of the code generated from it, that is the service script and the errors, copied from what the
 * plugin returned; `getScript` gives the rest.
 */
export interface TargetScript extends ScriptVersion<string> {
	readonly associatedOnly: boolean;
	/** The scripts that the code was generated from too, in the version that was used. */
	readonly associatedScripts: ReadonlyMap<string, ScriptVersion<string> | undefined>;
	readonly generated?: {
		readonly languagePlugin: LanguagePlugin;
		readonly serviceScript: TypeScriptServiceScript | undefined;
		/** The errors that the plugin found in the file, at its own positions. */
		readonly diagnostics: readonly ScriptDiagnostic[];
	};
}

/**
 * Gives the code that TypeScript has for a file, if a language plugin generates it.
 *
 * - `serviceScript`: that code.
 * - `targetScript`: the script it is generated from, which TypeScript knows by its file name.
 * - `sourceScript`: the file itself: the target, or a script associated with it that the code has mappings for, in the version
 *   the code was generated from.
 *
 * A file that exists only for others to be generated from, and that none is, is its own target without a service script.
 *
 * In a TypeScript plugin, a file that an earlier plugin of the project generates code for has none of this one.
 */
export type ServiceScriptReader = (fileName: string) =>
	| [serviceScript: TypeScriptServiceScript, targetScript: TargetScript, sourceScript: ScriptVersion<string>]
	| [serviceScript: undefined, targetScript: TargetScript, sourceScript: ScriptVersion<string>]
	| [serviceScript: undefined, targetScript: undefined, sourceScript: undefined];

/** What a TypeScript plugin and `runTsc` give the `setup` of an author of language plugins. */
export interface SetupContext {
	/**
	 * The current version of a file, with the code that a language plugin generated from it.
	 *
	 * That code is kept while the file is open in the editor. For another file it is generated again when `generated.root`
	 * or `generated.embeddedCodes` is read, from the same version, and stays until the request is over: `getServiceScript`
	 * is enough to map positions, and costs nothing.
	 */
	getScript: (fileName: string) => SourceScript<string> | undefined;
	getServiceScript: ServiceScriptReader;
}

export interface ServiceScripts extends SetupContext {
	getTargetScript: (fileName: string) => TargetScript | undefined;
	/** Drops the code kept for files that are not open any more. */
	releaseClosedFiles: () => void;
	/** Drops the files that are not used any more. One that is read again is read as a new one. */
	releaseUnusedFiles: (isUsed: (fileName: string) => boolean) => void;
}

interface StoredScript {
	readonly target: TargetScript;
	readonly script: SourceScript<string>;
	/** All of the generated code, as long as the file is open. */
	root: VirtualCode | undefined;
}

// The scripts that the projects with the same plugins share, by the snapshot of the file: found by one plugin after the other.
interface SharedScripts {
	next: WeakMap<LanguagePlugin, SharedScripts>;
	scripts: WeakMap<ScriptInput['snapshot'], StoredScript>;
}
const sharedScripts: SharedScripts = { next: new WeakMap(), scripts: new WeakMap() };

function getSharedScripts(languagePlugins: LanguagePlugin[]) {
	return languagePlugins.reduce((node, plugin) => {
		let next = node.next.get(plugin);
		if (!next) {
			node.next.set(plugin, next = { next: new WeakMap(), scripts: new WeakMap() });
		}
		return next;
	}, sharedScripts).scripts;
}

/**
 * The scripts of a TypeScript program or language service, each kept in its last version.
 *
 * `readSnapshot` gives the current text of a file, from what TypeScript itself reads. All that a plugin generated is kept only for
 * the files that are open, where the next version is generated from it: it is several times the size of the service script,
 * which is what TypeScript reads of all others.
 *
 * Projects with the same plugins share the scripts of the same snapshot.
 */
export function createServiceScripts(
	languagePlugins: LanguagePlugin[],
	readSnapshot: (fileName: string) => ScriptInput['snapshot'] | undefined,
	useCaseSensitiveFileNames: boolean,
	isOpen: (fileName: string) => boolean = () => false,
): ServiceScripts {
	assertLanguagePlugins(languagePlugins);
	const scripts = new FileMap<StoredScript>(useCaseSensitiveFileNames);
	const openScripts = new Map<string, StoredScript>();
	// The scripts whose service script has mappings for a script associated with them, by that script.
	const associatedToTargets = new FileMap<FileMap<true>>(useCaseSensitiveFileNames);
	const shared = getSharedScripts(languagePlugins);

	return {
		getScript: fileName => readScript(fileName)?.script,
		getTargetScript: fileName => readScript(fileName)?.target,
		getServiceScript,
		releaseClosedFiles,
		releaseUnusedFiles,
	};

	function read(fileName: string): ScriptInput<string> | undefined {
		const snapshot = readSnapshot(fileName);
		return snapshot && { id: fileName, fileName, snapshot };
	}

	function readScript(fileName: string) {
		const old = scripts.get(fileName);
		const input = read(fileName);
		const stored = input && (
			old && isUpToDate(old.target, languagePlugins, input, read)
				? old
				: getSharedScript(input) ?? createScript(input, old)
		);
		if (stored !== old) {
			replaceScript(fileName, old, stored);
		}
		if (stored?.target.generated && !openScripts.has(fileName)) {
			if (isOpen(fileName)) {
				openScripts.set(fileName, stored);
				stored.root ??= stored.script.generated!.root;
			}
			else {
				stored.root = undefined;
			}
		}
		return stored;
	}

	function replaceScript(fileName: string, old: StoredScript | undefined, stored: StoredScript | undefined) {
		for (const { id } of getMappedScripts(old?.target)) {
			const targets = associatedToTargets.get(id);
			targets?.delete(fileName);
			if (!targets?.size) {
				associatedToTargets.delete(id);
			}
		}
		for (const { id } of getMappedScripts(stored?.target)) {
			let targets = associatedToTargets.get(id);
			if (!targets) {
				associatedToTargets.set(id, targets = new FileMap(useCaseSensitiveFileNames));
			}
			targets.set(fileName, true);
		}
		if (stored) {
			scripts.set(fileName, stored);
		}
		else {
			scripts.delete(fileName);
		}
		// The snapshot, and with it the script, can stay longer: tsserver keeps the last ones of an edited file.
		if (old) {
			old.root = undefined;
		}
		openScripts.delete(fileName);
	}

	function getSharedScript(input: ScriptInput<string>) {
		const stored = shared.get(input.snapshot);
		return stored?.target.id === input.id && isUpToDate(stored.target, languagePlugins, input) ? stored : undefined;
	}

	function createScript(input: ScriptInput<string>, old: StoredScript | undefined) {
		const script = createSourceScript(
			languagePlugins,
			input,
			read,
			old?.root ? old.script : undefined,
		);
		const stored = storeScript(languagePlugins, script);
		if (isOpen(input.id)) {
			stored.root = script.generated?.root;
		}
		// Another project may have other associated scripts, or none.
		if (!script.associatedScripts.size) {
			shared.set(input.snapshot, stored);
		}
		return stored;
	}

	function releaseClosedFiles() {
		for (const [fileName, stored] of openScripts) {
			if (!isOpen(fileName)) {
				openScripts.delete(fileName);
				stored.root = undefined;
			}
		}
	}

	function releaseUnusedFiles(isUsed: (fileName: string) => boolean) {
		for (const fileName of [...scripts.keys()]) {
			if (!isUsed(fileName)) {
				replaceScript(fileName, scripts.get(fileName), undefined);
			}
		}
	}

	function getServiceScript(fileName: string): ReturnType<ServiceScriptReader> {
		for (const targetFileName of [...associatedToTargets.get(fileName)?.keys() ?? []]) {
			const target = readScript(targetFileName)?.target;
			const serviceScript = target?.generated?.serviceScript;
			// Not among them any more if the target is another version now.
			const source = getMappedScripts(target).find(({ id }) =>
				scripts.normalizeId(id) === scripts.normalizeId(fileName)
			);
			if (serviceScript && source) {
				return [serviceScript, target, source];
			}
		}
		const target = readScript(fileName)?.target;
		if (target?.associatedOnly) {
			return [undefined, target, target];
		}
		const serviceScript = target?.generated?.serviceScript;
		return target && serviceScript ? [serviceScript, target, target] : [undefined, undefined, undefined];
	}
}

/**
 * The associated scripts that TypeScript has the service script of `target` for. A plugin can also only read a script: that
 * one stays what it is, with its own errors.
 */
function getMappedScripts(target: TargetScript | undefined) {
	const mappings = target?.generated?.serviceScript?.code.associatedScriptMappings;
	const associatedScripts = mappings ? [...target.associatedScripts.values()] : [];
	return associatedScripts.filter((script): script is ScriptVersion<string> =>
		!!script && mappings!.has(script.fileName)
	);
}

/**
 * What is kept of a script. No function made here refers to `script`, or the code the plugin returned would stay with it.
 */
function storeScript(
	languagePlugins: LanguagePlugin[],
	{ id, fileName, languageId, snapshot, associatedOnly, associatedScripts, generated }: SourceScript<string>,
) {
	return createStoredScript(
		languagePlugins,
		{
			id,
			fileName,
			languageId,
			snapshot,
			associatedOnly,
			associatedScripts,
			generated: generated && {
				languagePlugin: generated.languagePlugin,
				serviceScript: copyServiceScript(generated.languagePlugin.typescript?.getServiceScript(generated.root)),
				diagnostics: copyDiagnostics(generated.root.diagnostics),
			},
		},
	);
}

function createStoredScript(
	languagePlugins: LanguagePlugin[],
	target: TargetScript,
): StoredScript {
	let lastRoot: WeakRef<VirtualCode> | undefined;
	const { id, fileName, languageId, snapshot, associatedOnly, associatedScripts } = target;
	const stored: StoredScript = {
		target,
		script: {
			id,
			fileName,
			languageId,
			snapshot,
			associatedOnly,
			associatedScripts,
			generated: target.generated && {
				languagePlugin: target.generated.languagePlugin,
				get root() {
					let root = stored.root ?? lastRoot?.deref();
					if (!root) {
						root = createSourceScript(
							languagePlugins,
							{ id, fileName, languageId, snapshot },
							fileName => associatedScripts.get(fileName),
						).generated?.root;
						if (!root) {
							throw new Error(
								`The language plugin generated code from ${fileName} once, and then none from the same version.`,
							);
						}
						// Keeps it until the job is over, in which tsserver answers a request.
						lastRoot = new WeakRef(root);
					}
					return root;
				},
				get embeddedCodes() {
					return getEmbeddedCodes(this.root);
				},
			},
		},
		root: undefined,
	};
	return stored;
}

const embeddedCodes = new WeakMap<VirtualCode, ReadonlyMap<string, VirtualCode>>();

function getEmbeddedCodes(root: VirtualCode) {
	let codes = embeddedCodes.get(root);
	if (!codes) {
		embeddedCodes.set(root, codes = new Map([...forEachEmbeddedCode(root)].map(code => [code.id, code])));
	}
	return codes;
}

function copyDiagnostics(diagnostics: readonly ScriptDiagnostic[] = []): readonly ScriptDiagnostic[] {
	return diagnostics.map(({ messageText, start, length, code }) => ({ messageText, start, length, code }));
}

function copyServiceScript(serviceScript: TypeScriptServiceScript | undefined): TypeScriptServiceScript | undefined {
	if (!serviceScript) {
		return;
	}
	const { id, languageId, snapshot, mappings, associatedScriptMappings, linkedCodeMappings } = serviceScript.code;
	return {
		...serviceScript,
		code: {
			id,
			languageId,
			snapshot: createTextSnapshot(snapshot.getText(0, snapshot.getLength())),
			mappings,
			associatedScriptMappings,
			linkedCodeMappings,
		},
	};
}
