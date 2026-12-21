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
to the console. To turn it on when investigating a problem, open the platform
page's DevTools console and run:

```js
localStorage.setItem('aichatfolders:debug', '1');
location.reload();
```

Turn it back off with `localStorage.setItem('aichatfolders:debug', '0')`.
This single key controls both the isolated-world adapter logger and the
MAIN-world bridge logger, since the bridge reads the page's own `localStorage`.