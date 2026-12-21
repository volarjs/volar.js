# Migrating to Volar.js 3

Volar.js 3 has two goals, and every breaking change below follows from one of them:

- Volar.js no longer maintains a TypeScript integration of its own. TypeScript 7.1 reads other languages through
  content mappers (`contentMappers` in `tsconfig.json`); a language that needs type checking ships one.
- A language plugin describes generated code in the model of those content mappers, so that one code generator can
  serve both.

This page is for authors of language plugins, service plugins and language servers.

## Removed packages

| Package | Instead |
|---|---|
| `@volar/typescript` | a TypeScript 7.1 content mapper |
| `@volar/kit` | `createLanguage` and `createLanguageService` of `@volar/language-service` |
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
order does not matter. `language.maps.get` throws for others, so every request for the file fails with an error like this,
and the language server goes on with the other files:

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

A `Verbatim` segment whose two texts differ is an error of `language.maps.get` too:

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

A map has the methods and the results of `SpanMap` of `typescript/ast`, so what you know of one is true of the other, and
`language.mapperFactory = segments => new ts.SpanMap(segments)` works. Volar.js brings its own implementation and does not
depend on `typescript`.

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
  An inlay hint behind a word, or a completion that inserts at the cursor behind it, appears behind the word in the source.
- A range over several segments maps only if it starts and ends at places in the source, inside a segment or at its edge. A
  formatting or completion edit that starts or ends in generated text is dropped instead of applied at a guessed place.
  Where generated text is in front of its end, it goes to the start of the segment there, not only to the end of the one before.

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
createVirtualCode(id, languageId, snapshot) {
	return languageId === 'html' ? generateTemplate(snapshot) : generateComponent(snapshot);
}
```

A virtual code is generated again when its own script changes, never because another file did: a generator that has to
read the content of a second file is not supported.

A service plugin that knows a place in another file returns the URI and the range of that file itself.

`language.maps.forEach` is removed, and `language.maps.get` takes only the virtual code:

```ts
// before
for (const [sourceScript, map] of language.maps.forEach(virtualCode)) { /* ... */ }
language.maps.get(virtualCode, sourceScript);

// after
const sourceScript = language.scripts.fromVirtualCode(virtualCode);
const map = language.maps.get(virtualCode);
```

## Language plugins

- `LanguagePlugin.typescript` is gone with `@volar/typescript`.
- `LanguagePlugin.isAssociatedFileOnly` and `SourceScript.associatedOnly` are removed. They kept such a file out of
  the TypeScript program of Volar's TypeScript plugin. Return `undefined` from `createVirtualCode` for a file that has
  no generated code of its own.
- `LanguagePlugin.extensions` is removed. The host says which plugins may map a file, with the fourth argument of
  `language.scripts.set`. That argument now counts for `getLanguageId` too, and stays in force when the language ID of the
  file changes; before, all plugins were asked in both cases.

  ```ts
  // before
  const language = createLanguage([{ ...vue, extensions: ['.vue'] }, { ...vitePress, extensions: ['.vue.md'] }], scripts, sync);
  language.scripts.set(uri, snapshot, languageId);

  // after
  const language = createLanguage([vue, vitePress], scripts, sync);
  const plugins = uri.path.endsWith('.vue.md') ? [vitePress] : uri.path.endsWith('.vue') ? [vue] : [];
  language.scripts.set(uri, snapshot, languageId, plugins);
  ```

  Where Volar.js calls `scripts.set` for you (`createSimpleProject`, `createSimpleWorkerLanguageService`), all plugins are
  asked: return `undefined` from `createVirtualCode` for a file that is not for the plugin.
- `language.scripts.set` returns `undefined` only if the file has no language ID. It also did so for changed content when the script
  had no generated code, or when its plugin gave no virtual code for the new content. A changed script without generated code
  is now handled as a new one: the plugins are asked again. If a plugin throws, nothing is stored, and the next call asks it again;
  before, the script stayed without generated code, or with the one of the old content.
- `createVirtualCode` and `updateVirtualCode` no longer receive a `CodegenContext`; see
  [One source per virtual code](#one-source-per-virtual-code).

## `createLanguageService`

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
  createLanguageService(language, [createPlugin(myLang)], env);
  ```

  Plugins that do not know each other share it as before with `provide` and `context.inject`: one plugin of the language service
  provides `myLang/project`, and the others inject it.
- `getSourceRange`, `getSourcePosition`, `getGeneratedRanges`, `getGeneratedPositions`, `DocumentsAndMap` and `stringToSnapshot`
  are exports of `@volar/language-service`. Import them from there, not from `@volar/language-service/lib/utils/…`.
- A declaration, type definition or implementation in generated code that has no place in the source no longer gives a link
  into the generated document, which an editor cannot open. As for a definition, the link goes to the start of the file, or is
  left out if that is the file of the request.
- `transformSelectionRanges` returns one entry per selection range, `undefined` for one without a place in the source. It left
  those out, so that the entries behind them belonged to the wrong cursors. A service plugin gives an empty range at the cursor
  for them, as the protocol asks for one range per cursor.
- `getDefinition` and its siblings, and `getReferences`, return `undefined` if no service plugin has an answer, as the other
  requests do. They returned an empty array.

## `createLanguage`

- The `sync` callback receives only the script id, and `language.scripts.get` takes only the script id. The removed
  parameters `includeFsFiles` and `shouldRegister` told Volar's TypeScript project whether to read the file system and
  to add a root file. Whether an unopened file is read from disk is decided in your `sync`.
- The fourth parameter `onAssociationDirty` is removed.

## `@volar/language-server`

- `createTypeScriptProject`, `loadTsdkByPath` and `loadTsdkByUrl` are removed; `createSimpleProject` stays.
- `GetMatchTsConfigRequest` and `ReloadProjectNotification` are removed from the protocol.

## `@volar/vscode`

- `activateTsVersionStatusItem`, `getTsdk`, `activateTsConfigStatusItem` and `activateReloadProjects` are removed.
- `GetVirtualCodeRequest`, which Volar Labs sends, answers one list of `SpanMapSegment` objects, and `currentLabsVersion` moved with
  it. A Volar Labs built for Volar.js 2.4 lists an extension built on Volar.js 3 as incompatible, and the other way
  around: use the Volar Labs of the same major version.

## `@volar/monaco`

- `createTypeScriptWorkerLanguageService` is removed; `createSimpleWorkerLanguageService` stays, without its option `setup`. What
  `setup` received as `language` is `languageService.context.language` of the result.
