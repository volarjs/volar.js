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
- `kind` is `Verbatim` if both ranges hold the same text, else `Atom`.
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

Readers of a map call `SpanMap`, whose methods return arrays and take a `SpanMapFeature` instead of a filter
callback; see the [README of `@volar/source-map`](packages/source-map/README.md):

| `SourceMap` | `SpanMap` |
|---|---|
| `toSourceLocation(offset, filter)` | `virtualToOriginalPositions(position, feature)` |
| `toGeneratedLocation(offset, filter)` | `originalToVirtualPositions(position, feature)` |
| `toSourceRange(start, end, fallbackToAnyMatch, filter)` | `virtualToOriginalSpans(start, end, feature)` |
| `toGeneratedRange(start, end, fallbackToAnyMatch, filter)` | `originalToVirtualSpans(start, end, feature)` |

What `fallbackToAnyMatch` allowed is now always returned, with the fidelity `Approximate`; skip those results if you
do not want them. `translateOffset` and `binarySearch` are no longer exported.

## Language plugins

- `LanguagePlugin.typescript` is gone with `@volar/typescript`.
- `LanguagePlugin.isAssociatedFileOnly` and `SourceScript.associatedOnly` are removed. They kept such a file out of
  the TypeScript program of Volar's TypeScript plugin. Return `undefined` from `createVirtualCode` for a file that has
  no generated code of its own.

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
- `GetVirtualCodeRequest`, which Volar Labs sends, answers `SpanMapSegment` objects, and `currentLabsVersion` moved with
  it. A Volar Labs built for Volar.js 2.4 lists an extension built on Volar.js 3 as incompatible, and the other way
  around: use the Volar Labs of the same major version.

## `@volar/monaco`

- `createTypeScriptWorkerLanguageService` is removed; `createSimpleWorkerLanguageService` stays.
