import { type Mapping, SourceMap } from '@volar/source-map';
import { LinkedCodeMap } from './linkedCodeMap';
import type { CodeMapping, LanguagePlugin, Mapper, VirtualCode } from './types';

/** What a mapper needs of a script: also a host that keeps less of a script than a `SourceScript` has it. */
export interface MappedScript {
	readonly fileName: string;
	readonly generated?: { readonly languagePlugin: LanguagePlugin };
}

// A code is never changed, so what is made of its mappings holds for as long as they are used.
const identityMappings = new WeakMap<VirtualCode, CodeMapping[]>();
const mappers = new WeakMap<CodeMapping[], Mapper>();
const linkedCodeMaps = new WeakMap<Mapping[], LinkedCodeMap>();

export const defaultMapperFactory = (mappings: CodeMapping[]): Mapper => new SourceMap(mappings);

/** The mappings between `code` and the script that it was generated from, also if the plugin left them out. */
export function getMappings(code: VirtualCode): CodeMapping[] {
	if (code.mappings) {
		return code.mappings;
	}
	let mappings = identityMappings.get(code);
	if (!mappings) {
		mappings = [{
			sourceOffsets: [0],
			generatedOffsets: [0],
			lengths: [code.text.length],
			data: { verification: true, completion: true, semantic: true, navigation: true, structure: true, format: true },
		}];
		identityMappings.set(code, mappings);
	}
	return mappings;
}

/**
 * Maps between `code`, generated from `script`, and the script itself, or else the script associated with it that has
 * the file name `sourceFileName`.
 */
export function getMapper(script: MappedScript, code: VirtualCode, sourceFileName = script.fileName): Mapper {
	const mappings = sourceFileName === script.fileName
		? getMappings(code)
		: code.associatedScriptMappings?.get(sourceFileName) ?? [];
	let mapper = mappers.get(mappings);
	if (!mapper) {
		mapper = script.generated?.languagePlugin.createMapper?.(mappings) ?? defaultMapperFactory(mappings);
		mappers.set(mappings, mapper);
	}
	return mapper;
}

/**
 * The mapper of `code` for `script`, that it was generated from, and those for each script it has mappings for too.
 */
export function* getMappers(
	script: MappedScript,
	code: VirtualCode,
): Generator<[sourceFileName: string, mapper: Mapper]> {
	yield [script.fileName, getMapper(script, code)];
	for (const sourceFileName of code.associatedScriptMappings?.keys() ?? []) {
		if (sourceFileName !== script.fileName) {
			yield [sourceFileName, getMapper(script, code, sourceFileName)];
		}
	}
}

export function getLinkedCodeMap({ linkedCodeMappings }: VirtualCode): LinkedCodeMap | undefined {
	if (!linkedCodeMappings) {
		return;
	}
	let map = linkedCodeMaps.get(linkedCodeMappings);
	if (!map) {
		linkedCodeMaps.set(linkedCodeMappings, map = new LinkedCodeMap(linkedCodeMappings));
	}
	return map;
}
