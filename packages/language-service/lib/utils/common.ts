import type * as vscode from 'vscode-languageserver-protocol';

export function isInsideRange(parent: vscode.Range, child: vscode.Range) {
	if (child.start.line < parent.start.line) {
		return false;
	}
	if (child.end.line > parent.end.line) {
		return false;
	}
	if (child.start.line === parent.start.line && child.start.character < parent.start.character) {
		return false;
	}
	if (child.end.line === parent.end.line && child.end.character > parent.end.character) {
		return false;
	}
	return true;
}

export function isEqualRange(a: vscode.Range, b: vscode.Range) {
	return a.start.line === b.start.line
		&& a.start.character === b.start.character
		&& a.end.line === b.end.line
		&& a.end.character === b.end.character;
}

/** What an edit from `oldText` to `newText` replaced: the text between their common start and their common end. */
export function getTextChange(oldText: string, newText: string) {
	const shorter = Math.min(oldText.length, newText.length);
	let start = 0;
	while (start < shorter && oldText.charCodeAt(start) === newText.charCodeAt(start)) {
		start++;
	}
	let oldEnd = oldText.length;
	let newEnd = newText.length;
	while (oldEnd > start && newEnd > start && oldText.charCodeAt(oldEnd - 1) === newText.charCodeAt(newEnd - 1)) {
		oldEnd--;
		newEnd--;
	}
	return { start, oldEnd, newEnd };
}

export function sleep(ms: number) {
	return new Promise(resolve => setTimeout(resolve, ms));
}
