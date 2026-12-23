// A server with a plugin that cannot answer any more, because the file was edited since the request.
const { createConnection, createServer, createSimpleProject, LSPErrorCodes } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

const answer = () => {
	throw Object.assign(new Error('edited after the request'), { code: LSPErrorCodes.ContentModified });
};

connection.onInitialize(params =>
	server.initialize(params, createSimpleProject(), [{
		capabilities: {
			hoverProvider: true,
			documentFormattingProvider: true,
			diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
		},
		create: () => ({
			provideHover: answer,
			provideDocumentFormattingEdits: answer,
			provideDiagnostics: answer,
		}),
	}])
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);
