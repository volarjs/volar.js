import * as path from 'path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type LanguageServerHandle, startLanguageServer } from '../../test-utils';
import { LogMessageNotification, MessageType } from '../node';

let server: LanguageServerHandle;
const errors: string[] = [];

beforeAll(async () => {
	server = startLanguageServer(path.join(__dirname, 'fixtures/throwingPluginServer.js'), __dirname);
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

test('an error inside of a request or a diagnostics pass fails only that', async () => {
	const start = { line: 0, character: 0 };
	const invalid = await server.openUntitledDocument('invalid', 'text');
	await expect(server.sendHoverRequest(invalid.uri, start)).rejects.toThrow('no virtual code');
	// push diagnostics run after a 250ms delay
	await expect.poll(() => errors, { timeout: 4000 }).toEqual([expect.stringContaining('no virtual code')]);
	expect(server.process.exitCode).toBeNull();
	const valid = await server.openUntitledDocument('valid', 'text');
	expect(await server.sendHoverRequest(valid.uri, start)).toMatchObject({ contents: { value: 'hover' } });
});
