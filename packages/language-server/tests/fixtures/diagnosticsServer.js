// A server that reports the text of each document as its only diagnostic.
const { createConnection, createServer, createSimpleProject } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

connection.onInitialize(params =>
	server.initialize(
		params,
		createSimpleProject([]),
		[{
			capabilities: {
				diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
			},
			create() {
				return {
					provideDiagnostics(document) {
						return [{
							range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
							message: document.getText(),
						}];
					},
				};
			},
		}],
	)
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);
