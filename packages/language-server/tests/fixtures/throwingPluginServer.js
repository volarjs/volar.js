// A server with a language plugin that throws for the language `invalid`.
const { createConnection, createServer, createSimpleProject } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

connection.onInitialize(params =>
	server.initialize(
		params,
		createSimpleProject([{
			getLanguageId() {},
			createVirtualCode(_uri, languageId) {
				if (languageId === 'invalid') {
					throw new Error('no virtual code');
				}
			},
		}]),
		[{
			capabilities: {
				hoverProvider: true,
				diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
			},
			create() {
				return { provideHover: () => ({ contents: 'hover' }) };
			},
		}],
	)
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);
