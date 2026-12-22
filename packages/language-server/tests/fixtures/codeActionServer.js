// A server with a plugin that resolves its code actions and one that does not.
const { createConnection, createServer, createSimpleProject } = require('../../node');

const connection = createConnection();
const server = createServer(connection);

connection.listen();

connection.onInitialize(params =>
	server.initialize(params, createSimpleProject([]), [
		{
			capabilities: { codeActionProvider: {} },
			create: () => ({
				provideCodeActions:
					() => [{ title: 'complete', command: { title: '', command: 'run' }, data: 'of the plugin' }],
			}),
		},
		{
			capabilities: { codeActionProvider: { resolveProvider: true } },
			create: () => ({
				provideCodeActions: () => [{ title: 'to resolve', data: 'of the plugin' }],
				resolveCodeAction: action => ({ ...action, command: { title: '', command: action.data } }),
			}),
		},
	])
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);
