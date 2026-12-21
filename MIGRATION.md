# From 2.4 to 2.5

## For authors of language plugins

`updateVirtualCode` and `disposeVirtualCode` are no longer called. `createVirtualCode` generates every version of a
file. It gets the code of the previous version as its last argument, when the host kept it.

A plugin that only has `createVirtualCode` works as it is, as long as it never changes a virtual code after it returned it.

```ts
// 2.4
const plugin = {
	createVirtualCode(id, languageId, snapshot) {
		return new MyCode(snapshot);
	},
	updateVirtualCode(id, code, snapshot) {
		code.update(snapshot);
		return code;
	},
	disposeVirtualCode(id, code) {
		cache.delete(id);
	},
};

// 2.5
const plugin = {
	createVirtualCode(id, languageId, snapshot, ctx, old) {
		return new MyCode(snapshot, old);
	},
};
```

What `createVirtualCode` returns:

- It is never changed afterwards, and neither is `old`: a request may still read it.
- It is the same with and without `old`. `old` only saves time, so it can be ignored.
- It does not refer to `old`, or every version of the file stays in memory.
- It may use parts of `old` that did not change as they are. When the text of an embedded code did not change, return the
  same `snapshot` object: what was computed for it is then kept.

There is nothing to dispose: a plugin that keeps a cache by file ID can drop it.

## For users of `Language`

A `SourceScript` is one version of a file, and never changes: `language.scripts.get(id)` returns another object once the
file, or a file its code is generated from too, has changed. Read a script once and pass it on, instead of its ID.

| 2.4 | 2.5 |
| --- | --- |
| `language.scripts.fromVirtualCode(code)` | the script the code was read from |
| `language.maps.forEach(code)` | `language.maps.forEach(code, sourceScript)` |
| `sourceScript.targetIds` | `language.scripts.getTargetIds(sourceScript.id)` |
| `sourceScript.associatedIds` | `sourceScript.associatedScripts` |
| `sourceScript.isAssociationDirty` | removed, `language.scripts.get(id)` is always up to date |

The functions of `@volar/typescript/lib/node/transform` that take a `serviceScript` take the script it was read from
after it, the `targetScript` that `getServiceScript` returns:

```ts
// 2.4
const [serviceScript, targetScript, sourceScript] = getServiceScript(language, fileName);
toGeneratedOffset(language, serviceScript, sourceScript, position, filter);

// 2.5
toGeneratedOffset(language, serviceScript, targetScript, sourceScript, position, filter);
```

A request of `@volar/language-service` reads each file once. The `context` that its features are given is made for the
request; plugins still get the one of the language service, which reads the latest version.
