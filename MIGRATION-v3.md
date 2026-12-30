# Migrating to Volar.js 3

Volar.js 3 has two goals, and every breaking change below follows from one of them:

- Volar.js no longer maintains a TypeScript integration of its own. TypeScript 7.1 reads other languages through
  content mappers (`contentMappers` in `tsconfig.json`); a language that needs type checking ships one.
- A language plugin generates code in the model of those content mappers, so that one code generator can serve both: from a
  file name and a text, without a memory of its own.

This page is for authors of language plugins, service plugins and language servers.

## Removed packages

| Package | Instead |
|---|---|
| `@volar/typescript` | a TypeScript 7.1 content mapper |
| `@volar/kit` | `createLanguageService` of `@volar/language-service` |
| `@volar/eslint` | none |

## Mappings

`Mapping`, `CodeMapping`, `CodeInformation` and `SourceMap` are removed. `VirtualCode.mappings` is a list of
`SpanMapSegment`, one object per range:

```ts
// before
const mappings: CodeMapping[] = [{
	sourceOffsets: [10],
	generatedOffsets: [30],
	lengths: [5],
	data: { semantic: true, navigation: true },
}];

// after
const mappings: SpanMapSegment[] = [{
	originalStart: 10,
	originalEnd: 15,
	virtualStart: 30,
	virtualEnd: 35,
	kind: SpanMapKind.Verbatim,
	features: SpanMapFeature.Hover | SpanMapFeature.Definition | SpanMapFeature.References,
}];
```

- A mapping with several offsets becomes one segment per offset.
- `kind` is `Verbatim` if both ranges hold the same text, else `Atom`; see
  [Verbatim segments hold the same text](#verbatim-segments-hold-the-same-text).
- `features` are the language features that use the segment, all of them if it is omitted:

| `CodeInformation` | `SpanMapFeature` |
|---|---|
| `completion` | `Completion`, `AutoInsert`, `SignatureHelp` |
| `semantic` | `Hover` (inline values too), `InlayHints`, `CodeLens`, `SemanticTokens` |
| `navigation` | `Definition`, `TypeDefinition`, `Implementation`, `References` (monikers too), `DocumentHighlights`, `Rename`, `CallHierarchy` (type hierarchy too) |
| `structure` | `DocumentSymbols` (colors and document links too), `FoldingRanges`, `SelectionRanges`, `LinkedEditing` |
| `format` | `Formatting` |
| `verification` | `CodeActions`; diagnostics have no feature, they are reported wherever a segment maps their range |

The callbacks of `CodeInformation` (`shouldReport`, `shouldHighlight`, `shouldRename`, `resolveRenameNewName`,
`resolveRenameEditText`) have no counterpart: filter or change the result in the service plugin that provides it.

### Segments do not overlap

As in a content mapper, the segments of one virtual code are disjoint in the generated text and lie inside both texts. Their
order does not matter. Reading the map of others throws, so every request for the file fails with an error like this, and the
language server goes on with the other files:

> Invalid mappings of the virtual code "template" of file:///a.vue: the segment { virtualStart: 3, virtualEnd: 7,
> originalStart: 4, originalEnd: 8 } overlaps the segment { virtualStart: 0, virtualEnd: 4, … } in the generated text.

One source range can still map to several generated ranges. What no longer works is a mapping of a whole expression around the
mappings of its parts. Keep the parts, and map the generated text between them only if a result can point at it:

```ts
// source:    user?.name
// generated: (user ? user.name : undefined)

// before: the expression, and its names inside of it
mappings: [atom(source.expression, generated.expression), verbatim(source.user, generated.user), verbatim(source.name, generated.name)],

// after: the names; a range from `user` to `name` still maps, through both of them
mappings: [verbatim(source.user, generated.user), verbatim(source.name, generated.name)],
```

### Verbatim segments hold the same text

A `Verbatim` segment whose two texts differ is such an error too:

> Invalid mappings of the virtual code "template" of file:///a.pug: the segment { … } is verbatim, but the generated text has
> "class" where the source has ".".

An offset inside such a segment has no counterpart, but it mapped to one, and an edit went there as an exact one. Compare the
texts, not only their lengths, where the generator may write something else than the source: a decoded entity, another quote, a
name for a shorthand.

```ts
// source: .    generated: class

// before
{ originalStart: 1, originalEnd: 2, virtualStart: 7, virtualEnd: 12, kind: SpanMapKind.Verbatim }

// after: the two stand for each other as a whole
{ originalStart: 1, originalEnd: 2, virtualStart: 7, virtualEnd: 12, kind: SpanMapKind.Atom }
```

A generator that blanks parts of the source with spaces, as for the code blocks of Markdown, keeps the length but not the text.
It maps the parts that it kept, each with a segment of its own, and leaves out the blanked ones. One `Atom` over the whole text
would lose the positions inside.

```ts
// before: one segment over the whole file
const mappings = [verbatim(0, source.length)];

// after: `blanked` are the ranges that the generator overwrote, in order
const mappings: SpanMapSegment[] = [];
let start = 0;
for (const range of [...blanked, { start: source.length, end: source.length }]) {
	if (start < range.start) {
		mappings.push(verbatim(start, range.start));
	}
	start = range.end;
}

function verbatim(start: number, end: number): SpanMapSegment {
	return { originalStart: start, originalEnd: end, virtualStart: start, virtualEnd: end, kind: SpanMapKind.Verbatim };
}
```

### Reading a map

A map has the methods and the results of `SpanMap` of `typescript/ast`, so what you know of one is true of the other. Volar.js
brings its own implementation, `SpanMap` of `@volar/language-core`, and does not depend on `typescript`. `language.mapperFactory`
is removed.

| `SourceMap` | `SpanMap` |
|---|---|
| `toSourceLocation(offset)`, the first result | `virtualToOriginalPosition(position)` |
| the same with a filter | `virtualToOriginalPositionForFeature(position, feature)` |
| `toSourceRange(start, end, fallbackToAnyMatch)`, the first result | `virtualToOriginalSpan({ pos, end })` |
| the same with a filter | `virtualToOriginalSpanForFeature({ pos, end }, feature)` |
| `toGeneratedLocation(offset, filter)` | `originalToVirtualPositions(position, feature)`, an array |
| `toGeneratedRange(start, end, fallbackToAnyMatch, filter)` | `originalToVirtualSpans({ pos, end }, feature)`, an array |

```ts
// before
for (const [sourceOffset] of map.toSourceLocation(offset, data => isHoverEnabled(data))) { /* ... */ }

// after
const { position, fidelity } = map.virtualToOriginalPositionForFeature(offset, SpanMapFeature.Hover);
if (fidelity !== SpanMapFidelity.None) { /* ... */ }
```

- The two directions differ: a place in the generated code has one place in the source, a place in the source any number in
  the generated code.
- Always check `fidelity` on the way to the source. Generated text that no segment covers has a position too, the end of the
  segment before it, with the fidelity `None`. A range that starts or ends in such text, or goes over several segments, is
  `Approximate`.
- The end of a segment does not belong to it, unless it is the last segment. If two segments touch, their common offset is the
  start of the second one (in Volar.js 2, the end of the first one came first):

  ```ts
  // source:    a b      `a` is 0-1, `b` is 2-3
  // generated: ab       `a` is 0-1, `b` is 1-2
  map.virtualToOriginalPosition(1).position; // 2, the start of `b`; before: 1, the end of `a`
  ```
- A position in an `Atom` maps to the start of its source range, and so does the end of the last segment if that is an `Atom`:

  ```ts
  // source:    name     generated: renamed (one atom)
  map.virtualToOriginalPosition(3).position; // 0; before: 3
  map.virtualToOriginalPosition(7).position; // 0; before: 4
  ```
- `feature` is required on the way to the generated code. `SpanMapFeature.All` finds the segments with any feature, not those
  with `features: 0`: omit `features` if a segment should be found.
- `translateOffset` and `binarySearch` are no longer exported.

Results of service plugins are mapped by Volar.js, with two rules of its own on top:

- The end of a segment is a place in the source, also if generated text follows it or the segment is the last one and an atom.
  An inlay hint behind a word appears behind the word in the source.
- A range over several segments maps only if it starts and ends at places in the source, inside a segment or at its edge. Where
  generated text is in front of its end, it goes to the start of the segment there, not only to the end of the one before.

### Text edits

As in TypeScript 7.1, an edit of the generated code is written to the source only through one `Verbatim` segment that has all of
its range, and the `features` of that segment do not matter: they say where a request starts and what it shows.

```ts
// before: no quick fix, as its edit needed the rename feature too
{ ...segment, kind: SpanMapKind.Verbatim, features: SpanMapFeature.CodeActions | SpanMapFeature.Rename }

// after
{ ...segment, kind: SpanMapKind.Verbatim, features: SpanMapFeature.CodeActions }
```

What happens to an edit with no such place depends on the request:

| Request | An edit without a place |
|---|---|
| rename, file rename | is left out, the others are made. A rename does not start at a name that it could not write |
| code action, document drop | the whole action is left out |
| completion | the item is left out. If the edit comes with `completionItem/resolve`, the item adds none of its `additionalTextEdits` |
| inlay hint, color | the hint has no `textEdits`, the form of the color is not offered |
| formatting | is left out, unless the source has the same text there apart from white space |

- **A rename no longer writes through an `Atom`**, such as the name of a component in another case: the new name went there as it is. To
  write it in the form of that place, add the edit in the service plugin that provides the rename.
- **A rename also writes a place that is mapped without `SpanMapFeature.Rename`.** Leave that feature out to keep a rename from
  starting at a place. To keep it from writing there, map the place as an `Atom`.
- A service plugin that maps edits itself uses `getSourceEditRange` in place of `getSourceRange`.

### Linked mappings

`VirtualCode.linkedCodeMappings`, `Language.linkedCodeMaps` and `LinkedCodeMap` are removed. They told Volar.js that two
places of the generated code are the same name. Say it with `mappings` instead: map the source name to each of its
places in the generated code.

```ts
// source:    let count
// generated: let count; ({ count: count })

// before: the source name maps to the variable, and a link leads on to the property
mappings: [segment(source.count, generated.variable)],
linkedCodeMappings: [link(generated.variable, generated.property)],

// after: the source name maps to the variable and to the property
mappings: [
	segment(source.count, generated.variable),
	segment(source.count, generated.property),
],
```

From the source name, definition, references, rename and highlights ask at every generated place and merge the answers.
Definition from a usage of either place leads to the source name.

A search that starts at a usage does not go on to the other name, which a link did: references from a usage of the
property list the usages of the property and the declaration, not the usages of the variable. TypeScript 7.1 searches a
content-mapped file in the same way. For a complete search from there, generate code in which both names are one symbol,
or merge the results in the service plugin.

### One source per virtual code

A virtual code maps to the script it is generated from and to no other, as a file does in a content mapper.
`VirtualCode.associatedScriptMappings`, `CodegenContext.getAssociatedScript` and the fields `targetIds`,
`associatedIds` and `isAssociationDirty` of `SourceScript` are removed.

A plugin that generated one virtual code from two files, for example from a component and its external template,
generates one per file. What the code of the template needs to know about the component, it gets by importing it, so
that the type checker connects the two files instead of the mappings:

```ts
// before: component.ts and template.html are one virtual code of component.ts
createVirtualCode(id, languageId, snapshot, ctx) {
	const template = ctx.getAssociatedScript(templateId);
	return { ...code, mappings, associatedScriptMappings: new Map([[templateId, templateMappings]]) };
}

// after: template.html has a virtual code of its own, which starts with
//   import type { Component } from './component';
createVirtualCode(fileName, text) {
	return { embeddedCodes: [fileName.endsWith('.html') ? generateTemplate(text) : generateComponent(text)] };
}
```

A virtual code is generated again when its own file changes, never because another file did: a generator that has to
read the content of a second file is not supported.

A service plugin that knows a place in another file returns the URI and the range of that file itself.

## Language plugins

A language plugin is one pure function, `createVirtualCode`. It gets the name and the text of a file and returns
[the code that is generated from it](#only-generated-code), which it never changes afterwards:

```ts
// before
const plugin: LanguagePlugin<URI, MyCode> = {
	getLanguageId: uri => uri.path.endsWith('.my') ? 'my' : undefined,
	createVirtualCode(uri, languageId, snapshot) {
		if (languageId === 'my') {
			return new MyCode(snapshot);
		}
	},
	updateVirtualCode(uri, code, snapshot) {
		code.update(snapshot);
		return code;
	},
};

// after
const plugin: LanguagePlugin<MyCode> = {
	createVirtualCode: (fileName, text, old) => new MyCode(fileName, text, old),
};
```

- **A request works with one version of a file.** `updateVirtualCode` changed the code that a waiting request still read, so an
  edit during the request gave it places of another text. There is no `updateVirtualCode` now, and `old` takes its place: a
  result for an earlier text of the file, to take parts over from that did not change. It is an optimization only. Return what
  you would return without it, change nothing that others can read of `old`, and do not refer to it from the result. A plugin
  that does not need it leaves the parameter out.
- **The first parameter is a file name**, a string with slashes, no longer the script ID. A document that is not a file has a name
  that begins with `^/`, such as `^/untitled/ts-nul-authority/Untitled-1`. `getFileName(uri)` of `@volar/language-service` gives
  the name of a URI.
- **The host decides which files a plugin gets**, as `contentMappers` in `tsconfig.json` does for TypeScript. `getLanguageId` and
  `extensions` are removed, the plugin is not told the language ID, and it always returns an object. A plugin for two languages
  becomes two plugins. See [`createLanguageService`](#createlanguageservice).
- **Texts are strings.** `VirtualCode.snapshot` is now `VirtualCode.text`, and `IScriptSnapshot` is removed. A plugin that read
  `getChangeRange` compares `text` with the text of `old`.
- **The `id` of a virtual code may be any text.** It was used as the authority of a URI, so it had to be in lowercase. Two codes of one
  file with the same ID are an error now; one of them was lost without a word before.
- `disposeVirtualCode` is removed: a plugin keeps nothing for a file.
- `typescript`, `isAssociatedFileOnly` and the `CodegenContext` are removed, the first two with `@volar/typescript`. For the last,
  see [One source per virtual code](#one-source-per-virtual-code).

### Only generated code

`createVirtualCode` returns what is generated from a file and no code for the file itself, as a content mapper does. The object that
it returns is not a virtual code: it has no `languageId` and no `mappings`, and all codes are in its `embeddedCodes`, which is an
empty list if there are none. An object with one of those two fields is an error.

```ts
// before: a root code that is a copy of the file
createVirtualCode: (uri, languageId, snapshot) => ({
	id: 'root',
	languageId: 'my',
	snapshot,
	mappings: [wholeFile],
	embeddedCodes: [generateTypeScript(snapshot)],
}),

// after
createVirtualCode: (fileName, text) => ({
	embeddedCodes: [generateTypeScript(text)],
}),
```

- If the root code was the file, leave it out: [the file is a document](#the-file-is-a-document) without it.
- If the root code was generated, such as the TypeScript of the whole file, put it into `embeddedCodes`.
- The object may have more fields for your service plugins, such as the syntax tree of the file. They read it from
  `script.generated.root`.

## Service plugins

### A plugin is asked for what it declares

**A plugin that has a function without the capability for it is silent now, and there is no message about it.** A server announces its
features by the `capabilities` of the plugins, but a request asked every plugin that had the function. So a function
without a capability worked as long as another plugin declared the feature. Now the capability is needed for both:

```ts
// before: the hover worked if another plugin of the server declared `hoverProvider`
const plugin: LanguageServicePlugin = {
	capabilities: {},
	create: () => ({ provideHover }),
};

// after
const plugin: LanguageServicePlugin = {
	capabilities: { hoverProvider: true },
	create: () => ({ provideHover }),
};
```

Most functions and capabilities have the same name. These differ:

| Function | Capability |
|---|---|
| `resolveCompletionItem`, `resolveCodeAction`, `resolveCodeLens`, `resolveDocumentLink`, `resolveInlayHint`, `resolveWorkspaceSymbol` | `resolveProvider: true` in the capability of the feature, such as `completionProvider: { resolveProvider: true }` |
| `provideRenameRange` | `renameProvider: { prepareProvider: true }` |
| `provideWorkspaceDiagnostics` | `workspaceDiagnostics: true` in `diagnosticProvider` |
| `provideReferencesCodeLensRanges` | `codeLensProvider` |
| `provideColorPresentations` | `colorProvider` |
| `resolveEmbeddedCodeFormattingOptions` | `documentFormattingProvider` |

`provide` and `dispose` need none. The list of service plugins in Volar Labs shows what each plugin declares.

To switch a feature of another plugin off, leave its capability out. That was not enough before: as long as another
plugin declared the feature, the plugin was asked for it all the same.

```ts
const html = createHtmlService();

// before
const plugin: LanguageServicePlugin = {
	...html,
	capabilities: { ...html.capabilities, documentFormattingProvider: undefined },
	create: context => ({ ...html.create(context), provideDocumentFormattingEdits: undefined }),
};

// after
const plugin: LanguageServicePlugin = {
	...html,
	capabilities: { ...html.capabilities, documentFormattingProvider: undefined },
};
```

To change what another plugin answers, wrap its function. A function that you add to it needs its capability too.

```ts
const plugin: LanguageServicePlugin = {
	...html,
	create(context) {
		const instance = html.create(context);
		return {
			...instance,
			async provideHover(document, position, token) {
				const hover = await instance.provideHover?.(document, position, token);
				return hover && withoutReferences(hover);
			},
		};
	},
};
```

### Workspace diagnostics

`provideWorkspaceDiagnostics` returns reports of the kind `full` only: it is not told the results that the editor has, so it cannot know
what is unchanged. Volar.js makes one report for a file from those of all plugins, of all documents that are generated from the file, and of
all projects that have it.

### Completion of several plugins

The answer has the items of all plugins for one document: the innermost one at the cursor for which a plugin has items. It is the rule
of VS Code for extensions that complete the same language. `isAdditionalCompletion` is removed:

```ts
// before: without the flag, only one of `html` and `tags` had an answer, whichever came first
const tags: LanguageServicePlugin = {
	capabilities: { completionProvider: {} },
	create: () => ({
		isAdditionalCompletion: true,
		provideCompletionItems: document => document.languageId === 'html' ? getTags() : undefined,
	}),
};

// after
const tags: LanguageServicePlugin = {
	capabilities: { completionProvider: {} },
	create: () => ({
		provideCompletionItems: document => document.languageId === 'html' ? getTags() : undefined,
	}),
};
```

- **A plugin does not keep the ones behind it from being asked any more.** If yours was in front of another one to replace its list,
  the user sees both lists now. Take the place away from the other plugin, see below.
- **A plugin with the flag is asked in the documents around the innermost one too**, until one has items. It was asked
  at the first place of the cursor only: where an embedded document is at the cursor and has no items, a plugin for tag names,
  for example, was left out.
- **The `itemDefaults` of a list are written into its items**, and the answer has none. Those of the first list were used for the
  items of all.
- A plugin that throws has no items, and the other ones are asked. The whole request failed before.
- **An empty list is not an answer**, now as before: the document around this one is asked. To keep a place from the completion of HTML, for example
  because it is an expression of your language, wrap that plugin:

  ```ts
  const plugin: LanguageServicePlugin = {
  	...html,
  	create(context) {
  		const instance = html.create(context);
  		return {
  			...instance,
  			provideCompletionItems(document, position, ...rest) {
  				if (!isExpression(document, position)) {
  					return instance.provideCompletionItems?.(document, position, ...rest);
  				}
  			},
  		};
  	},
  };
  ```

  A mapping without `SpanMapFeature.Completion` is not enough at its end: behind `@foo.`, the cursor is also at the start of the
  `</div>` that follows.

### Formatting

A formatter changes the text of its own code only. Each character of a file belongs to the innermost virtual code that maps it with
`SpanMapFeature.Formatting`, which a segment without `features` has too, and what a formatter changes anywhere else is left out.
Text that is mapped twice is formatted in the first place only, and text in an `Atom` or `Alias` is not changed at all.

White space at the ends of an inner code is changed by both formatters, one after the other: the outer one has the last word if the
code and its ends are on one line, the inner one if there is a line break.

- Where another code is in its text, `provideDocumentFormattingEdits` gets words of the letter `\ua78f` instead: one for each line, as
  wide as the line will be, with the line breaks and the indentation of the file. A formatter need not be told any more to keep away
  from `{{ }}` or the like. A blank at an end of such a code is a `\v`: `\s` finds it, and no line is broken there.
- An inner code with `SpanMapFeature.Formatting` that no formatter takes stays as it is, without a warning: the user sees that nothing
  is formatted there. If yours formats the languages in its text by itself, as Prettier does with a `<script>`, take the feature from
  the segments of those codes.
- A formatter that leaves out the white space around its text takes no line break away from the ends of its code. One that writes
  white space there needs it in a segment of the code, or it writes more at each run.
- It may answer with one edit for the whole text, also for a selection: what changes no more than white space is applied in the
  selected lines only. If your formatter changes more than that, let it keep to `range`: such an answer is applied as a whole.
- `\n` in an edit becomes the line break that the file has.

All codes are formatted in the file as it is. `createVirtualCode` is not called for copies of it any more, and
`context.getEmbeddedDocument(document)` gives the code and the script of the file.

### The file is a document

Each service plugin is asked about the file itself too, behind the documents that are generated from it, and also if a language
plugin made no code for the file. It was asked about the generated documents only, so the root code had to be a copy of
the file for a plugin that formats it or lists its symbols; see [Only generated code](#only-generated-code).

- `document.uri` and `document.languageId` are those of the editor, without the language ID that a root code gave it:

  ```ts
  provideDocumentSymbols(document) {
  	if (document.languageId === 'my') { // the language ID of the file in the editor
  		return getSymbols(document);
  	}
  },
  ```

  A plugin that answers whatever the language ID is answers for the file now, too: let it look at `document.languageId`.
- `context.getEmbeddedDocument(document)` has an answer for the file, whose `code` is `undefined`:

  ```ts
  // before: there is nothing for a file without generated code, and the root code is the file
  const isFile = !embedded || embedded.code.id === 'root';

  // after
  const isFile = !embedded?.code;
  ```
- A formatter gets no `embeddedCodeContext` for the file, and `resolveEmbeddedCodeFormattingOptions` is called for the codes in
  it only.
- A file without a language plugin takes the same way as one with generated code. What changes for it: the answer of a formatter
  becomes small edits with the line break of the file, and for a selection white space is changed in the selected lines
  only; the edits in `documentChanges` have the version `null`, since a `document.version` that a plugin puts there is
  not the one that the editor counts; and a code action or a rename whose edit has nothing in it is left out.

### An edit behind a request

An editor that sends a request, and then an edit because the user goes on typing, puts the answer into the text that it had when
it asked. A server could have the edit already when it came to the request, and answered for the new text at the position in the
old one. It answers for the text of the request now, so the `document` that a service plugin is given can be older than the file
is in `context.getScript(uri)`, in `server.documents` or in another process.

- `context.getEmbeddedDocument(document)` has what belongs to that `document`, see [below](#createlanguageservice).
- If your plugin asks something that only knows the newest text, compare the two. If it can give no answer for `document`, let it
  throw an error with the `code` -32801, `ContentModified` in LSP: the request ends with it. For most requests, an editor then has no
  answer until it asks the next time, so answer where you can, as for a completion at a place that the edit did not touch.

If your server answers a request of its own through `languageService`, take the text when the request comes, before anything is
awaited, and ask about that:

```ts
connection.onRequest('my/request', async ({ uri, position }) => {
	const parsedUri = URI.parse(uri);
	const document = server.documents.get(parsedUri)!;
	const { languageId } = document;
	const text = document.getText();
	const languageService = await server.project.getLanguageService(parsedUri);
	return languageService.forVersion(parsedUri, { uri, languageId, getText: () => text }).getHover(parsedUri, position);
});
```

## `createLanguageService`

- `createLanguage` is removed, and so are `Language`, `sync`, `language.scripts` and `language.maps`. The first argument of
  `createLanguageService` is now the host, which owns the documents and says which plugin each of them is for:

  ```ts
  // before
  const language = createLanguage([vue, vitePress], createUriMap(), uri => {
  	const document = documents.get(uri.toString());
  	if (document) {
  		language.scripts.set(uri, toSnapshot(document), document.languageId);
  	}
  	else {
  		language.scripts.delete(uri);
  	}
  });
  createLanguageService(language, servicePlugins, env);

  // after
  createLanguageService(
  	{
  		getDocument: uri => documents.get(uri.toString()),
  		getLanguagePlugin: ({ uri, languageId }) =>
  			languageId === 'vue' ? vue : languageId === 'markdown' && uri.endsWith('.vue.md') ? vitePress : undefined,
  	},
  	servicePlugins,
  	env,
  );
  ```

  A `TextDocument` is such a document. It may change in place, and there is nothing to report: a request reads it once. Return the
  same object as long as the document is open. The last version is kept with it, and goes when the host drops it.
- A service plugin reads files and generated documents with two functions of its context:

  | Before | After |
  |---|---|
  | `context.language.scripts.get(uri)` | `context.getScript(uri)` |
  | `script.id`, `script.languageId`, `script.snapshot` | `script.uri`, `script.document` |
  | `context.documents.get(uri, languageId, snapshot)` | the `document` and `source` of the results |
  | `context.decodeEmbeddedDocumentUri(URI.parse(document.uri))`, `script.generated.embeddedCodes.get(id)`, `context.language.maps.get(code)` | `context.getEmbeddedDocument(document)`, which has `script`, `code`, `source` and `map` |
  | `script.generated.embeddedCodes.get(id)` | `script.documents.get(id)?.code`; `script.documents` has the file itself too, by the ID `undefined` |

  Give `getEmbeddedDocument` the document that your plugin was asked about, not its URI: then the result has the text of that
  document also if the user typed since. With a URI you get the version of now. Two versions of a file share the document of a code
  whose text did not change. When your plugin is asked about it, it leads to the version of that request, but while your plugin
  waits, another request can be for the text after an edit elsewhere in the file. So take `source`, `map` and `script` before you
  wait for anything. For a `TextDocument` that you make yourself, as `volar-service-html` does to indent what it formats, there is
  no result: pass its URI.

  A script and its code are never changed, so what you keep for one, for example in a `WeakMap`, stays true.
- The URI of a generated document is `volar-embedded-content:/<id>/<document URI>`, each part encoded; it was
  `volar-embedded-content://<id>/<document URI>`. Read and write it with `decodeEmbeddedDocumentUri` and
  `encodeEmbeddedDocumentUri`.
- `context.disabledEmbeddedDocumentUris` is a `Set` of the URIs as strings.
- `FileMap` of `@volar/language-core` and `stringToSnapshot` are removed.
- The fourth parameter `project`, `LanguageServiceContext.project` and the type `ProjectContext` are removed. Volar.js' own
  TypeScript project was their producer, and `volar-service-typescript` its reader: that package and
  `volar-service-typescript-twoslash-queries` stay on version 0.0.x, for Volar.js 2.4.

  A service plugin that needs something of its host takes it as an argument when it is created. A host with several projects
  creates the plugins of each language service on their own:

  ```ts
  // before
  declare module '@volar/language-service' {
  	interface ProjectContext { myLang?: MyLangProject }
  }
  const plugin: LanguageServicePlugin = {
  	capabilities: { hoverProvider: true },
  	create: context => ({ provideHover: document => context.project.myLang?.hover(document) }),
  };
  createLanguageService(language, [plugin], env, { myLang });

  // after
  const createPlugin = (myLang: MyLangProject): LanguageServicePlugin => ({
  	capabilities: { hoverProvider: true },
  	create: () => ({ provideHover: document => myLang.hover(document) }),
  });
  createLanguageService(host, [createPlugin(myLang)], env);
  ```

  Plugins that do not know each other share it as before with `provide` and `context.inject`: one plugin of the language service
  provides `myLang/project`, and the others inject it.
- `getSourceRange`, `getSourcePosition`, `getGeneratedRanges`, `getGeneratedPositions` and `MappedDocument`
  are exports of `@volar/language-service`. Import them from there, not from `@volar/language-service/lib/utils/…`.
  `MappedDocument` is an object `{ source, document, map }`; it was the tuple `DocumentsAndMap`.
- A declaration, type definition or implementation in generated code that has no place in the source no longer gives a link
  into the generated document, which an editor cannot open. As for a definition, the link goes to the start of the file, or is
  left out if that is the file of the request.
- `transformSelectionRanges` returns one entry per selection range, `undefined` for one without a place in the source. It left
  those out, so that the entries behind them belonged to the wrong cursors. A service plugin gives an empty range at the cursor
  for them, as the protocol asks for one range per cursor.
- `getDefinition` and its siblings, and `getReferences`, return `undefined` if no service plugin has an answer, as the other
  requests do. They returned an empty array.

## `@volar/language-server`

- `createTypeScriptProject`, `loadTsdkByPath` and `loadTsdkByUrl` are removed.
- `createSimpleProject` takes the function that chooses the plugin of a document, instead of a list of plugins that are all asked:

  ```ts
  // before
  createSimpleProject([vue]);

  // after
  createSimpleProject(({ languageId }) => languageId === 'vue' ? vue : undefined);
  ```
- `server.documents` gives plain `TextDocument` objects, without `getSnapshot`.
- `GetMatchTsConfigRequest` and `ReloadProjectNotification` are removed from the protocol.

## `@volar/vscode`

- `activateTsVersionStatusItem`, `getTsdk`, `activateTsConfigStatusItem` and `activateReloadProjects` are removed.
- `GetVirtualCodeRequest`, which Volar Labs sends, answers one list of `SpanMapSegment` objects, and `currentLabsVersion` moved with
  it. A Volar Labs built for Volar.js 2.4 lists an extension built on Volar.js 3 as incompatible, and the other way
  around: use the Volar Labs of the same major version.
- `virtualCodeId` is left out in the requests of Volar Labs for the document that is the file itself.

`vscode-languageclient` is no dependency of `@volar/vscode` any more. It works with 9 to 12, and the extension chooses: the version decides
which VS Code it runs in. Add it to `package.json`, and remove an override of it:

| `vscode-languageclient` | VS Code | `moduleResolution` in `tsconfig.json` |
|---|---|---|
| `^9.0.1` | 1.82 | any |
| `^12.0.0` | 1.91 | `node16`, `nodenext` or `bundler` |

Without an entry, npm and pnpm keep the version that the lock file has, and install the newest where there is none; Yarn installs none.

## `@volar/monaco`

- `createTypeScriptWorkerLanguageService` is removed; `createSimpleWorkerLanguageService` stays, without its option `setup`.
- `createSimpleWorkerLanguageService` takes `getLanguageId` and `getLanguagePlugin` instead of `languagePlugins`. Monaco does not tell a
  worker the language of a model, so name it, also for the models without a plugin:

  ```ts
  // before
  createSimpleWorkerLanguageService({ workerContext, env, languagePlugins: [vue], languageServicePlugins });

  // after
  createSimpleWorkerLanguageService({
  	workerContext,
  	env,
  	getLanguageId: uri => uri.path.endsWith('.vue') ? 'vue' : 'plaintext',
  	getLanguagePlugin: ({ languageId }) => languageId === 'vue' ? vue : undefined,
  	languageServicePlugins,
  });
  ```
