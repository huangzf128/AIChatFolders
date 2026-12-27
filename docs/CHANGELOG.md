# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [1.5.2] - 2026-12-27

### Fixed

* Fixed "Fold AI replies" only collapsing the last answer on ChatGPT. ChatGPT now virtualizes turns as `div[data-virtualized-turn]`, so the old `> div > .flex.flex-col > div:not(:last-child)` path matched nothing — only the JS-collapsed last assistant reply folded, and it was lost on scroll once the virtual list recycled that node. The rule now targets `div[data-virtualized-turn]:not(:last-child) [data-chatgpt-search-unit-key$=":assistant"]` with the anchor on the stable conversation container, so earlier turns stay folded purely via CSS and are covered as the virtual list renders them. It folds assistant replies only (user prompts stay expanded, matching the click-to-toggle listener which targets assistant responses), and `.ai-chat-folder-expanded` gained `position: relative` so its "Click here to hide detail" badge anchors to the reply instead of the preceding user prompt.

## [1.5.1] - 2026-12-27

### Added

* DeepSeek "Fold AI replies" support. DeepSeek's `ds-virtual-list` recycles off-screen turn nodes, so a turn-level anchor would be lost as soon as a node was reused; `DeepSeekAdapter.collapseOldChats()` therefore places the `ai-chat-folder-anchor` on the message-list container (`div.ds-virtual-list`) instead, and a `:not(:last-child)` rule on `div[data-virtual-list-item-key]` folds every earlier `.ds-markdown` reply purely via CSS, so turns rendered later by the virtual list are covered automatically with no JS re-scan. The latest AI reply is also collapsed via JS for immediate feedback, and an `aichatfolders:conversation-changed` listener clears the anchor and the cached chat id on switch (the container is rebuilt wholesale on switch, so the CSS rules reset themselves). Selectors: container `div.ds-virtual-list`, turn `div[data-virtual-list-item-key]`, response `div.ds-markdown`.

### Fixed

* Fixed "Add to Folder" not injecting on DeepSeek. The row menu now mounts asynchronously — an empty `.ds-floating-position-wrapper` shell appears first and its `.ds-dropdown-menu` content is filled in a beat later — so `DeepSeekAdapter.createMenuItem()`'s single 50ms lookup ran before the menu existed and injection was skipped on every click. The method now retries up to 6 times at 150ms intervals (~900ms), re-querying `nativeMenuSelector` until the menu appears, before falling back to `logMenuDiagnostics()`. The selector value is unchanged and still matches once the menu has mounted.

### Changed

* DeepSeek's menu diagnostics now also sample the menu later, because the 50ms probe was running before an asynchronously-mounted menu existed and reporting "nothing rendered to inspect" on a healthy page. `popupSnapshotSelector` gained the non-`dropdown` candidates (`[role="dialog"]`, `[role="listbox"]`, `[class*="popup"]`, `[class*="popper"]`, `[class*="overlay"]`, `[class*="floating"]`, `[class*="menu"]`), `logMenuDiagnostics()`'s probe list mirrors them, and the method schedules a second `scheduleMenuSnapshot(500)` so a late-mounted menu is still outlined.

## [1.5.0] - 2026-12-23

### Added

* Dual-design support for Claude, which now ships a second sidebar design behind a runtime toggle while keeping the old one available. `ClaudeAdapter` declares the selector set twice — `leftSideNavOld` / `chatWrapperOld` / `chatLinkOld` and the matching `...New` fields — and `applyDesignProfile()` copies the set matching the design on screen into the three fields the base class reads. Copying into the fields rather than returning a value keeps every consumer unchanged: `closest()`, `matches()`, `querySelector()`, and the string concatenations in `smoothNavigate()` / `collapseOldChats()` all see one plain selector either way. `LeftSidebar` gained the `applyDesignProfile()` hook (a no-op by default, so the other three platforms are untouched) and calls it before every read of those fields: the click handler, `getChatRows()`, `smoothNavigate()` and `collapseOldChats()`. The old values are also the field defaults, so if no design marker is recognised the behaviour is exactly what it was before.

* `logTranscriptDiagnostics()` in `ClaudeAdapter`, printed only when the collapse button is clicked and no assistant row is found. It reports the transcript container actually selected, probes the candidate containers, and outlines the first assistant row it can find plus its ancestors — so a further conversation-panel redesign can be re-keyed from the log instead of guessed.

### Fixed

* Fixed "Add to Folder" not injecting on Claude's new sidebar design. The new design re-renders the chat row when its menu opens, remounting every node inside it, so by the time `click` dispatched the pressed button was gone and the event arrived with `target=body` — the chat id never resolved and injection was always skipped. `initClickListener()` now resolves on `pointerdown`, whose target is still the live button, which also covers right-click (no `click` at all). `click` is kept as a fallback for keyboard activation (Enter/Space produce no `pointerdown`), and a pointerdown within the last second suppresses its trailing `click` so a normal click is handled exactly once.

* Fixed "Fold AI replies" only collapsing the last answer on Claude's new design. The new design wraps every turn in its own `DIV.shell-turn`, so the assistant rows are cousins rather than siblings and the `:has(~ .ai-chat-folder-anchor)` rule never matched. `collapseOldChats()` now climbs from the assistant rows until they share a parent, which puts the anchor at the wrapper level where the sibling rule applies, and `collapse.ts` gained a matching rule scoped to the new transcript container that folds the row nested inside each wrapper. The old design is unaffected: its rows are already siblings, so the climb breaks on the first pass.

* Fixed "Fold AI replies" doing nothing on Claude's old design. The transcript container was being picked by the *sidebar* design verdict, so on the old design — whose conversation panel is `[data-testid="transcript-sizer"]` — a sidebar that looked "new" pointed the lookup at `div[data-testid="transcript-list"]`, found nothing, and returned silently. The container is now selected by its own DOM presence in `applyDesignProfile()`, independently of the sidebar marker, since the two areas are separate parts of the page and either one can be rewritten without the other.

### Changed

* Removed comments that only described what the code used to look like. Renames (`itemSelector` → `nativeMenuSelector`, `historySelector` → `leftSideNavSelector`, `collapseContainerSelector` → `transcriptContainerSelector`), superseded DOM shapes (Gemini's Angular Material menu, `gem-nav-list-item` history rows) and a commented-out style line on DeepSeek had accumulated across several redesigns and described DOM that no longer exists. Current DOM outlines, the reasons a selector is shaped the way it is (`chat:` anchoring to exclude project rows, `aria-label` avoided because it is localised, `max-height` used because `-webkit-line-clamp` fails on Claude), and every comment attached to code that still runs were kept.

* `logSelectorHealth()` now outlines the sidebar container (depth 2) when `chatWrapperSelector` matches nothing. Previously the row outline only ran when a row *did* match, so a redesign that broke the row selector — the exact case the snapshot exists to diagnose — printed the selector table with a `DEAD` line and no DOM at all. The row-level siblings (each row wrapper, its link and its trigger) are what the new selector has to be re-keyed against, and they are all visible at depth 2.

* `logSelectorProbe()` now defaults to `describeNode()` instead of `describeEl()`, and every adapter's `logMenuDiagnostics()` passes `describeNode()` explicitly. A probe only runs after a selector already missed, i.e. exactly when the site may have renamed a `data-*` key, and `describeEl()`'s curated whitelist hides precisely that attribute.

* Raised the dump clipping limits, because they were cutting off the part that identifies a node: attribute values keep 80 characters instead of 40/48 (`aria-label` carries the row/menu label, and Gemini prefixes the title with `「…」`, so a 40-character cut can remove the only re-keyable part), and leaf text snippets keep 60 instead of 40. Menu outlines default to six levels instead of four (`logLastOpenMenu()`), since panel → group → item → text already spends three or four. `maxChildren` stays at 12, with the remainder summarised as `(+N more children)`.

* Moved the `isDebug()` gate to the `logDebug()` call sites whose arguments do real work. `logDebug()` already returns early when debugging is off, but that check runs *after* the caller has evaluated its arguments, so `logDebug(tag, 'injected into', describeEl(container))` still walked the DOM and built the string on every call even with `ISDEBUG = false`. Fifteen such call sites now wrap the call in `if (isDebug())` — or, where the argument computation itself is the cost, move it inside the branch: Gemini's `createMenuItem()` trigger probe (two `closest()` lookups), its injection/`item-count`/`native-item` dumps, `resolveMenuContainer()`'s multi-menu branch, both `resolveFallbackTargetChat()` dumps, `logSidebarDiagnostics()` and the `getChatInfo()` fallback; the base class's `sidebar matched` dump and its three whole-document `querySelectorAll` counts; Claude's already-present and injecting dumps; and the bridge's `bodyText.slice(0, 300)` on every non-JSON GraphQL body. Call sites that pass only literals or references they already hold (`'init() called'`, `chatId`, `this.currentTargetChat`) were deliberately left alone — the in-function guard already covers them and an extra `if` would be noise. Output is byte-identical while debugging is on; the change only removes the discarded work when it is off. `logWarn()` / `logError()` are untouched: they report failures that actually happened, not diagnostics, so they stay unconditional.

* Renamed the four per-adapter selectors so each name states the DOM node it targets. The old names were routinely misread: `itemSelector` sounded like a menu *item* but is the menu *container*, and `historySelector` sounded like a history list but is the entire left navigation panel. `historySelector` → `leftSideNavSelector`, `rowSelector` → `chatWrapperSelector` (DeepSeek sets it equal to `chatLinkSelector`, because its row *is* the anchor), `linkSelector` → `chatLinkSelector` (the anchor whose `href` supplies the chat id), `itemSelector` → `nativeMenuSelector`. No selector values changed and no injection or hiding behaviour changed.
* Moved the selector-health snapshot out of `init()` and onto every click. `logSelectorHealth()` ran at `document_idle`, where the SPA's sidebar is still rendering, so all seven selectors reported `DEAD` on a perfectly healthy page — the report could not distinguish "not rendered yet" from "no longer matches", which is exactly the question it exists to answer. It now runs from `initClickListener()`, where the DOM is fully mounted, and additionally outlines the first matching chat row: one row contains the chat link, the action button and the row wrapper, so the remaining selectors can be re-keyed from a single dump instead of one selector at a time. The native menu is deliberately not outlined — it does not exist until opened, and a menu subtree is too large to paste into a bug report. `nativeMenuSelector` still legitimately counts 0 at click time, since the click handler runs before the platform mounts its menu; the real menu shape continues to come from `scheduleMenuSnapshot()`. Every diagnostic helper now early-returns on `isDebug()`, so with debugging off a click costs one selector lookup instead of a handful of `querySelectorAll` calls plus a subtree dump whose output would be discarded.

## [1.4.1] - 2026-12-22

### Added

* Added three structure-dumping primitives to `src/utils/logger.ts`: `describeNode()` keeps every attribute except `style` (unlike `describeEl()`'s curated whitelist, which silently hid a renamed `data-testid`), `dumpDomTree()` prints an indented outline with a text snippet on leaf nodes so menu items are identifiable by their label rather than by class name, and `describeAncestors()` prints an element plus its ancestors with each level's child count.
* Added four shared diagnostics helpers on `LeftSidebarAdapter`, so all four adapters dump DOM structure through one code path: `logDomTree()`, `logAncestors()`, `logLastOpenMenu()`, and `scheduleMenuSnapshot()`. Adapters now only supply their selectors; the traversal lives in the base class.

### Changed

* `logSelectorHealth()` now prints one selector per line with an explicit `ok` / `DEAD` verdict instead of a single object. DevTools truncated the old object with `…`, which is why the collapse counters were invisible in bug reports.
* The click listener's failure path now distinguishes three cases and dumps the relevant structure for each: the history container didn't match (prints the click target's ancestor chain, where the row wrapper is the shallowest ancestor owning both the chat link and the menu trigger), the row didn't match inside the container (same chain), and the row matched but carried no chat id (dumps that row's subtree).
* Every adapter's `logMenuDiagnostics()` now ends with `logLastOpenMenu()`, and the successful injection path outlines the resolved menu container before injecting, so the real menu shape is observable whether or not `itemSelector` currently matches. DeepSeek gained a `menuSnapshotSelector` field because its dropdown isn't exposed as `[role="menu"]`.
* `scheduleMenuSnapshot()` captures the popup ~400ms after any trigger click that failed to resolve a chat id. Previously injection was skipped before anything probed the menu, leaving the menu structure invisible precisely when the row selectors were broken.
* No selector values changed and no injection behaviour was altered; all of the above is gated behind `isDebug()`.

## [1.4.0] - 2026-12-22

### Changed

* Consolidated diagnostic logging into one shared module, `src/utils/logger.ts`. Previously there were three separate switches — `DEBUG_LOG` in `LeftSidebar.ts` and `BRIDGE_DEBUG` / `bridgeDebug()` in `gemini-main-bridge.ts`, both reading the `aichatfolders:debug` localStorage key, plus scattered raw `console.log/warn/error` calls across `content.ts`, `options.ts`, the adapters and the bridges. Now there is a single gate, `isDebug()`, backed by a plain compile-time constant `ISDEBUG` (default `false`): set it to `true` and rebuild to turn logging on, flip it back for a release build. No localStorage, no runtime toggle, nothing to reset.
* Every log line now uses one prefix format, `[AIChatFolders:<tag>]`, so the extension's entire output can be filtered in DevTools by the single substring `AIChatFolders`. Tags follow a convention: platform id (`claude`, `gemini`, `chatgpt`, `deepseek`) for adapters, `bridge:<area>` for the MAIN-world bridges, and a module name (`options`, `lifecycle`) elsewhere.
* Moved `logDebug()` and `describeEl()` out of `LeftSidebar.ts` into `src/utils/logger.ts`, and added `logWarn()` / `logError()` for failures that must stay visible even with debugging off. All 20-plus scattered `console.*` calls were routed through them.

### Added

* Added two shared diagnostics helpers on `LeftSidebarAdapter`, so all four adapters report their DOM assumptions identically: `logSelectorHealth()` prints each key selector and how many nodes it currently matches (called once from every adapter's `init()`, so a selector that has silently stopped matching shows up immediately), and `logSelectorProbe()` prints, per candidate selector, the match count and a compact `tag#id.class[attrs]` description of the first few nodes.
* Each adapter now has a `logMenuDiagnostics()` that runs when "Add to Folder" injection fails — the Claude retry chain exhausting, ChatGPT's Radix portal never resolving, DeepSeek's `itemSelector` matching nothing — and dumps the platform-specific candidate selectors so a redesign can be re-keyed straight from the console. Gemini's two pre-existing private probe loops were folded onto the shared `logSelectorProbe()` helper.

## [1.3.9] - 2026-12-21

### Fixed

* Fixed Gemini "Add to Folder" no longer injecting after Gemini replaced its Angular Material sidebar and menu with a React implementation. The old `gem-nav-list-item` / `div.mat-mdc-menu-content` shapes are gone, so `GeminiAdapter` was re-keyed to the surviving `data-test-id` hooks: `historySelector` `nav:has(> div[data-test-id="conversation"])`, `rowSelector` `div[data-test-id="conversation"]`, `itemSelector` `[role="menu"]` (the only ARIA role that survived the rewrite), and `getRowTitle()` now prefers `[data-test-id="conversation-title"]`. `resolveFallbackTargetChat()` is overridden so the chat id can still be recovered when the click did not originate from the standard sidebar row, and `resolveMenuContainer()` filters to the menu that is actually visible and populated — Gemini keeps the previous menu mounted while a new one opens, so a plain `querySelector` could inject into the stale one.
* Fixed the injected Gemini menu item sitting visually to the right of the native entries. `createMenuItem()` now clones a real native menu row (classes, icon column, label wrapper, `role`/`aria` attributes) and only swaps the text and icon, so the item inherits the native row's padding, icon width and line height instead of relying on hand-written inline styles.
* Fixed Gemini's native menu not closing after a folder was picked, now that the menu is a React layer with no backdrop. `closeNativeMenu()` falls back from the legacy `.cdk-overlay-backdrop` click to dispatching a real `pointerdown` / `mousedown` / `mouseup` sequence on `document.body` (which is what the React layer's outside-interaction check listens for), with `Escape` as a safety net.
* Fixed Gemini native chat sync (delete **and** rename) after Gemini moved conversation mutations from `batchexecute` to a GraphQL endpoint (`/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery`). Both operations are now identified the same way — by the request body's `querySignature` — and confirmed by the response (`data.updateConversation.clientConversation` for rename, `data.deleteConversation._isPresent` for delete) before the local tree is touched.

### Changed

* Diagnostic logging now defaults to **off**, since the extension ships to the Chrome Web Store and the console is not something ordinary users read. Both switches (the shared adapter logger and the MAIN-world bridge logger) are gated behind a single key: run `localStorage.setItem('aichatfolders:debug', '1')` in the page console and reload to turn logging on; set it to `'0'` or delete the key to turn it back off.
* Removed the dead `batchexecute` interception path from `gemini-main-bridge.ts` (the `qWymEb` / `MUAZcd` RPC ids and their `f.req` parsers), along with the DOM-dump debugging helpers that were added while diagnosing the Gemini rewrite. The remaining selectors keep a one-line node description plus a selector health check, which is enough to tell that a platform's DOM changed again without dumping whole subtrees on every click.

## [1.3.8] - 2026-12-13

### Fixed

* Fixed ChatGPT "Add to Folder" no longer injecting after ChatGPT moved the chat-row action menu into a Radix portal (`[data-radix-popper-content-wrapper]`) rendered outside the chat row, which broke the row-scoped `querySelector(itemSelector)` lookup. `ChatGPTAdapter` now resolves the container through a new `resolveMenuContainer()` with three fallbacks — row-scoped query, the trigger's `aria-controls` target, then any visible menu in the document — and retries up to 4 times at 150ms intervals, stopping early once the trigger is disconnected so a menu that already closed never receives a late injection.
* Fixed the folder cascade menu being rendered as one more row inside ChatGPT's native menu. Level 0 is now mounted as a sibling of the Radix popper wrapper (the parent of `[data-radix-popper-content-wrapper]`) instead of inside `div[role="menu"]`, so it shares the native menu's stacking context without joining its flex column layout; deeper levels keep nesting inside the previous level.
* Fixed the cascade menu becoming unclickable on ChatGPT. Radix sets `pointer-events: none` on `<body>` while a modal menu is open, so `.aichat-cascade-menu` now opts back in with `pointer-events: auto`.

### Changed

* Brightened the injected "Add to Folder" accent from amber-600 (`#D97706`) to amber-500 (`#F59E0B`). Contrast on the dark popovers these platforms use improves to ~6–7:1 (from ~4.2–5.3:1); on a near-white popover it drops to ~2:1, so the entry is easier to spot but lighter to read there.
* `createMenuItem()` on ChatGPT now treats a missing native `[role="menuitem"]` the same as a missing container and retries, since Radix can mount the portal before its items.
* Added a `placeCascadeMenu()` virtual hook on `LeftSidebarAdapter` (default: plain `left`/`top` assignment, so Claude, DeepSeek and Gemini are unchanged) so an adapter mounting the cascade inside a transformed ancestor can compensate for that ancestor's coordinate space. `ChatGPTAdapter` overrides it.

## [1.3.7] - 2026-12-13

### Added

* The injected "Add to Folder" menu item is now tinted amber (`#D97706`) so it is easy to spot among the host's 4-5 native menu entries. One shared CSS rule on `.aichat-folder-menu-item` covers all four platforms — no adapter changes. A single tone is used with no `prefers-color-scheme` branch because amber-600 stays legible on both light (~3.2:1) and dark (~4.2–5.3:1) popovers, and a colour-scheme query would misjudge users who set each platform's own Light/Dark toggle opposite to the OS theme.

### Fixed

* Fixed "Add to Folder" no longer injecting on Claude after its Base UI / sidebar rewrite. Updated the stale selectors: `historySelector` `div.flex.flex-col` → `[data-testid="sidebar"]`, `rowSelector` `div[data-row-key]` → `li.sb-row, li[data-row-key]` (the row wrapper changed tag from `<div>` to `<li>`, so `closest()` never matched and no chat id was ever resolved), `itemSelector` `[role="menu"] div:first-child` → `[role="menu"] div[role="group"]`, and the row-title lookup now prefers `span[dir="auto"]`.
* Fixed the injected Claude menu item still missing after the selector fix, because Claude's Base UI popup mounts asynchronously and was absent when `createMenuItem()` ran 50ms after the click. `ClaudeAdapter` now resolves the container via a new `resolveMenuContainer()` (visible, populated menu only — Claude portals menus to `document.body`) and retries every 25ms for up to 60 attempts (~1.5s); an `injectGeneration` token cancels superseded retry chains so a newer click cannot inject into the wrong menu.

## [1.3.6] - 2026-11-13

### Fixed

* Fixed ChatGPT "Add to Folder" menu item not appearing after ChatGPT started pre-rendering the context menu inside every chat row (`div[role="listitem"]`). The menu is now resolved from the click target (`trigger.closest(rowSelector).querySelector(itemSelector)`) instead of a global `document.querySelector`, which previously matched the hidden menu of the first row and injected nothing.
* Fixed the injected menu item drifting upward in the native menu for chats inside a project. Such rows mount extra items (e.g. "Remove from project") after our injection, so a `MutationObserver` now keeps our item pinned as the last native entry.
* Fixed the folder cascade menu being covered by ChatGPT's native menu. All cascade levels are now mounted inside ChatGPT's own menu container instead of `#browser-sidebar-popover`/`document.body`, so they share the same ancestor chain and stacking context as ChatGPT's native submenus.
* Fixed the folder cascade menu not opening on a chat row that had already been visited once, after another row's menu had been opened in between. The injected item stays mounted while the native menu is closed, so re-entering the row skipped re-injection and the cached menu container still pointed at the previous row; the container is now re-resolved from the hovered item every time the submenu opens.

### Changed

* Opening a submenu at a given depth now removes any other submenu previously opened at the same depth, so hovering a second sibling folder no longer leaves the first sibling's submenu on screen.
* `createMenuItem()` now accepts the click target as an optional argument so adapters whose menu renders inside the clicked row can locate it. Existing adapters (Claude, DeepSeek, Gemini) are unaffected.

## [1.3.5] - 2026-10-23

### Fixed

* Fixed ChatGPT "Fold AI replies" not working after ChatGPT changed `data-chatgpt-conversation-selection-target` attribute value from `"true"` to the conversation ID. Updated `collapseOldChats()` to dynamically build the selector using the chatId from the URL, and updated CSS selectors to use attribute-presence matching.

### Changed

* Reduced folder card vertical padding from 6px to 4px for a more compact layout.

## [1.3.4] - 2026-10-23

### Changed

* Refreshed the right panel's overall look (header, body, footer): per-platform accent color, accent line under the header, square header buttons, pill-style footer buttons, an empty-state hint, and a shadow while open. CSS-only apart from a platform class on the panel; no folder/chat styling or behavior changed.

## [1.3.3] - 2026-10-23

### Added

* Added chat markers: replace the single boolean favorite flag with a numeric marker system supporting four visual badges (⭐ Favorite, 🟩 Green, 🟥 Red, 🔵 In progress). Hover the "+" action button to reveal a picker strip; click a badge before the title to clear it. Backward-compatible migration from old `fv`/`fav` fields to new `mk` field.

### Fixed

* Fixed Gemini native chat sync (delete/rename detection) not working after Gemini's frontend switched from XHR to fetch for `batchexecute` calls. Added fetch interception alongside the existing XHR patch in `gemini-main-bridge.ts`.

## [1.3.2] - 2026-10-09

### Added

* Added a Favorites feature: chats can be starred from the folder panel. A favorited chat shows a filled star before its title (click to unfavorite); an unfavorited chat shows a hover-only outline star action next to delete (click to favorite).

### Fixed

* Fixed ChatGPT "Fold AI replies" not working after a DOM restructuring that introduced a virtualized layout with subwrapper divs. Reworked to use container-level anchor + `:not(:last-child)` CSS instead of per-turn `:has(~ .anchor)` sibling selector. Updated selectors to `data-chatgpt-search-unit-key` attributes. Added conversation-change listener to remove stale anchors from cached containers.
* Fixed "Add to Folder" menu injection failing on ChatGPT after a sidebar DOM restructuring. Updated selectors: `itemSelector` to `div[role="menu"]`, `historySelector` to `#app-shell-sidebar`, `rowSelector` to `div[role="listitem"]`, and the active-chat title fallback selector to `#app-shell-sidebar a[aria-current="page"] span`. Updated the injected menu item HTML to match ChatGPT's new `data-menu-row-content` layout, preventing text wrapping.
* Fixed ChatGPT cascading menu being covered by native menu: updated `insertCascadeMenu` selector to properly insert into the current `[role="menu"]` container, ensuring correct z-index and layering of our "Add to Folder" submenu.

## [1.2.0] - 2026-08-19

### Added

* Added a first-time user guide to help new users get started with AI Chat Folders.
* Improved user documentation and reorganized the Wiki and feature documentation.

### Changed

* Optimized the local storage layout:

  * Shorter folder IDs
  * Numeric color codes
  * Byte-based name limits
  * A more compact on-disk tree structure
  * A single merged global setting (`enabled` / `syncNativeChanges`) synchronized across devices via `chrome.storage.sync`
* Improved the overall user experience and documentation.

### Fixed

* Fixed an issue where **Add To Folder** failed to work on Claude after a recent DOM update.
* Fixed the folder editor's color picker and name input overflowing the panel on Gemini and DeepSeek, caused by injected UI relying on the host page's CSS reset.

## [1.0.0] - 2026-08-08

### Added

* Create folders and subfolders to organize conversations across ChatGPT, Gemini, Claude, and DeepSeek.
* Save conversations into folders, with drag & drop support for both folders and chats.
* Native integration with each platform's sidebar, including dark mode support.
* Automatic sync of native chat renames and deletions into local folders, so folders never point to a chat that no longer exists.
* Optional toggle to hide native sidebar chats that are already saved to a folder, avoiding duplicate entries.
* Folders are kept separate per logged-in account on platforms that support multiple accounts.
* Settings page to enable or disable the extension on a per-platform basis.
* Native chat sync settings that take effect immediately on already-open tabs.
* Export and import of the entire folder structure as a JSON file, for backup or transferring between browsers.
* Available in English, Japanese, and Chinese.
* Local storage only — no account required, no analytics, no tracking, and conversations are never copied or uploaded.