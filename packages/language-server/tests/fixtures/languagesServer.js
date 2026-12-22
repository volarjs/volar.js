// A server backed by a TypeScript project, whose hover is the language that a file has.
const ts = require('typescript');
const { createConnection, createServer, createTypeScriptProject } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

connection.onInitialize(params =>
	server.initialize(
		params,
		createTypeScriptProject(ts, undefined, () => ({
			languagePlugins: [{ languages: { typescript: ['.ts'] } }, { languages: { page: ['.page.ts'] } }],
		})),
		[{
			capabilities: { hoverProvider: true },
			create: () => ({
				provideHover: document => ({ contents: document.languageId }),
			}),
		}],
	)
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);
