// A server that reports the text of each document as its only diagnostic, that of `slow` a while after it says that it is asked.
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
					async provideDiagnostics(document) {
						if (document.getText() === 'slow') {
							await connection.sendNotification('test/asked');
							await new Promise(resolve => setTimeout(resolve, 200));
						}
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
