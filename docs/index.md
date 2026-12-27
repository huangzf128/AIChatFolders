# 📁 AI Chat Folders

A browser extension that brings a folder system to ChatGPT, Gemini, Claude, and DeepSeek, helping you organize hundreds of conversations into a structured hierarchy.

---

## Documentation

### Feature Specification

- [English](features.md)
- [中文](features_zn.md)

### Detailed Feature Design

- [Cloud Sync](features/CloudSync.md) — Cross-device sync via chrome.storage.sync
- [Drag & Drop Reordering](features/DragDropReordering.md) — Reorder folders and chats by dragging
- [Native Menu Injection](features/FolderMenuInjection.md) — "Add to Folder" in platform menus
- [Hide Categorized Chats](features/HideChats.md) — Hide chats already in folders from native sidebar
- [Native Chat Sync](features/NativeChatSync.md) — Mirror native deletions/renames automatically
- [Chat Markers](features/ChatMarkers.md) — Visual badges (favorite, green, red, in-progress) on chat leaves
- [Storage Optimization](features/StorageOptimization.md) — Compact on-disk storage layout
- [Collapse AI Answers](features/CollapseAnswers.md) — Fold older AI replies, leaving the latest answer visible
- [Favorites (Starred Chats)](features/Favorites.md) — Star a saved chat as favorite with a filled star marker

### Changelog

- [CHANGELOG](CHANGELOG.md)

### Troubleshooting

Diagnostic logging is **off by default** — the shipped extension writes nothing
to the console. All output goes through one shared module,
[`src/utils/logger.ts`](../src/utils/logger.ts), whose single switch is a
compile-time constant:

```ts
export const ISDEBUG = false;

export function isDebug(): boolean {
	return ISDEBUG;
}
```

To investigate a problem, set `ISDEBUG` to `true`, run `npm run build`, and
reload the platform page. Every diagnostic line is prefixed
`[AIChatFolders:<tag>]`, so the whole extension's output can be filtered in
DevTools with a single `AIChatFolders` substring. The tag identifies the
source: a platform id (`claude`, `gemini`, `chatgpt`, `deepseek`) for adapters,
`bridge:<area>` for the MAIN-world bridges, and a module name (`options`,
`lifecycle`) elsewhere.

Because the switch is compiled in, there is no runtime toggle and no
`localStorage` key to set or clear — flip the constant back to `false` and
rebuild for a release build.

The adapter base class also logs selector health on every click and
dumps the current DOM when a menu selector stops matching, which is what makes a
platform redesign (like Claude's 2026-12 rewrite) show up as console output
instead of a silently dead menu entry. The snapshot is deliberately taken on the
click rather than in `init()`: at init the SPA's sidebar is usually still
rendering, so every selector reads as `DEAD` and the report cannot tell "not
rendered yet" from "no longer matches". When the chat-row selector still matches,
one row is outlined too, so the link, the action button and the row wrapper can
all be read off a single dump; when it no longer matches, the sidebar container
is outlined instead (depth 2), so the row-level siblings are still visible — the
one situation the snapshot exists for is also the one where the row outline
cannot run. The native menu is never outlined here, since it does not exist until
opened and one menu subtree is too large to paste into a report.

Two node formatters exist and the choice matters:

* `describeEl()` — curated attribute whitelist (`role`, `aria-*`,
  `data-test-id`, `data-testid`), at most six class names. Short and readable,
  but it hides a `data-*` key that was *renamed*, which is the usual symptom of
  a redesign.
* `describeNode()` — every attribute except `style`, at most four class names.
  Used by every tree dump and by `logSelectorProbe()`'s default formatter, since
  both only run when a selector already missed.

Clip lengths are set for readability rather than for compactness: attribute
values keep 80 characters (Gemini prefixes row and menu labels with `「…」`,
and cutting at 40 could remove the only identifying part of the label) and leaf
text snippets keep 60. Menu outlines default to six levels
(`logLastOpenMenu()`) because a menu panel → group → item → text chain already
spends three or four, leaving little room for a redesign's extra wrappers.

#### Guarding a `logDebug()` call site

`logDebug()` returns early when debugging is off, but that check runs *after*
the caller has evaluated its arguments. `logDebug(tag, describeEl(el))` therefore
still walks the DOM and formats the string even though the result is discarded.
So the rule is:

* arguments that are literals or references already in hand (`'init() called'`,
  `chatId`, `this.currentTargetChat`) — no call-site guard needed, the
  in-function check is enough;
* arguments that *compute* something (`describeEl()`, `dumpDomTree()`,
  `querySelectorAll()`, `.slice()`) — wrap the call in `if (isDebug())`, or move
  the computation inside the branch when the `if` would otherwise be a one-liner
  around a large argument list.

The shared helpers on `LeftSidebarAdapter` (`logSelectorHealth()`,
`logDomTree()`, `logAncestors()`, `logSelectorProbe()`, `logLastOpenMenu()`,
`scheduleMenuSnapshot()`) already early-return on `isDebug()`, so everything they
print is covered by that single check.

`logWarn()` and `logError()` are a different category and are deliberately
**not** gated: they report failures that actually occurred (a token that failed
to parse, a settings write that failed, a bridge body that failed to clone), not
diagnostics. They are the original `console.warn` / `console.error` calls from
before the shared module existed, renamed so the whole extension's output shares
one filterable prefix.