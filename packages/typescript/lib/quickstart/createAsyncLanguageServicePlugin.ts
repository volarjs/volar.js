import type * as ts from 'typescript';
import { getPluginDiagnostics } from '../node/pluginDiagnostics';
import { createProxyLanguageService } from '../node/proxyLanguageService';
import {
	createForwardingLanguageService,
	createProjectHost,
	logFailedCreate,
	makeGetScriptInfoWithLargeFileFailsafe,
} from './languageServicePluginCommon';
import type { createPluginCallbackAsync } from './languageServicePluginCommon';

/**
 * Creates and returns a TS Service Plugin that supports async initialization.
 * Essentially, this functions the same as `createLanguageServicePlugin`, but supports
 * use cases in which the plugin callback must be async. For example in mdx-analyzer
 * and Glint, this async variant is required because Glint + mdx-analyzer are written
 * in ESM and get transpiled to CJS, which requires usage of `await import()` to load
 * the necessary dependencies and fully initialize the plugin.
 *
 * To handle the period of time in which the plugin is initializing, this async
 * variant stubs a number of methods on the LanguageServiceHost to handle the uninitialized state.
 *
 * Additionally, this async variant requires a few extra args pertaining to
 * file extensions intended to be handled by the TS Plugin. In the synchronous variant,
 * these can be synchronously inferred from elsewhere but for the async variant, they
 * need to be passed in.
 *
 * TypeScript creates the plugin again each time it reloads a project (for example when its
 * tsconfig changes): the callback and `setup` then run again, and once they succeed, their
 * scripts replace the ones the project had, unless a later create succeeded first. A create
 * that fails is logged, and the project keeps the scripts it had. While no create succeeded,
 * the host serves the project as during the first initialization as long as a create is
 * pending, and as without the plugin once none is.
 *
 * See https://github.com/microsoft/TypeScript/wiki/Writing-a-Language-Service-Plugin for
 * more information.
 */
export function createAsyncLanguageServicePlugin(
	extensions: string[],
	getScriptKindForExtraExtensions: ts.ScriptKind | ((fileName: string) => ts.ScriptKind),
	createPluginCallbackAsync: createPluginCallbackAsync,
): ts.server.PluginModuleFactory {
	const projects = new WeakMap<ts.server.Project, {
		host: ReturnType<typeof createProjectHost>;
		state: { initializing: boolean };
		// The language service the first create was given.
		base: ts.LanguageService;
		// Made by the first create: each create gives its callback this proxy, and the scripts
		// of each create that succeeds replace the previous ones in it.
		proxy: ts.LanguageService;
		initialize: ReturnType<typeof createProxyLanguageService>['initialize'];
		creates: number;
		// The creates whose callback did not settle yet.
		pending: Set<number>;
		// The number of the latest create that succeeded, 0 while none did.
		succeeded: number;
		// Set by the first create that returns: TypeScript keeps what it returned.
		returned?: { latest: ts.LanguageService };
	}>();

	return modules => {
		const { typescript: ts } = modules;

		const pluginModule: ts.server.PluginModule = {
			create(info) {
				let project = projects.get(info.project);
				if (!project) {
					const state = decorateWithAsyncInitializationHandling(ts, info, extensions, getScriptKindForExtraExtensions);
					const { proxy, initialize } = createProxyLanguageService(info.languageService);
					projects.set(
						info.project,
						project = {
							host: createProjectHost(ts, info, () => state.initializing),
							state,
							base: info.languageService,
							proxy,
							initialize,
							creates: 0,
							pending: new Set(),
							succeeded: 0,
						},
					);
				}
				const { host, state, proxy, initialize, returned } = project;
				const create = ++project.creates;
				project.pending.add(create);
				// While no create succeeded, the host serves the project as during the first initialization
				// until a create settles: TypeScript keeps what it resolved without the plugin in the files
				// whose text does not change.
				state.initializing = !project.succeeded;

				const markAsDirty = () => {
					if ('markAsDirty' in info.project && typeof info.project.markAsDirty === 'function') {
						// This is an attempt to mark the project as dirty so that in case the IDE/tsserver
						// already finished a first pass of generating diagnostics (or other things), another
						// pass will be triggered which should hopefully make use of what the create changed.
						info.project.markAsDirty();
					}
				};
				const onUnsucceeded = (handed?: { latest: ts.LanguageService }) => {
					project.pending.delete(create);
					if (!project.succeeded && !project.pending.size) {
						// No create succeeded, and none is pending: TypeScript gets the project as without
						// the plugin.
						if (handed) {
							handed.latest = project.base;
						}
						state.initializing = false;
						markAsDirty();
					}
				};
				const onFailure = (error: unknown, handed: { latest: ts.LanguageService }) => {
					onUnsucceeded(handed);
					logFailedCreate(
						info,
						error,
						project.succeeded ? 'scripts' : project.pending.size ? 'pending' : 'inactive',
					);
				};

				const pluginInfo = { ...info, languageService: proxy };
				let createPluginResultPromise: ReturnType<typeof createPluginCallbackAsync>;
				try {
					createPluginResultPromise = createPluginCallbackAsync(ts, pluginInfo);
				}
				catch (error) {
					if (!returned) {
						// TypeScript logs it, and the plugin is not active in the project.
						onUnsucceeded();
						throw error;
					}
					onFailure(error, returned);
					return info.languageService;
				}
				// What the callback made of the language service before it went async. TypeScript gets
				// it from the first create on, and from a later create once its callback succeeds.
				const languageService = pluginInfo.languageService;
				// TypeScript keeps what the first create that returns returned.
				const handed = returned ?? (project.returned = { latest: languageService });

				createPluginResultPromise.then(({ languagePlugins, setup }) => {
					if (create < project.succeeded) {
						// A later create of the project succeeded first.
						onUnsucceeded(handed);
						return;
					}

					const serviceScripts = host.createScripts(languagePlugins);
					const { getScript, getServiceScript } = serviceScripts;
					// So the host methods `setup` wraps are outside the decoration, as on the first create.
					host.decorate();
					setup?.({ getScript, getServiceScript });

					// All of the create is built: from now on, it serves the project.
					project.pending.delete(create);
					project.succeeded = create;
					initialize(getServiceScript, fileName => getPluginDiagnostics(ts, serviceScripts.getTargetScript(fileName)));
					host.setScripts(languagePlugins, serviceScripts);
					handed.latest = languageService;
					state.initializing = false;
					markAsDirty();
				}).catch(error => onFailure(error, handed));

				if (returned) {
					// It holds the language service the first create returned.
					return info.languageService;
				}
				return createForwardingLanguageService(
					info.languageService,
					() => handed.latest,
				);
			},
		};
		return pluginModule;
	};
}

function decorateWithAsyncInitializationHandling(
	ts: typeof import('typescript'),
	info: ts.server.PluginCreateInfo,
	extensions: string[],
	getScriptKindForExtraExtensions: ts.ScriptKind | ((fileName: string) => ts.ScriptKind),
) {
	const emptySnapshot = ts.ScriptSnapshot.fromString('');
	const getScriptSnapshot = info.languageServiceHost.getScriptSnapshot.bind(info.languageServiceHost);
	const getScriptVersion = info.languageServiceHost.getScriptVersion.bind(info.languageServiceHost);
	const getScriptKind = info.languageServiceHost.getScriptKind?.bind(info.languageServiceHost);
	const getProjectVersion = info.languageServiceHost.getProjectVersion?.bind(info.languageServiceHost);
	const getScriptFileNames = info.languageServiceHost.getScriptFileNames.bind(info.languageServiceHost);

	const getScriptInfo = makeGetScriptInfoWithLargeFileFailsafe(info);

	// Until the first create succeeds or fails.
	const state = { initializing: true };

	// The first root file is in the list twice, which adds nothing to a program. TypeScript takes the imports that it
	// did not find over from its last program as long as the list is the same: a closed file that imports a file of the
	// plugin would never find it.
	info.languageServiceHost.getScriptFileNames = () => {
		const fileNames = getScriptFileNames();
		return state.initializing ? [...fileNames, ...fileNames.slice(0, 1)] : fileNames;
	};
	info.languageServiceHost.getScriptSnapshot = fileName => {
		if (state.initializing) {
			if (extensions.some(ext => fileName.endsWith(ext))) {
				return emptySnapshot;
			}
			if (getScriptInfo(fileName)?.isScriptOpen()) {
				return emptySnapshot;
			}
		}
		return getScriptSnapshot(fileName);
	};
	info.languageServiceHost.getScriptVersion = fileName => {
		if (state.initializing) {
			if (extensions.some(ext => fileName.endsWith(ext))) {
				return 'initializing...';
			}
			if (getScriptInfo(fileName)?.isScriptOpen()) {
				return getScriptVersion(fileName) + ',initializing...';
			}
		}
		return getScriptVersion(fileName);
	};
	if (getScriptKind) {
		info.languageServiceHost.getScriptKind = fileName => {
			if (state.initializing && extensions.some(ext => fileName.endsWith(ext))) {
				// bypass upstream bug https://github.com/microsoft/TypeScript/issues/57631
				// TODO: check if the bug is fixed in 5.5
				if (typeof getScriptKindForExtraExtensions === 'function') {
					return getScriptKindForExtraExtensions(fileName);
				}
				else {
					return getScriptKindForExtraExtensions;
				}
			}
			return getScriptKind(fileName);
		};
	}
	if (getProjectVersion) {
		info.languageServiceHost.getProjectVersion = () => {
			if (state.initializing) {
				return getProjectVersion() + ',initializing...';
			}
			return getProjectVersion();
		};
	}

	return state;
}
