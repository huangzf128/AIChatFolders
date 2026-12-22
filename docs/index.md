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
all be read off a single dump; the native menu is never outlined, since it does
not exist until opened and one menu subtree is too large to paste into a report.