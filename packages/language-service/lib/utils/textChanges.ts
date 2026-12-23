import type * as vscode from 'vscode-languageserver-protocol';
import type { TextDocument } from 'vscode-languageserver-textdocument';

/** So many characters that are alike, white space apart, are taken for the same place in two texts. */
const anchorLength = 8;

/**
 * The edits that make `newText` of the text of `document`, in order: one for what is different between two characters that both have.
 *
 * White space is no such character, a formatter may change all of it. Where the other characters differ, the texts are together
 * again at the nearest anchor.
 */
export function getTextChanges(document: TextDocument, newText: string): vscode.TextEdit[] {
	const oldText = document.getText();
	const [oldCharacters, oldOffsets] = getCharacters(oldText);
	const [newCharacters, newOffsets] = getCharacters(newText);
	const edits: vscode.TextEdit[] = [];

	// the next characters, and in the texts the ends of the last ones that both have
	let oldIndex = 0;
	let newIndex = 0;
	let oldStart = 0;
	let newStart = 0;

	const passCharacter = () => {
		const oldOffset = oldOffsets[oldIndex++];
		const newOffset = newOffsets[newIndex++];
		addChange(oldOffset, newOffset);
		oldStart = oldOffset + 1;
		newStart = newOffset + 1;
	};
	const addChange = (oldEnd: number, newEnd: number) => {
		const length = Math.min(oldEnd - oldStart, newEnd - newStart);
		let start = 0;
		let end = 0;
		while (start < length && oldText[oldStart + start] === newText[newStart + start]) {
			start++;
		}
		if (oldStart + start === oldEnd && newStart + start === newEnd) {
			return;
		}
		while (start + end < length && oldText[oldEnd - end - 1] === newText[newEnd - end - 1]) {
			end++;
		}
		if (isInsidePair(oldText, oldStart + start) || isInsidePair(newText, newStart + start)) {
			start--;
		}
		if (isInsidePair(oldText, oldEnd - end) || isInsidePair(newText, newEnd - end)) {
			end--;
		}
		edits.push({
			range: { start: document.positionAt(oldStart + start), end: document.positionAt(oldEnd - end) },
			newText: newText.slice(newStart + start, newEnd - end),
		});
	};

	while (oldIndex < oldCharacters.length && oldCharacters[oldIndex] === newCharacters[newIndex]) {
		passCharacter();
	}
	let oldEnd = oldCharacters.length;
	let newEnd = newCharacters.length;
	while (oldIndex < oldEnd && newIndex < newEnd && oldCharacters[oldEnd - 1] === newCharacters[newEnd - 1]) {
		oldEnd--;
		newEnd--;
	}
	while (oldIndex < oldEnd && newIndex < newEnd) {
		if (oldCharacters[oldIndex] === newCharacters[newIndex]) {
			passCharacter();
			continue;
		}
		const anchor = findAnchor(oldCharacters.slice(oldIndex, oldEnd), newCharacters.slice(newIndex, newEnd));
		if (!anchor) {
			break;
		}
		oldIndex += anchor[0];
		newIndex += anchor[1];
	}
	oldIndex = oldEnd;
	newIndex = newEnd;
	while (oldIndex < oldCharacters.length) {
		passCharacter();
	}
	addChange(oldText.length, newText.length);

	return edits;
}

/** Where the anchor is that is the nearest to the starts of both texts. The time that it takes grows with the distance only. */
function findAnchor(oldText: string, newText: string): [oldIndex: number, newIndex: number] | undefined {
	for (let length = 32;; length *= 2) {
		const newIndices = new Map<string, number>();
		for (let i = Math.min(length, newText.length - anchorLength); i >= 0; i--) {
			newIndices.set(newText.slice(i, i + anchorLength), i);
		}
		let nearest: [number, number] | undefined;
		let distance = length;
		for (let i = 0; i <= Math.min(distance, oldText.length - anchorLength); i++) {
			const newIndex = newIndices.get(oldText.slice(i, i + anchorLength));
			if (newIndex !== undefined && i + newIndex <= distance) {
				nearest = [i, newIndex];
				distance = i + newIndex - 1;
			}
		}
		if (nearest || length >= oldText.length + newText.length) {
			return nearest;
		}
	}
}

function getCharacters(text: string): [characters: string, offsets: number[]] {
	const offsets: number[] = [];
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code !== 32 && (code < 9 || code > 13)) {
			offsets.push(i);
		}
	}
	return [text.replace(/[ \t-\r]+/g, ''), offsets];
}

/** Whether `offset` is in a line break or in a character, where a position cannot be. */
function isInsidePair(text: string, offset: number) {
	return /^(?:\r\n|[\ud800-\udbff][\udc00-\udfff])$/.test(text.slice(Math.max(offset - 1, 0), offset + 1));
}
