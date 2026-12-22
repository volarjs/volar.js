import { isDefinitionEnabled } from '@volar/language-core';
import type * as ts from 'typescript';
import type { ServiceScriptReader } from './serviceScripts';
import { toSourceOffset } from './transform';

const inlineSourceMapPrefix = '//# sourceMappingURL=data:application/json;base64,';
const inlineSourceMapRegex = /\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]*)(\s*)$/;

/**
 * tsc prints the code generated for a plugin file, so the source maps it emits for one hold positions in that
 * code and, with `inlineSources`, its text. Moves each of their entries to the position in the plugin file that
 * the plugin's mappings give, leaves it without a source position where they give none, and puts in the text of
 * the plugin file. Output that no plugin file contributes to is returned as it is.
 */
export function transformEmittedFile(
	ts: typeof import('typescript'),
	getServiceScript: ServiceScriptReader,
	fileName: string,
	text: string,
	sourceFiles: readonly ts.SourceFile[] | undefined,
) {
	const pluginFiles = sourceFiles?.filter(sourceFile => getServiceScript(sourceFile.fileName)[0]) ?? [];
	if (!pluginFiles.length) {
		return text;
	}
	if (fileName.endsWith('.map')) {
		return transformSourceMap(ts, getServiceScript, text, pluginFiles);
	}
	const inlineSourceMap = inlineSourceMapRegex.exec(text);
	if (inlineSourceMap) {
		const { base64encode, base64decode } = ts.sys;
		if (!base64encode || !base64decode) {
			throw new Error(`Cannot map the inline source map of ${fileName}: ts.sys has no base64 encoder.`);
		}
		const sourceMap = transformSourceMap(ts, getServiceScript, base64decode(inlineSourceMap[1]), pluginFiles);
		return text.slice(0, inlineSourceMap.index) + inlineSourceMapPrefix + base64encode(sourceMap) + inlineSourceMap[2];
	}
	return text;
}

function transformSourceMap(
	ts: typeof import('typescript'),
	getServiceScript: ServiceScriptReader,
	text: string,
	pluginFiles: ts.SourceFile[],
) {
	const sourceMap = JSON.parse(text);
	const sources = (sourceMap.sources as string[]).map(source => {
		const matches = pluginFiles.filter(pluginFile => isSourceOf(source, pluginFile.fileName));
		if (matches.length > 1) {
			throw new Error(
				`Source map source ${source} matches more than one file: ${matches.map(f => f.fileName).join(', ')}`,
			);
		}
		if (!matches.length) {
			return;
		}
		const [serviceScript, targetScript, sourceScript] = getServiceScript(matches[0].fileName);
		return {
			virtualFile: matches[0],
			serviceScript: serviceScript!,
			targetScript: targetScript!,
			sourceScript: sourceScript!,
			// tsc's `getLineAndCharacterOfPosition` reads only `text`; the other member is the language service's.
			sourceFileLike: {
				text: sourceScript!.snapshot.getText(0, sourceScript!.snapshot.getLength()),
			} as ts.SourceFileLike,
		};
	});
	if (sources.every(source => !source)) {
		return text;
	}
	const lines = decodeMappings(sourceMap.mappings);
	for (const segments of lines) {
		for (let i = 0; i < segments.length; i++) {
			const segment = segments[i];
			const source = segment.length >= 4 ? sources[segment[1]] : undefined;
			if (!source) {
				continue;
			}
			const virtualOffset = getOffsetInFile(ts, source.virtualFile, segment[2], segment[3]);
			const sourceOffset = virtualOffset !== undefined
				? toSourceOffset(
					source.sourceScript,
					source.serviceScript,
					source.targetScript,
					virtualOffset,
					isDefinitionEnabled,
				)
				: undefined;
			if (sourceOffset) {
				const { line, character } = ts.getLineAndCharacterOfPosition(source.sourceFileLike, sourceOffset[1]);
				segment[2] = line;
				segment[3] = character;
			}
			else {
				segments[i] = [segment[0]];
			}
		}
	}
	sourceMap.mappings = encodeMappings(lines);
	if (sourceMap.sourcesContent) {
		sources.forEach((source, i) => {
			if (source && typeof sourceMap.sourcesContent[i] === 'string') {
				sourceMap.sourcesContent[i] = source.sourceFileLike.text;
			}
		});
	}
	return JSON.stringify(sourceMap);
}

/**
 * The offset of a position in a source map entry tsc emitted for the file, or none where the position is not in it.
 * tsc gives a node it reuses from another file, such as a type node in a declaration, its position in that file,
 * read as a position in this one, so it can lie past the end of a line or of the text.
 */
function getOffsetInFile(ts: typeof import('typescript'), file: ts.SourceFile, line: number, character: number) {
	const lastLine = ts.getLineAndCharacterOfPosition(file, file.text.length).line;
	if (line > lastLine) {
		return;
	}
	const lineStart = ts.getPositionOfLineAndCharacter(file, line, 0);
	const lineEnd = line < lastLine ? ts.getPositionOfLineAndCharacter(file, line + 1, 0) - 1 : file.text.length;
	if (lineStart + character > lineEnd) {
		return;
	}
	return lineStart + character;
}

/**
 * Whether a `sources` entry names the file. tsc writes it relative to a directory it computes internally (the
 * output's, `mapRoot`'s or the common source directory), so it is matched as a path suffix of the file name.
 */
function isSourceOf(source: string, fileName: string) {
	const relativePath = source.replace(/^file:\/\/\/?/, '').replace(/^(?:\.\.?\/)+/, '');
	return fileName === relativePath || fileName.endsWith('/' + relativePath);
}

// Source map v3 mappings: lines separated by `;`, segments by `,`, each a list of base64 VLQ fields relative to
// the previous segment (the generated column only within a line).
const base64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeMappings(mappings: string) {
	const state = [0, 0, 0, 0, 0];
	return mappings.split(';').map(line => {
		state[0] = 0;
		return line.split(',').filter(Boolean).map(segment => {
			const fields: number[] = [];
			let value = 0;
			let shift = 0;
			for (const char of segment) {
				const digit = base64Chars.indexOf(char);
				value += (digit & 31) << shift;
				if (digit & 32) {
					shift += 5;
				}
				else {
					fields.push(state[fields.length] += value & 1 ? -(value >>> 1) : value >>> 1);
					value = 0;
					shift = 0;
				}
			}
			return fields;
		});
	});
}

function encodeMappings(lines: number[][][]) {
	const state = [0, 0, 0, 0, 0];
	return lines.map(segments => {
		state[0] = 0;
		return segments.map(fields =>
			fields.map((field, i) => {
				let value = field - state[i];
				state[i] = field;
				value = value < 0 ? (-value << 1) | 1 : value << 1;
				let encoded = '';
				do {
					const digit = value & 31;
					value >>>= 5;
					encoded += base64Chars[value ? digit | 32 : digit];
				}
				while (value);
				return encoded;
			}).join('')
		).join(',');
	}).join(';');
}
