// A server that answers how many virtual codes it has in memory.
const { queryObjects } = require('v8');
const { createConnection, createServer, createSimpleProject } = require('../../node');

class Code {
	constructor(snapshot) {
		this.id = 'main';
		this.languageId = 'text';
		this.text = snapshot.getText(0, snapshot.getLength());
	}
}

const connection = createConnection();
const server = createServer(connection);
const project = createSimpleProject([{
	languages: { text: [] },
	createVirtualCode: (_uri, _languageId, snapshot) => new Code(snapshot),
}]);

connection.listen();

connection.onInitialize(params =>
	server.initialize(params, project, [{
		capabilities: { hoverProvider: true },
		create: () => ({ provideHover: () => ({ contents: 'hover' }) }),
	}])
);
connection.onInitialized(server.initialized);
connection.onShutdown(server.shutdown);
connection.onRequest('test/reload', () => project.reload());
connection.onRequest('test/countCodes', () => queryObjects(Code, { format: 'count' }));
