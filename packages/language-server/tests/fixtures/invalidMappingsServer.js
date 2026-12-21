// A server with a language plugin whose mappings overlap for the language `invalid`.
const { SpanMapKind } = require('@volar/language-service');
const { createConnection, createServer, createSimpleProject } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

connection.onInitialize(params =>
	server.initialize(
		params,
		createSimpleProject([{
			getLanguageId() {},
			createVirtualCode(_uri, languageId, snapshot) {
				if (languageId === 'invalid') {
					const segment = {
						virtualStart: 0,
						virtualEnd: 2,
						originalStart: 0,
						originalEnd: 2,
						kind: SpanMapKind.Verbatim,
					};
					return {
						id: 'root',
						languageId,
						snapshot,
						mappings: [segment, { ...segment, virtualStart: 1, virtualEnd: 3 }],
					};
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
