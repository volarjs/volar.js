// A server with a language plugin whose mappings overlap for the language `invalid`.
const { SpanMapKind } = require('@volar/language-service');
const { createConnection, createServer, createSimpleProject } = require('../../node');

const languagePlugin = {
	createVirtualCode(_fileName, text) {
		const segment = { virtualStart: 0, virtualEnd: 2, originalStart: 0, originalEnd: 2, kind: SpanMapKind.Verbatim };
		return {
			embeddedCodes: [{
				id: 'code',
				languageId: 'generated',
				text,
				mappings: [segment, { ...segment, virtualStart: 1, virtualEnd: 3 }],
			}],
		};
	},
};

const connection = createConnection();
const server = createServer(connection);

connection.listen();

connection.onInitialize(params =>
	server.initialize(
		params,
		createSimpleProject(({ languageId }) => languageId === 'invalid' ? languagePlugin : undefined),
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
