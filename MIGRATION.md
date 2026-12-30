# From 2.4 to 2.5

`Language` is gone. A host reads its documents, gets a script for each version of a file, and decides itself which ones it
keeps. A script, and the code generated from it, never changes.

| You write | Read |
| --- | --- |
| a language plugin | [Language plugins](#language-plugins) |
| a language server, or a language service plugin | [Language servers and service plugins](#language-servers-and-service-plugins) |
| a TypeScript plugin, or a wrapper of `tsc` | [TypeScript plugins and `runTsc`](#typescript-plugins-and-runtsc) |

## Before you start

- **The version to ask for.** 2.5 is published as an alpha, with the npm tag `alpha`. No range for 2.4 takes it, neither `^2.4.x`
  nor `~2.4.x`: name one alpha exactly, such as `2.5.0-alpha.3`.
- **`volar-service-*`.** Take all of them from the tag `alpha` too. Those of `typescript`, `html`, `css`, `markdown` and `pug` then
  need 2.5, the others take 2.4 as well.
- **One version for the host and its language plugins.** If they are installed apart, as a TypeScript plugin that comes with an
  extension for VS Code and loads the language plugin of the user's project, neither works with one of the other version. A
  plugin of 2.4 stops a host of 2.5 with an error, which tsserver and a language server only write to their log. A plugin of 2.5 fails in a host of 2.4 without
  a word, in `.ts` files too, as 2.4 asks it for every file. Look at the version of what you load, and use your own copy if it is
  another; until all have moved, keep `if (languageId !== 'foo') return;` in `createVirtualCode`. Or make it one plugin for both: with
  `languages` and `getLanguageId`, `createVirtualCode` and `updateVirtualCode`, a `text` and a `snapshot` of each code, and
  `extraFileExtensions` in the form of 2.4. The first parameter is a file name in 2.5, and what the host has as an ID in 2.4.
- **What stays.** `decodeEmbeddedDocumentUri` and `encodeEmbeddedDocumentUri` are as they were: where you only need the URI of the
  file, leave them.

## Language plugins

| 2.4 | 2.5 |
| --- | --- |
| `updateVirtualCode(id, code, snapshot, ctx)` | `createVirtualCode(id, languageId, snapshot, ctx, old)` |
| `disposeVirtualCode(id, code)` | removed |
| `snapshot` of a virtual code | `text: string`, see [The text of a code](#the-text-of-a-code) |
| `mappings` of a code that is the text of the file, with all features | can be left out |
| `language.mapperFactory = mappings => mapper` | `createMapper: mappings => mapper` on the plugin |
| `getLanguageId(id)` returns `'foo'` for `*.foo` | `languages: { foo: ['.foo'] }` |
| `extensions` | the lists in `languages` |
| `LanguagePlugin<URI>`, `LanguagePlugin<string>`, `LanguagePlugin<URI, MyCode>` | `LanguagePlugin`, `LanguagePlugin<MyCode>` |
| the first parameter, a URI or a file name as the host has it | `fileName: string`, from every host |
| `ctx.getAssociatedScript(id)`, `associatedScriptMappings` by `script.id` | by file name: `ctx.getAssociatedScript(fileName)`, `script.fileName` |
| `typescript.extraFileExtensions: [{ extension: 'foo', isMixedContent: true, scriptKind: 7 }]` | `typescript.extraFileExtensions: ['.foo']`, with the dot. The form of 2.4 works too |
| `typescript.resolveLanguageServiceHost(host)` | removed: the `setup({ project })` of the language server or checker can change the methods of `project.typescript.languageServiceHost` |

`languages` lists all that a plugin takes. `createVirtualCode` is only called for those, with the ID from the list, so it need not
compare it, unless [a host of 2.4](#before-you-start) can load the plugin.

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

- It is never changed afterwards, and neither is what others can read of `old`: a request may still read it. State that only
  your plugin reads may move from `old` to the new result.
- It is the same with and without `old`. `old` only saves time, and is often missing.
- It does not refer to `old`, or every version of the file stays in memory.
- It may use parts of `old` that did not change as they are. For a text that did not change you need not do anything: what was
  computed for it is kept.
- It is the same each time for the same snapshots. In an editor, TypeScript's side keeps the whole code of open files
  only, and generates that of another file again when something reads it.

### The text of a code

A virtual code has its text as a string. A plugin makes no snapshot of it, and what TypeScript needs to know about an edit is
worked out from the two texts. The `snapshot` that `createVirtualCode` is given is as before.

```ts
// 2.4
return {
	id: 'root',
	languageId: 'foo',
	snapshot: {
		getText: (start, end) => text.slice(start, end),
		getLength: () => text.length,
		getChangeRange: () => undefined,
	},
	mappings: [{
		sourceOffsets: [0],
		generatedOffsets: [0],
		lengths: [text.length],
		data: { verification: true, completion: true, semantic: true, navigation: true, structure: true, format: true },
	}],
	embeddedCodes,
};

// 2.5
return { id: 'root', languageId: 'foo', text, embeddedCodes };
```

Without `mappings`, each position is the same in the file and in the code, for every feature. That is only for a code with the
text of the file: for another text without `mappings` there is an error. A code that has nothing to do with the text of the file has `mappings: []`, as before.

Where you read the mappings of a code, also of your own, use `getMappings(code)` of `@volar/language-core` instead of `code.mappings`.

If other packages can add codes to yours, as the macros of ts-macro do, those written for 2.4 still give a `snapshot`. Convert them after
such a package ran:

```ts
code.text ??= code.snapshot.getText(0, code.snapshot.getLength());
```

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
text as TypeScript. Return a code with `text: ''` and `mappings: []` for a file that you cannot parse.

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

### Your own code in front of that of the file

TypeScript adds the first import of a file at the start of its text. If your code is there, an import that the user accepts from
a completion or a quick fix is left out, because the file has no such place. Put your code after that of the file, or say where the
import goes, with a mapping without a length:

```ts
const mappings = [
	{ sourceOffsets: [0], generatedOffsets: [header.length], lengths: [text.length], data },
	{ sourceOffsets: [0], generatedOffsets: [0], lengths: [0], data }, // the last one
];
```

In a file that starts with a directive as `'use client'`, take the start of the next statement as the source offset. As the first
mapping, it would take the requests at the start of the file, such as "Expand selection".

### Errors that the plugin finds

A file that your parser or compiler could not read can say so with its code. TypeScript then has these errors as syntax errors
of the file:

```ts
const plugin = {
	// …
	diagnosticSource: 'foo-parser',
	createVirtualCode(fileName, languageId, snapshot) {
		const { code, errors } = compile(snapshot);
		return {
			id: 'root',
			// …
			diagnostics: errors.map(({ message, start, end }) => ({ messageText: message, start, length: end - start, code: 1 })),
		};
	},
};
```

As with syntax errors, `tsc` reports no type errors, of any file, as long as there is one. So this is for errors after which there is
nothing to check. It is not for:

- errors that leave the types worth checking,
- warnings: there are none,
- codes that are not numbers.

Keep what reports those now, and keep the errors [by snapshot](#what-a-plugin-keeps), so that a file is not compiled again for
them: in a patch of `decorateProgram` that is `errors.get(getServiceScript(fileName)[1].snapshot)`.

- `runTsc`, a TypeScript plugin, `@volar/kit` and a language server with a TypeScript project report them. A server beside your TypeScript
  plugin does not, so that they are not there twice. Remove what reported the same ones until now.
- `diagnosticSource` is what an editor names as their source, or else it names the language ID. `tsc` prints `TS` and the code.
- tsserver sends them with its syntax errors, in `syntaxDiag` and not in `semanticDiag`.
- The fields are those of the content mappers of TypeScript 7.1. If your virtual code has a field `diagnostics` of its own, rename it.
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
| `createLanguage(plugins, scripts, sync)` | `createScriptReader(plugins, read, asId, scripts)`, or `createSourceScript(plugins, input)` for a single version, and with an earlier version as `old` for the one after it |
| `createLanguageService(language, …)` | `createLanguageService(getScript, …)` |
| `context.language.scripts.get(uri)`, `language.scripts.get(id)` | `context.getScript(uri)`, `getScript(id)` |
| `context.decodeEmbeddedDocumentUri(URI.parse(document.uri))`, and the lookups after it | `context.getEmbeddedDocument(document)`, see [The code behind a document](#the-code-behind-a-document) |
| `language.scripts.set(id, snapshot, languageId)` | `read` returns the new `{ id, fileName, snapshot, languageId }` |
| `language.scripts.delete(id)` | `read` returns `undefined` |
| `language.scripts.fromVirtualCode(code)` | the script the code was read from |
| `code.snapshot` | `code.text` |
| `code.mappings` | `getMappings(code)`, as a plugin can leave them out |
| `context.documents.get(uri, code.languageId, code.snapshot)` | `context.getEmbeddedDocument(uri)?.document`, or for a `code` of an earlier version, `TextDocument.create(uri.toString(), code.languageId, 0, code.text)`, with the `TextDocument` of `@volar/language-service` |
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

It also has `source`, the document of the file, and `map`, between `source` and `document`. All of them are of a version with the
text that `document` shows. Two versions of a file share the document of a code whose text did not change. When your plugin is
asked about it, it leads to the version of that request, but while your plugin waits, another request can be for the text after an
edit elsewhere in the file. So take `source`, `map` and `script` before you wait for anything. The lookup by the URI reads the
file as it is now, which is another version if the user typed while the request waited.

The ID of a code can have capitals now, which are escaped in the URI. Where you compare such URIs as text, as in the
`fileMatch` of a JSON or YAML schema, take `context.encodeEmbeddedDocumentUri(uri, id).toString()` instead of putting it together.

It takes a URI too, for the version of now: `context.getEmbeddedDocument(URI.parse(item.data.uri))`, as in the `resolve`
functions. For a file without generated code it returns nothing.

It knows the documents that Volar gave to your plugin, not one that was made with the same URI. When it formats, the HTML
service calls its `format` with a document of its own: there, give the URI, `context.getEmbeddedDocument(URI.parse(document.uri))`.

### An edit behind a request

An editor that sends a request, and then an edit because the user goes on typing, puts the answer into the text that it had when
it asked. A server could have the edit already when it came to the request, and answered for the new text at the position in the
old one. It answers for the text of the request now, so the `document` that a service plugin is given can be older than the file
is in `context.getScript(uri)`, in `server.documents` or in a program of TypeScript.

- `context.getEmbeddedDocument(document)` has what belongs to that `document`, see above.
- If your plugin asks something that only knows the newest text, compare the two. If it can give no answer for `document`, let it
  throw an error with the `code` -32801, `ContentModified` in LSP: the request ends with it. For most requests, an editor then has no
  answer until it asks the next time, so answer where you can, as for a completion at a place that the edit did not touch.

If your server answers a request of its own through `languageService`, take the snapshot when the request comes, before anything is
awaited, and ask about that:

```ts
connection.onRequest('my/request', async ({ uri, position }) => {
	const parsedUri = URI.parse(uri);
	const document = server.documents.get(parsedUri)!;
	const version = { snapshot: document.getSnapshot(), languageId: document.languageId };
	const languageService = await server.project.getLanguageService(parsedUri);
	return languageService.forVersion(parsedUri, version).getHover(parsedUri, position);
});
```

A host that gives `createLanguageService` a `getScript` of its own, not one of `createScriptReader`, takes that version as a second
argument.

### Files that are not open

A service plugin can no longer add files, as with `context.language.scripts.set`. `context.getScript(uri)` has the documents of the
editor, and in a server with a TypeScript project also the files on disk, with the ID `plaintext` if no plugin lists their extension.
Read any other with `context.env.fs`, and make a `TextDocument` of it.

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

### Formatting

A formatter changes the text of its own code only. Each character of a file belongs to the innermost virtual code that maps it with
`format: true`, and what a formatter changes anywhere else is left out. Text that is mapped twice is formatted in the first place only.

White space at the ends of an inner code is changed by both formatters, one after the other: the outer one has the last word if the
code and its ends are on one line, the inner one if there is a line break.

- Where another code is in its text, `provideDocumentFormattingEdits` gets words of the letter `\ua78f` instead: one for each line, as
  wide as the line will be, with the line breaks and the indentation of the file. A formatter need not be told any more to keep away
  from `{{ }}` or the like. A blank at an end of such a code is a `\v`: `\s` finds it, and no line is broken there.
- An inner code with `format: true` that no formatter takes stays as it is, without a warning: the user sees that nothing is formatted
  there. If yours formats the languages in its text by itself, as Prettier does with a `<script>`, take `format` from the mappings of
  those codes.
- A formatter that leaves out the white space around its text takes no line break away from the ends of its code. One that writes
  white space there needs it in the mapping of the code, or it writes more at each run.
- It may answer with one edit for the whole text, also for a selection: what changes no more than white space is applied in the
  selected lines only. If your formatter changes more than that, let it keep to `range`: such an answer is applied as a whole.
- `\n` in an edit becomes the line break that the file has.

The answer to the editor has one edit for each place that changes, no longer one that replaces the file. A test that compares the edits
should compare the text after they are applied.

All codes are formatted in the file as it is. `createVirtualCode` is not called for copies of it any more, and
`context.getEmbeddedDocument(document)` gives the code and the script of the file.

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

### The client of VS Code

`@volar/vscode` came with `vscode-languageclient` 9, and an extension that uses a newer one had both, or an override. It now
works with 9 to 12, and the extension chooses: the version decides which VS Code it runs in. Add it to `package.json`:

| `vscode-languageclient` | VS Code | `moduleResolution` in `tsconfig.json` |
| --- | --- | --- |
| `^9.0.1` | 1.82 | any |
| `^12.0.0` | 1.91 | `node16`, `nodenext` or `bundler` |

Remove the override. Without an entry, npm and pnpm keep the version that the lock file has, and install the newest where there
is none; Yarn installs none.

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
| `createAsyncLanguageServicePlugin(extensions, scriptKind, callback)` | removed: `createLanguageServicePlugin(callback)`, see [A plugin that loads ES modules](#a-plugin-that-loads-es-modules) |

```ts
const [serviceScript, targetScript, sourceScript] = getServiceScript(fileName);
```

**`getScript(fileName).generated.root` generates the code of a file again**, unless it is open in the editor: only the service script
and its mappings are kept, which is what `getServiceScript` reads. A loop over the files of a project that only renames
`language.scripts.get` to `getScript` works, and compiles each file twice. Keep what it needs [by snapshot](#what-a-plugin-keeps), and
read it with `targetScript.snapshot`.

`createLanguageServicePlugin` needs no copy to change what it does. Assign
`info.languageService` in the callback, for what Volar asks TypeScript, or in `setup`, for what the editor is answered.

These paths are public. They are not exported by the entry of `@volar/typescript`, which is also used in a browser and would
take `tsc` and tsserver 10 ms more to load:

- `@volar/typescript/lib/quickstart/createLanguageServicePlugin`
- `@volar/typescript/lib/quickstart/runTsc`
- `@volar/typescript/lib/node/transform`
- `@volar/typescript/lib/node/serviceScripts`, for the types `SetupContext` and `ServiceScriptReader`

### A plugin that loads ES modules

`createAsyncLanguageServicePlugin` was for a plugin that has to wait for `import()`. Until it was ready, its files were empty for
TypeScript, which could keep errors from that time. `require()` loads ES modules too, in Node 20.19, 22.12 and later, and in
VS Code 1.100 and later:

```ts
// 2.4
module.exports = createAsyncLanguageServicePlugin(['.foo'], ts.ScriptKind.TS, async () => {
	const { fooPlugin } = await import('foo-language');
	return { languagePlugins: [fooPlugin] };
});

// 2.5
module.exports = createLanguageServicePlugin(() => {
	const { fooPlugin } = require('foo-language');
	return { languagePlugins: [fooPlugin] };
});
```

A module with a top-level `await` cannot be loaded this way. For it, and for an older editor, bundle the plugin to CommonJS or load
the module with [jiti](https://github.com/unjs/jiti).

## What you can remove

Workarounds that we found in published code, and that 2.5 does not need:

| Workaround | Now |
| --- | --- |
| a patch of `toSourceRanges`, for an import that is added at the start of a file | the edit is kept |
| merging the references of one definition in `findReferences` | they are listed once |
| mapping the errors of declaration files that `program.emit` gives to `writeFile` | they are mapped. Do remove it: mapped twice, they are lost |
| a patch of `sleep`, for a checker that waits 10 ms before each plugin | it does not wait |
| `getParsedCommandLine` on the host of a language server, against `Maximum call stack size exceeded` with project references | it does not recurse |
| `organizeImports` that is only passed on if it can be mapped as a whole | it is all or nothing |

## Known plugins

What we found in their published code. All of them return `text` instead of the `snapshot` of a code. Those with `languages` in their row replace `getLanguageId` with it, and also change `extraFileExtensions` if they have file extensions of their own.

| | To change |
| --- | --- |
| Astro | `languages: { astro: ['.astro'] }`, and the same for its other plugins; `decodeEmbeddedDocumentUri` and what follows → `context.getEmbeddedDocument(document)`; `language` of the kit checker → `getScript`; in `astro check`, `getExtraFileExtensions(plugins)`, for which `@volar/typescript` has to be a dependency; `fileMatch` of the content collections with `encodeEmbeddedDocumentUri`, or names with capitals are not checked; the patch of `sleep` and `getParsedCommandLine` can go. `compilerDiagnostics` stay in the service plugin, as they have warnings. In the TypeScript plugin, only `languages` and `extraFileExtensions` |
| MDX | its TypeScript plugin, up to 0.1.4: `languages: { mdx: ['.mdx'] }`; `resolveLanguageServiceHost` can go. Its language server has not used Volar since 0.7.0 |
| Glint | `languages: { 'glimmer-ts': ['.gts'], 'glimmer-js': ['.gjs'], 'typescript.glimmer': [], 'javascript.glimmer': [] }`; `createLanguage` of the server; `decodeEmbeddedDocumentUri` and what follows → `context.getEmbeddedDocument(document)`; in `ember-tsc`, the errors of the transform → `diagnostics`, with `diagnosticSource: 'glint'`, instead of the patches of `decorateProgram` and of `program.emit`; `scripts.get` in the tsserver plugin; the extension and the project of the user can have different versions, see [Before you start](#before-you-start); `resolveLanguageServiceHost`, which nothing calls there, can go |
| CSS Modules Kit | `languages: { css: ['.css'] }`; `language.scripts.get` → `getScript`, and the `CSSModule` kept by snapshot, as it is read of files that are not open; its parse errors can be `diagnostics`, with `diagnosticSource: 'css-modules-kit'`; `mapperFactory` can go, see [A name with quotes](#a-name-with-quotes-in-the-generated-code), and so can what `findReferences` merges |
| Angular (JetBrains) | `languages: { typescript: ['.ts', '.mts', '.cts'], html: ['.html'] }`; `updateVirtualCode` → return a new code; `mapperFactory` → `createMapper`; `getServiceScript(language, file)` → `getServiceScript(file)`; the range functions without `language` |
| ts-macro | `languages: { typescript: ['.ts', '.mts', '.cts'], typescriptreact: ['.tsx'] }`; its patch of `toSourceRanges` can go. A macro of another package, such as `vue-jsx-vapor`, may still add a code with a `snapshot`: see [The text of a code](#the-text-of-a-code). For a macro that puts code at the start, see [Your own code in front](#your-own-code-in-front-of-that-of-the-file) |
| Twoslash | `createLanguage` and `scripts.set` → `createSourceScript` |
| MDsveX | `languages: { pfm: ['.pfm', '.svx'] }`, as a getter if the config adds others; the cache kept by snapshot instead of `updateVirtualCode` and `disposeVirtualCode`; the errors of its `diagnostics` → `diagnostics` of the code, so that `tsc` reports them too, and its warnings stay in the service plugin |
| Mpx | the `sfc` of `app.mpx` and the registry of files kept by snapshot; `ctx.getAssociatedScript` for the files that it watches itself; `targetIds` and `isAssociationDirty` can go; `errors` of the template can be `diagnostics`, if `tsc` should report what the build does |
| unplugin-dts, vue-sfc-transformer | `scripts.delete` can go. The language plugin is the one of the installed `@vue/language-core`: both have to be for the same version of Volar, so ask for a version of Vue that is. An adapter for a Vue made for 2.4 also gives each code a `text`, see [The text of a code](#the-text-of-a-code) |
| TSRX | `getLanguageId` → `languages`; `updateVirtualCode` → return a new code; `setup` of `createLanguageServicePlugin` instead of the copy of it, whose internal functions changed. The compile errors stay in the patches of `decorateProgram` and `process.exit`, as they have warnings and codes with letters: keep them by snapshot, or each file is compiled twice |
| Vue Vine | `languages: { typescript: ['.vine.ts'] }`; `createLanguage` of the server; `decodeEmbeddedDocumentUri` and what follows → `context.getEmbeddedDocument(document)`, whose `map` replaces `language.maps.get`; `vineCompileErrs` → `diagnostics`. Its warnings stay in the service plugin |
| golar | `getLanguageId` → `languages`; `createSourceScript` instead of calling the plugins; `getVirtualCodeErrors` → `diagnostics` |
| TSSLint | `createLanguage` → `createServiceScripts`, and its `getServiceScript` instead of `language` for `initialize` and the functions of `lib/node/transform`; `decorateLanguageServiceHost(ts, plugins, getTargetScript, host)`; the plugin with `resolveFileLanguageId` can go |
| storybook-solidjs-vite | `createLanguage` → `createScriptReader` without plugins; `createLanguageServiceHost(ts, sys, [], getScript, projectHost)` |
| prettify-ts, Vue plugin of JetBrains | not language plugins: they read `project.__vue__.language` of the Vue plugin, which that plugin still gives. `toGeneratedOffset` and `toSourceRanges` of `lib/node/transform` replace their own mapping |
