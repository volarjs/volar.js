import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';
import { LogMessageNotification, MessageType } from '../node';

let server: LanguageServerHandle;
const errors: string[] = [];

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/invalidMappingsServer.js'), __dirname);
	server.connection.onNotification(LogMessageNotification.type, ({ type, message }) => {
		if (type === MessageType.Error) {
			errors.push(message);
		}
	});
	await server.initialize('file:///', {});
});

afterAll(async () => {
	await server.shutdown();
});

test('invalid mappings fail the requests and the diagnostics of their file with the error, and nothing else', async () => {
	const start = { line: 0, character: 0 };
	const invalid = await server.openUntitledDocument('invalid', 'text');
	await expect(server.sendHoverRequest(invalid.uri, start)).rejects.toThrow(
		'Invalid mappings of the virtual code "code"',
	);
	// push diagnostics run after a 250ms delay
	await new Promise(resolve => setTimeout(resolve, 600));
	expect(errors).toEqual([expect.stringContaining('Invalid mappings of the virtual code "code"')]);
	expect(server.process.exitCode).toBeNull();
	const valid = await server.openUntitledDocument('valid', 'text');
	expect(await server.sendHoverRequest(valid.uri, start)).toMatchObject({ contents: { value: 'hover' } });
});
