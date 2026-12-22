import * as fs from 'fs';
import * as ts from 'typescript';
import { createLanguageServicePlugin } from '../lib/quickstart/createLanguageServicePlugin';
import type { createPluginCallbackSync } from '../lib/quickstart/languageServicePluginCommon';

// A server as an editor starts it: a client that sends requests to a session.
export function startSession(
	root: string,
	include: string[],
	createPlugin: createPluginCallbackSync | ts.server.PluginModuleFactory[],
) {
	const plugins = Array.isArray(createPlugin) ? createPlugin : [createLanguageServicePlugin(createPlugin)];
	fs.writeFileSync(
		`${root}/tsconfig.json`,
		JSON.stringify({ compilerOptions: { strict: true, noLib: true, types: [], module: 'esnext' }, include }),
	);
	const watchers = new Map<string, ts.FileWatcherCallback>();
	const events: string[] = [];
	let timers: (() => void)[] = [];
	const host: ts.server.ServerHost = {
		...ts.sys,
		watchFile: (fileName, callback) => {
			watchers.set(fileName, callback);
			return { close: () => watchers.delete(fileName) };
		},
		watchDirectory: () => ({ close: () => {} }),
		setTimeout: (callback, _ms, ...args) => timers.push(() => callback(...args)),
		clearTimeout: id => timers[id - 1] = () => {},
		setImmediate: callback => timers.push(callback),
		clearImmediate: id => timers[id - 1] = () => {},
		require: (_path, name) => ({ module: plugins[Number(name)], error: undefined }),
	};
	const session = new ts.server.Session({
		host,
		cancellationToken: ts.server.nullCancellationToken,
		useSingleInferredProject: false,
		useInferredProjectPerProjectRoot: false,
		typingsInstaller: ts.server.nullTypingsInstaller,
		byteLength: Buffer.byteLength,
		hrtime: process.hrtime,
		logger: {
			close: () => {},
			hasLevel: () => false,
			loggingEnabled: () => false,
			perftrc: () => {},
			info: () => {},
			startGroup: () => {},
			endGroup: () => {},
			msg: () => {},
			getLogFileName: () => undefined,
		},
		canUseEvents: true,
		eventHandler: ({ eventName }) => events.push(eventName),
		globalPlugins: plugins.map((_, i) => String(i)),
	});
	const request = <T = unknown>(command: string, args: object) =>
		session.executeCommand({ seq: 0, type: 'request', command, arguments: args } as ts.server.protocol.Request)
			.response as T;
	return {
		request,
		getErrors: (file: string) =>
			request<ts.server.protocol.Diagnostic[]>('semanticDiagnosticsSync', { file }).map(({ text }) => text),
		changeOnDisk(fileName: string, text: string) {
			fs.writeFileSync(fileName, text);
			watchers.get(fileName)?.(fileName, ts.FileWatcherEventKind.Changed, new Date(Date.now() + 1000));
			events.length = 0;
			const due = timers;
			timers = [];
			due.forEach(callback => callback());
			return events;
		},
	};
}
