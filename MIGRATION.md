# From 2.4 to 2.5

`Language` is gone. A host reads its documents, gets a script for each version of a file, and decides itself which ones it
keeps. A script, and the code generated from it, never changes.

| You write | Read |
| --- | --- |
| a language plugin | [Language plugins](#language-plugins) |
| a language server, or a language service plugin | [Language servers and service plugins](#language-servers-and-service-plugins) |
| a TypeScript plugin, or a wrapper of `tsc` | [TypeScript plugins and `runTsc`](#typescript-plugins-and-runtsc) |

## Language plugins

| 2.4 | 2.5 |
| --- | --- |
| `updateVirtualCode(id, code, snapshot, ctx)` | `createVirtualCode(id, languageId, snapshot, ctx, old)` |
| `disposeVirtualCode(id, code)` | removed |
| `language.mapperFactory = mappings => mapper` | `createMapper: mappings => mapper` on the plugin |
| `getLanguageId(id)` returns `'foo'` for `*.foo` | `languages: { foo: ['.foo'] }` |
| `extensions` | the lists in `languages` |
| `LanguagePlugin<URI>`, `LanguagePlugin<string>`, `LanguagePlugin<URI, MyCode>` | `LanguagePlugin`, `LanguagePlugin<MyCode>` |
| the first parameter, a URI or a file name as the host has it | `fileName: string`, from every host |
| `ctx.getAssociatedScript(id)`, `associatedScriptMappings` by `script.id` | by file name: `ctx.getAssociatedScript(fileName)`, `script.fileName` |
| `typescript.extraFileExtensions: [{ extension: 'foo', isMixedContent: true, scriptKind: 7 }]` | `typescript.extraFileExtensions: ['.foo']`, with the dot |
| `typescript.resolveLanguageServiceHost(host)` | removed: the `setup({ project })` of the language server or checker can change the methods of `project.typescript.languageServiceHost` |

`languages` lists all that a plugin takes. `createVirtualCode` is only called for those, with the ID from the list, so it need not compare it.

```ts
// 2.4
const plugin = {
	getLanguageId(id) {
		if (id.path.endsWith('.foo')) {
			return 'foo';
		}
	},
	createVirtualCode(id, languageId, snapshot) {
		if (languageId === 'foo') {
			return new FooCode(snapshot);
		}
	},
};

// 2.5
const plugin = {
	languages: { foo: ['.foo'] },
	createVirtualCode(id, languageId, snapshot) {
		return new FooCode(snapshot);
	},
};
```

A plugin for a language server and one for TypeScript are the same now:

```ts
// 2.4
const createPlugin = <T extends URI | string>(): LanguagePlugin<T> => ({
	createVirtualCode(id, languageId, snapshot) {
		const fileName = typeof id === 'string' ? id : id.fsPath.replace(/\\/g, '/');
		// …
	},
});

// 2.5
const plugin: LanguagePlugin = {
	createVirtualCode(fileName, languageId, snapshot) {
		// …
	},
};
```

- `fileName` has slashes, also on Windows. It is the name that TypeScript has for the file in that host.
- A document that is not a file has a name too, in which nothing is found on disk. In a TypeScript plugin that is
  `^/untitled/ts-nul-authority/Untitled-1`: not absolute, so do not resolve it, or a path relative to it, against the current directory.
  What you asked `uri.scheme === 'file'` for is `path.isAbsolute(fileName)`, and whether what you look for exists.
- A plugin that takes `.ts` files, or what they are generated from, lists them too: `{ typescript: ['.ts', '.mts', '.cts'] }`.
- An ID that only editors give, as for an untitled document, has no extension: `{ foo: [] }`.
- The ID that an editor gives a document decides. If no plugin lists it, or for a file that is not open, the longest extension that is listed decides.
- Return nothing for a file that is not yours after all, as one outside of your project: the next plugin that lists its language is asked.
  So list every extension that can be yours. If only a config file names them, make `languages` a getter: it is read for each file.

A plugin without `updateVirtualCode` and `disposeVirtualCode` keeps the rest of its `createVirtualCode` as it is, as long as it never changes a virtual code after it returned it.

```ts
// 2.4
const plugin = {
	// …
	createVirtualCode(id, languageId, snapshot) {
		return new MyCode(snapshot);
	},
	updateVirtualCode(id, code, snapshot) {
		code.update(snapshot);
		return code;
	},
};

// 2.5
const plugin = {
	// …
	createVirtualCode(id, languageId, snapshot, ctx, old) {
		return new MyCode(snapshot, old);
	},
};
```

What `createVirtualCode` returns:

- It is never changed afterwards, and neither is `old`: a request may still read it.
- It is the same with and without `old`. `old` only saves time, and is often missing.
- It does not refer to `old`, or every version of the file stays in memory.
- It may use parts of `old` that did not change as they are. When the text of an embedded code did not change, return the
  same `snapshot` object: what was computed for it is then kept.
- It is the same each time for the same snapshots. In an editor, TypeScript's side keeps the whole code of open files
  only, and generates that of another file again when something reads it.

### What a plugin keeps

There is no `disposeVirtualCode`, and `getAssociatedScript` gives a file without the code generated from it. Keep what you found out
about a file by its snapshot instead:

```ts
const files = new WeakMap<IScriptSnapshot, MyFile>();

function parse(snapshot: IScriptSnapshot) {
	let file = files.get(snapshot);
	if (!file) {
		files.set(snapshot, file = new MyFile(snapshot.getText(0, snapshot.getLength())));
	}
	return file;
}

const plugin = {
	// …
	createVirtualCode(fileName, languageId, snapshot, ctx) {
		const app = ctx.getAssociatedScript(appFileName);
		return new MyCode(parse(snapshot), app && parse(app.snapshot));
	},
};

// Anywhere else
const file = parse(getScript(fileName).snapshot);
```

A version of a file has one snapshot, so each is parsed once. Reading it generates nothing, also for a file that is not open, and it goes with the
version. Keep only what you read again: it stays in memory for every file of the project.

### Files without code

When `createVirtualCode` returns nothing, the file is what it is without the plugin: a `.ts` file is read by TypeScript as usual. An
import of a file with an extension of your own is not found (TS2307), and if a tsconfig includes the file, TypeScript reads its
text as TypeScript. Return a code with an empty snapshot for a file that you cannot parse.

### A name with quotes in the generated code

For `'card-x'` in the generated code, TypeScript gives the definition with the quotes, and the references and what to rename without
them. Map the name in the source to both, first to the one without quotes:

```ts
const name = generated.indexOf(`'card-x'`);
const mappings = [
	{ sourceOffsets: [at], generatedOffsets: [name + 1], lengths: [6], data },
	{ sourceOffsets: [at], generatedOffsets: [name], lengths: [6], generatedLengths: [8], data },
];
```

With the first alone, "Go to Definition" leads to the start of the file; with the second alone, a rename leaves the first letter out.
This works in 2.4 too, but there `findReferences` lists such a name twice.

### Errors that the plugin finds

What the parser or compiler of your language reports can be returned with the code, on the outermost virtual code, at positions of the file:

```ts
createVirtualCode(fileName, languageId, snapshot) {
	const { code, errors } = compile(snapshot);
	return {
		id: 'root',
		// …
		diagnostics: errors.map(({ message, start, end }) => ({ messageText: message, start, length: end - start, code: 1 })),
	};
}
```

- `runTsc`, a TypeScript plugin, `@volar/kit` and a language server with a TypeScript project report them. A server beside your TypeScript
  plugin does not, so that they are not there twice. Remove what reported them until now: a patch of `decorateProgram`, or a service plugin.
- They are syntax errors to TypeScript: as long as there is one, `tsc` reports no type errors.
- The fields are those of the content mappers of TypeScript 7.1. There are no warnings.
- Leave the field out if your build reports the errors already, and `tsc` should not.

### What the code is generated from

The code of a file is generated again when the file changed, or one that the plugin asked `ctx.getAssociatedScript` for. Read
every other file with it, also a config file, and one that may not be there: a change of a file that you read with `fs` is not seen.
In an editor you need no watcher of your own then, and `tsc --watch` reads the file again whenever another file of the program changes.
For what is not a file, reload the project.

In tsserver, projects that are given the same plugin objects share the code of the files they have in common. Give the
projects with the same options one plugin object instead of keeping codes in the plugin.

## Language servers and service plugins

| 2.4 | 2.5 |
| --- | --- |
| `createLanguage(plugins, scripts, sync)` | `createScriptReader(plugins, read, asId, scripts)`, or `createSourceScript(plugins, input)` for a single version |
| `createLanguageService(language, …)` | `createLanguageService(getScript, …)` |
| `context.language.scripts.get(uri)`, `language.scripts.get(id)` | `context.getScript(uri)`, `getScript(id)` |
| `context.decodeEmbeddedDocumentUri(URI.parse(document.uri))`, and the lookups after it | `context.getEmbeddedDocument(document)`, see [The code behind a document](#the-code-behind-a-document) |
| `language.scripts.set(id, snapshot, languageId)` | `read` returns the new `{ id, fileName, snapshot, languageId }` |
| `language.scripts.delete(id)` | `read` returns `undefined` |
| `language.scripts.fromVirtualCode(code)` | the script the code was read from |
| `language.maps.get(code, sourceScript)` | `getMapper(sourceScript, code)` |
| `language.maps.forEach(code)` | `getMappers(sourceScript, code)`, which gives the file name of each source instead of the script |
| `language.linkedCodeMaps.get(code)` | `getLinkedCodeMap(code)` |
| `sourceScript.associatedIds` | `sourceScript.associatedScripts`, a `Map` by the file name that the plugin asked for, with `undefined` for a file that was not there |
| no script for a file whose language ID nobody knows | a script with the ID `plaintext` |
| a plugin with only `getLanguageId`, for the documents of the editor or for TypeScript's own files | removed: `read` returns the `languageId` of a document, and nothing for any other file |
| a plugin with only `getLanguageId`, for other files, as `.css` in Monaco | `{ languages: { css: ['.css'] } }` |
| `sourceScript.targetIds`, `isAssociationDirty` | removed: `getScript(id)` is always up to date |
| `context.commands.rename`, `context.commands.showReferences` | sent only to an editor that says it has them, see [Commands of the editor](#commands-of-the-editor) |
| `context.commands.setSelection`, and `is` of the others | removed |
| `setup({ language, project })` | `setup({ project })` |
| `createTypeScriptChecker(…).language` in `@volar/kit` | `.getScript` |
| the `extraFileExtensions` of the plugins, given to TypeScript to parse a tsconfig | `getExtraFileExtensions(plugins)` of `@volar/typescript` |
| `project.typescript.getExtraServiceScript(fileName)` | also has the `sourceScript` it was made from |

```ts
// 2.4
const language = createLanguage(plugins, createUriMap(), uri => {
	const document = documents.get(uri);
	if (document) {
		language.scripts.set(uri, document.getSnapshot(), document.languageId);
	}
	else {
		language.scripts.delete(uri);
	}
});
const languageService = createLanguageService(language, servicePlugins, env, project);

// 2.5
const { asFileName, asUri } = createUriConverter(workspaceFolders); // of `@volar/language-server`
const scripts = createUriMap();
const getScript = createScriptReader(
	plugins,
	uri => {
		const document = documents.get(uri);
		return document && {
			id: uri,
			fileName: asFileName(uri),
			snapshot: document.getSnapshot(),
			languageId: document.languageId,
		};
	},
	asUri,
	scripts,
);
documents.onDidClose(({ document }) => scripts.delete(URI.parse(document.uri)));
const languageService = createLanguageService(getScript, servicePlugins, env, project);
```

A URI is what your host and the language service know a document by. The language plugins get its `fileName`, and ask for other
files by theirs, for which `asUri` gives your URI.

The map is the host's. It keeps the last version of each file, with all of its generated code, until you delete it.

`getScript(id)` returns another object once the file, or a file its code is generated from too, has changed. Read a script
once and pass it on, instead of its ID. A request of `@volar/language-service` does so: the `context` that its features are
given is made for the request, and plugins still get the one of the language service, which reads the latest version.

### The code behind a document

A service plugin that needs the code of its document, or the file that this was generated from, had to look it up by the URI:

```ts
// 2.4
const decoded = context.decodeEmbeddedDocumentUri(URI.parse(document.uri));
const sourceScript = decoded && context.language.scripts.get(decoded[0]);
const code = decoded && sourceScript?.generated?.embeddedCodes.get(decoded[1]);
const root = sourceScript?.generated?.root;

// 2.5
const embedded = context.getEmbeddedDocument(document);
const code = embedded?.code;
const root = embedded?.script.generated?.root;
```

It also has `source`, the document of the file, and `map`, between `source` and `document`. All of them are of the version that
`document` shows. The lookup by the URI reads the file as it is now, which is another version if the user typed while the
request waited.

It takes a URI too, for the version of now: `context.getEmbeddedDocument(URI.parse(item.data.uri))`, as in the `resolve`
functions. For a file without generated code it returns nothing.

It knows the documents that Volar gave to your plugin, not one that was made with the same URI. When it formats, the HTML
service calls its `format` with a document of its own: there, give the URI, `context.getEmbeddedDocument(URI.parse(document.uri))`.

### Change what another plugin answers

As in 2.4, wrap its `create`. This leaves the links out of the hovers of a plugin, and turns its document symbols off:

```ts
const { documentSymbolProvider, ...capabilities } = plugin.capabilities;
const wrapped: LanguageServicePlugin = {
	...plugin,
	capabilities,
	create(context) {
		const { provideDocumentSymbols, ...instance } = plugin.create(context);
		return {
			...instance,
			async provideHover(document, position, token) {
				const hover = await instance.provideHover?.(document, position, token);
				return hover && withoutLinks(hover);
			},
		};
	},
};
```

`capabilities` is what the server tells the editor, and the function is what answers: a feature that is off is in neither.

### Commands of the editor

After "Extract to function", `volar-service-typescript` asks the editor to rename the new function, with a command that VS Code
has. Editors without it got it too. It is now sent only to an editor that says that it has the command. An extension for VS
Code says so with one line, and needs `middleware`, which converts the arguments:

```ts
import { editorCommands, middleware } from '@volar/vscode';

const client = new LanguageClient(id, name, serverOptions, { ...clientOptions, middleware });
client.registerFeature(editorCommands); // before `client.start()`
```

In other editors it is a client capability, the one that rust-analyzer reads:

```json
{ "experimental": { "commands": { "commands": ["editor.action.rename", "editor.action.showReferences"] } } }
```

Without it, nothing is renamed after the refactoring, and the lens with the number of references opens no list.

## TypeScript plugins and `runTsc`

`setup` is given `{ getScript, getServiceScript }` instead of a `Language`, and so are the functions of
`@volar/typescript/lib/node/transform` that look up a file.

| 2.4 | 2.5 |
| --- | --- |
| `setup(language)` | `setup({ getScript, getServiceScript })` |
| `language.scripts.get(fileName)` | `getScript(fileName)` |
| `getServiceScript(language, fileName)` | `getServiceScript(fileName)` |
| `transformDiagnostic(language, …)`, `transformSpan(language, …)` and the like | `transformDiagnostic(getServiceScript, …)` |
| `toGeneratedOffset(language, serviceScript, sourceScript, …)` | `toGeneratedOffset(serviceScript, targetScript, sourceScript, …)` |
| `toSourceRanges(sourceScript, language, serviceScript, …)` | `toSourceRanges(sourceScript, serviceScript, targetScript, …)` |
| `decorateLanguageServiceHost(ts, language, host)` | `decorateLanguageServiceHost(ts, plugins, getTargetScript, host)` |
| `createProxyLanguageService(…).initialize(language)` | `.initialize(getServiceScript)` |
| `decorateProgram(language, program)` | `decorateProgram(getServiceScript, program)` |
| `language.scripts.delete(fileName)`, for a file that left the program | removed: it is released when the next program is created |

```ts
const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
```

These paths are public. They are not exported by the entry of `@volar/typescript`, which is also used in a browser and would
take `tsc` and tsserver 10 ms more to load:

- `@volar/typescript/lib/quickstart/createLanguageServicePlugin` and `…/createAsyncLanguageServicePlugin`
- `@volar/typescript/lib/quickstart/runTsc`
- `@volar/typescript/lib/node/transform`

Only the service script and its mappings are kept for files that are not open in the editor, and for all files of `runTsc`.
`getServiceScript` reads those. `getScript(fileName).generated.root` generates the rest again, so do not read it in a loop
over the files of a project when the service script is enough.

## Known plugins

What we found in their published code. Those with `languages` in their row replace `getLanguageId` with it, and also change `extraFileExtensions` if they have file extensions of their own.

| | To change |
| --- | --- |
| Astro | `languages: { astro: ['.astro'] }`, and the same for its other plugins; `decodeEmbeddedDocumentUri` and what follows → `context.getEmbeddedDocument(document)`; `language` of the kit checker → `getScript`; in `astro check`, `getExtraFileExtensions(plugins)`; the errors of `compilerDiagnostics` can be `diagnostics`, for `tsc` and editors to report them without the service plugin. In the TypeScript plugin, only `languages` and `extraFileExtensions` |
| MDX | its TypeScript plugin, up to 0.1.4: `languages: { mdx: ['.mdx'] }`; `resolveLanguageServiceHost` can go. Its language server has not used Volar since 0.7.0 |
| Glint | `languages: { 'glimmer-ts': ['.gts'], 'glimmer-js': ['.gjs'], 'typescript.glimmer': [], 'javascript.glimmer': [] }`; `createLanguage` of the server; `decodeEmbeddedDocumentUri` and what follows → `context.getEmbeddedDocument(document)`; in `ember-tsc`, the errors of the transform → `diagnostics`, instead of the patch of `decorateProgram` that reports them; `scripts.get` in the tsserver plugin; `resolveLanguageServiceHost`, which nothing calls there, can go |
| CSS Modules Kit | `languages: { css: ['.css'] }`; `language.scripts.get` → `getScript`, and the `CSSModule` kept by snapshot, as it is read of files that are not open; its parse errors → `diagnostics`; `mapperFactory` → `createMapper` |
| Angular (JetBrains) | `languages: { typescript: ['.ts', '.mts', '.cts'], html: ['.html'] }`; `updateVirtualCode` → return a new code; `mapperFactory` → `createMapper`; `getServiceScript(language, file)` → `getServiceScript(file)`; the range functions without `language` |
| ts-macro | `languages: { typescript: ['.ts', '.mts', '.cts'], typescriptreact: ['.tsx'] }`; its patch of `toSourceRanges` can go |
| Twoslash | `createLanguage` and `scripts.set` → `createSourceScript` |
| MDsveX | `languages: { pfm: ['.pfm', '.svx'] }`, as a getter if the config adds others; the cache kept by snapshot instead of `updateVirtualCode` and `disposeVirtualCode`; the errors of its `diagnostics` → `diagnostics` of the code, so that `tsc` reports them too, and its warnings stay in the service plugin |
| Mpx | the `sfc` of `app.mpx` and the registry of files kept by snapshot; `ctx.getAssociatedScript` for the files that it watches itself; `targetIds` and `isAssociationDirty` can go; `errors` of the template can be `diagnostics`, if `tsc` should report what the build does |
| unplugin-dts, vue-sfc-transformer | `scripts.delete` can go |
| TSRX | `getLanguageId` → `languages`; `updateVirtualCode` → return a new code; `setup` of `createLanguageServicePlugin` instead of the copy of it, whose internal functions changed; the compile errors → `diagnostics`, instead of the patches of `decorateProgram` and `process.exit`. Its warnings stay in the service plugin |
| Vue Vine | `languages: { typescript: ['.vine.ts'] }`; `createLanguage` of the server; `decodeEmbeddedDocumentUri` and what follows → `context.getEmbeddedDocument(document)`, whose `map` replaces `language.maps.get`; `vineCompileErrs` → `diagnostics`. Its warnings stay in the service plugin |
| golar | `getLanguageId` → `languages`; `createSourceScript` instead of calling the plugins; `getVirtualCodeErrors` → `diagnostics` |
| TSSLint | `createLanguage` → `createServiceScripts`, and its `getServiceScript` instead of `language` for `initialize` and the functions of `lib/node/transform`; `decorateLanguageServiceHost(ts, plugins, getTargetScript, host)`; the plugin with `resolveFileLanguageId` can go |
| storybook-solidjs-vite | `createLanguage` → `createScriptReader` without plugins; `createLanguageServiceHost(ts, sys, [], getScript, projectHost)` |
| prettify-ts, Vue plugin of JetBrains | not language plugins: they read `project.__vue__.language` of the Vue plugin, which has `getServiceScript` instead. `toGeneratedOffset` and `toSourceRanges` of `lib/node/transform` replace their own mapping |
