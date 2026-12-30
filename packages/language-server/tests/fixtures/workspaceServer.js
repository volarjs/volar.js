// A server with two projects that have the same files, as two that share some do. Each line of a file is a code of its own. A plugin
// answers for all of them: each line is a symbol and an error. It cannot answer when `edited` is searched for or resolved.
const { URI } = require('vscode-uri');
const { createConnection, createServer, createSimpleProject, LSPErrorCodes } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

const linePlugin = {
	languages: { plaintext: [] },
	createVirtualCode(_fileName, languageId, snapshot) {
		const text = snapshot.getText(0, snapshot.getLength());
		return {
			id: 'root',
			languageId,
			text,
			mappings: [],
			embeddedCodes: [...text.matchAll(/.+/g)].map(({ index, 0: line }) => ({
				id: `at ${index}`,
				languageId: 'line',
				text: `(${line})`,
				mappings: [{
					sourceOffsets: [index],
					generatedOffsets: [1],
					lengths: [line.length],
					data: {
						completion: true,
						format: true,
						navigation: true,
						semantic: true,
						structure: true,
						verification: true,
					},
				}],
			})),
		};
	},
};
const projects = [createSimpleProject([linePlugin]), createSimpleProject([linePlugin])];

let created = 0;

connection.onInitialize(params =>
	server.initialize(params, {
		setup: server => projects.forEach(project => project.setup(server)),
		getLanguageService: uri => projects[0].getLanguageService(uri),
		getExistingLanguageServices: () => projects.flatMap(project => project.getExistingLanguageServices()),
		reload: () => projects.forEach(project => project.reload()),
	}, [{
		capabilities: {
			diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: true },
			workspaceSymbolProvider: { resolveProvider: true },
		},
		create: createLinePlugin,
	}])
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);

function createLinePlugin(context) {
	const project = `project ${++created}`;
	const getLines = () =>
		server.documents.all()
			.flatMap(({ uri }) => {
				const script = context.getScript(URI.parse(uri));
				return script.generated.root.embeddedCodes.map(code =>
					context.getEmbeddedDocument(
						context.encodeEmbeddedDocumentUri(URI.parse(uri), code.id),
					).document
				);
			})
			.map(document => ({ document, line: document.getText().slice(1, -1), range: toRange(document) }));
	const toRange = document => ({
		start: document.positionAt(1),
		end: document.positionAt(document.getText().length - 1),
	});
	const assertNotEdited = text => {
		if (text === 'edited') {
			throw Object.assign(new Error('edited after the request'), { code: LSPErrorCodes.ContentModified });
		}
	};
	return {
		provideWorkspaceDiagnostics: () =>
			getLines().map(({ document, line, range }) => ({
				kind: 'full',
				uri: document.uri,
				version: document.version,
				items: [{ range, message: line }, { range, message: `${line} in ${project}` }],
			})),
		provideWorkspaceSymbols(query) {
			assertNotEdited(query);
			return getLines().filter(({ line }) => line.includes(query)).map(({ document, line, range }) => ({
				name: line,
				kind: 12,
				location: { uri: document.uri, range },
				data: `data of ${project}`,
			}));
		},
		resolveWorkspaceSymbol(symbol) {
			assertNotEdited(symbol.name);
			return { ...symbol, containerName: `${symbol.data}, resolved by ${project}` };
		},
	};
}
