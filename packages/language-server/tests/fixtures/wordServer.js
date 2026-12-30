// A server whose only plugin answers every request with the words of the document that it is given, and where they are.
// For `reversed`, it is given a document that was generated: the words of the file in the other direction.
const { createConnection, createServer, createSimpleProject } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

let generated = 0;

const project = createSimpleProject([{
	languages: { reversed: [] },
	createVirtualCode(_fileName, _languageId, snapshot) {
		generated++;
		const words = [...snapshot.getText(0, snapshot.getLength()).matchAll(/\w+/g)].reverse();
		let text = '';
		const mappings = words.map(({ index, 0: word }) => {
			const mapping = {
				sourceOffsets: [index],
				generatedOffsets: [text.length],
				lengths: [word.length],
				data: { completion: true, format: true, navigation: true, semantic: true, structure: true, verification: true },
			};
			text += word + '\n';
			return mapping;
		});
		return { id: 'root', languageId: 'words', text, mappings };
	},
}]);

let edits = Promise.resolve();

// The requests that follow wait for the language service until the client changed or closed documents this many times.
connection.onNotification('test/waitForEdits', count => {
	edits = new Promise(resolve => {
		const listeners = [server.documents.onDidChangeContent, server.documents.onDidClose].map(listen =>
			listen(() => {
				if (--count === 0) {
					listeners.forEach(listener => listener.dispose());
					resolve();
				}
			})
		);
	});
});

connection.onRequest('test/countGenerated', () => generated);

const triggerCharacters = ['.'];
const legend = { tokenTypes: ['variable'], tokenModifiers: [] };

connection.onInitialize(params =>
	server.initialize(params, {
		...project,
		async getLanguageService(uri) {
			await edits;
			return project.getLanguageService(uri);
		},
	}, [{
		capabilities: {
			autoInsertionProvider: { triggerCharacters },
			callHierarchyProvider: true,
			codeActionProvider: {},
			codeLensProvider: {},
			colorProvider: true,
			completionProvider: {},
			declarationProvider: true,
			definitionProvider: true,
			diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
			documentDropEditsProvider: true,
			documentFormattingProvider: true,
			documentHighlightProvider: true,
			documentLinkProvider: {},
			documentOnTypeFormattingProvider: { triggerCharacters },
			documentSymbolProvider: true,
			fileReferencesProvider: true,
			foldingRangeProvider: true,
			hoverProvider: true,
			implementationProvider: true,
			inlayHintProvider: {},
			inlineValueProvider: true,
			linkedEditingRangeProvider: true,
			monikerProvider: true,
			referencesProvider: true,
			renameProvider: { prepareProvider: true },
			selectionRangeProvider: true,
			semanticTokensProvider: { legend },
			signatureHelpProvider: { triggerCharacters },
			typeDefinitionProvider: true,
			typeHierarchyProvider: true,
		},
		create: () => createWordPlugin(),
	}])
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);

function createWordPlugin() {
	const getWords = (document, range = { start: { line: 0, character: 0 }, end: { line: Infinity, character: 0 } }) =>
		[...document.getText().matchAll(/\w+/g)]
			.filter(({ index, 0: word }) =>
				index + word.length >= document.offsetAt(range.start) && index <= document.offsetAt(range.end)
			)
			.map(({ index, 0: word }) => ({
				word,
				range: { start: document.positionAt(index), end: document.positionAt(index + word.length) },
			}));
	const at = (document, position) => getWords(document, { start: position, end: position })[0] ?? { word: 'none' };
	const toLink = document => ({ range }) => ({
		targetUri: document.uri,
		targetRange: range,
		targetSelectionRange: range,
	});
	const provideLinks = (document, position) => {
		const { word } = at(document, position);
		return getWords(document).filter(other => other.word === word).map(toLink(document));
	};
	const provideItems = (document, position) => {
		const { word, range } = at(document, position);
		return range && [{ name: word, kind: 12, uri: document.uri, range, selectionRange: range }];
	};
	const createTextEdit = ({ word, range }) => ({ range, newText: `(${word})` });
	return {
		provideAutoInsertSnippet: (document, position, change) =>
			`${change.text} in ${at(document, position).word}, ${at(document, document.positionAt(change.rangeOffset)).word}`,
		provideCallHierarchyItems: provideItems,
		provideCodeActions: (document, range) =>
			getWords(document, range).map(word => ({
				title: word.word,
				edit: { changes: { [document.uri]: [createTextEdit(word)] } },
			})),
		provideCodeLenses: document =>
			getWords(document).map(({ word, range }) => ({ range, command: { title: word, command: '' } })),
		provideColorPresentations: (document, _color, range) =>
			getWords(document, range).map(word => ({ label: word.word, textEdit: createTextEdit(word) })),
		provideCompletionItems(document, position) {
			const word = at(document, position);
			return word.range && { isIncomplete: false, items: [{ label: word.word, textEdit: createTextEdit(word) }] };
		},
		provideDeclaration: provideLinks,
		provideDefinition: provideLinks,
		provideDiagnostics: document => getWords(document).map(({ word, range }) => ({ message: word, range })),
		provideDocumentColors: document =>
			getWords(document).map(({ word, range }) => ({
				range,
				color: { red: word.length / 10, green: 0, blue: 0, alpha: 1 },
			})),
		provideDocumentDropEdits: (document, position) => ({ insertText: at(document, position).word }),
		provideDocumentFormattingEdits: (document, range) => getWords(document, range).map(createTextEdit),
		provideDocumentHighlights: (document, position) =>
			[at(document, position)].filter(({ range }) => range).map(({ range }) => ({ range })),
		provideDocumentLinks: document =>
			getWords(document).map(({ word, range }) => ({ range, target: `file:///${word}` })),
		provideDocumentSemanticTokens: (document, range) =>
			getWords(document, range).map(({ word, range: { start } }) => [start.line, start.character, word.length, 0, 0]),
		provideDocumentSymbols: document =>
			getWords(document).map(({ word, range }) => ({ name: word, kind: 12, range, selectionRange: range })),
		provideFileReferences: document => getWords(document).map(({ range }) => ({ uri: document.uri, range })),
		provideFoldingRanges: document =>
			getWords(document).map(({ range }) => ({ startLine: range.start.line, endLine: range.end.line })),
		provideHover(document, position) {
			const { word, range } = at(document, position);
			return { contents: word, range };
		},
		provideImplementation: provideLinks,
		provideInlayHints: (document, range) =>
			getWords(document, range).map(({ word, range }) => ({ label: word, position: range.end })),
		provideInlineValues: (document, range) =>
			getWords(document, range).map(({ word, range }) => ({ range, text: word })),
		provideLinkedEditingRanges(document, position) {
			const { range } = at(document, position);
			return range && { ranges: [range] };
		},
		provideMoniker: (
			document,
			position,
		) => [{ scheme: '', identifier: at(document, position).word, unique: 'document' }],
		provideOnTypeFormattingEdits: (document, position) =>
			[at(document, position)].filter(({ range }) => range).map(createTextEdit),
		provideReferences(document, position) {
			const { word } = at(document, position);
			return getWords(document).filter(other => other.word === word).map(({ range }) => ({ uri: document.uri, range }));
		},
		provideRenameEdits: (document, position) => ({
			changes: { [document.uri]: [createTextEdit(at(document, position))] },
		}),
		provideRenameRange(document, position) {
			const { word, range } = at(document, position);
			return range && { range, placeholder: word };
		},
		provideSelectionRanges: (document, positions) =>
			positions.map(position => ({ range: at(document, position).range })),
		provideSignatureHelp: (document, position) => ({ signatures: [{ label: at(document, position).word }] }),
		provideTypeDefinition: provideLinks,
		provideTypeHierarchyItems: provideItems,
	};
}
