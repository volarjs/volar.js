// A server with a language plugin that throws for the language `invalid`, and a service plugin that cannot answer for `edited`.
const { createConnection, createServer, createSimpleProject, LSPErrorCodes } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

connection.onInitialize(params =>
	server.initialize(
		params,
		createSimpleProject([{
			languages: { invalid: [] },
			createVirtualCode() {
				throw new Error('no virtual code');
			},
		}]),
		[{
			capabilities: {
				hoverProvider: true,
				diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
			},
			create() {
				const answer = (document, result) => {
					if (document.languageId === 'edited') {
						throw Object.assign(new Error('edited after the request'), { code: LSPErrorCodes.ContentModified });
					}
					return result;
				};
				return {
					provideHover: document => answer(document, { contents: 'hover' }),
					provideDiagnostics: document => answer(document, []),
				};
			},
		}],
	)
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);
