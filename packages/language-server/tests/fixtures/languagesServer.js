// A server whose hover is the language that a file has. That of a `.named` is its file name, with `+` if it is generated from
// the `.named.more` beside it too. The server is backed by a TypeScript project, if it is not to be a simple one.
const ts = require('typescript');
const { createConnection, createServer, createSimpleProject, createTypeScriptProject } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

const languagePlugins = [
	{ languages: { typescript: ['.ts'] } },
	{ languages: { page: ['.page.ts'] } },
	{
		languages: { named: ['.named'] },
		createVirtualCode: (fileName, _languageId, snapshot, { getAssociatedScript }) => ({
			id: 'root',
			languageId: fileName + (getAssociatedScript(`${fileName}.more`) ? '+' : ''),
			snapshot,
			mappings: [{
				sourceOffsets: [0],
				generatedOffsets: [0],
				lengths: [snapshot.getLength()],
				data: { semantic: true },
			}],
		}),
	},
];

connection.onInitialize(params =>
	server.initialize(
		params,
		params.initializationOptions.simple
			? createSimpleProject(languagePlugins)
			: createTypeScriptProject(ts, undefined, () => ({ languagePlugins })),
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
