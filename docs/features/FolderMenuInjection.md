# Native Menu Injection (Add to Folder)

## Summary

Injects an "Add to Folder" entry into each platform's native chat
context/dropdown menu (the "..." menu on a sidebar chat row), which
opens a custom cascading submenu mirroring the user's folder tree so a
chat can be filed into any folder — including nested ones — without
leaving the native menu.

## Key Capabilities
- **In-place folder picker**: no separate dialog; the submenu is
  anchored right next to the native menu item that opens it.
- **Arbitrary nesting depth**: hovering a folder that has subfolders
  opens the next cascade level to its right, same as a native OS
  context menu.
- **Consistent look per platform**: the injected menu item clones an
  existing native menu item's classes, so it inherits the host site's
  own dark/light theme and spacing instead of looking like a foreign
  element.
- **Visually distinct from native entries**: the injected item is tinted
  amber-500 (`#F59E0B`) so users can find it among 4-5 host-provided items
  without reading every label. Applied by a single shared CSS rule
  (`.aichat-folder-menu-item`), no per-adapter code.
- **Clean handoff back to the native UI**: picking a folder saves the
  chat and closes both our cascade menu and the native menu it's
  anchored inside, leaving no leftover open menu behind.
- **Resolves the target chat even in alternate native layouts**: some
  platforms surface chat rows outside the usual sidebar shape (e.g.
  Claude's expanded "Show more" history table); a per-adapter fallback
  hook lets those still resolve the correct chat instead of silently
  failing to inject the menu item.

## Technical Implementation

### Architecture
- `LeftSidebarAdapter` (base class) owns all the framework-agnostic
  menu machinery: `showLevelMenu()` builds and positions the cascade
  levels, `removeCascadeMenus()` / `removeSubMenus()` tear them down,
  and `startCloseTimer()` / `clearCloseTimer()` implement the
  hover-driven grace period before an unused level auto-closes.
- **`initClickListener()`** (base class) is a capture-phase click
  listener on `document.body`, shared by all platforms, that resolves
  and caches the clicked chat's id/title (`currentTargetChat`) at the
  moment the user opens the native menu, since the menu itself carries
  no chat-id in its own markup. Resolution happens in two stages:
  1. **Primary**: `target.closest(leftSideNavSelector)` →
     `target.closest(chatWrapperSelector)` → `extractChatIdFromRow()` — the
     normal sidebar-row shape shared by all four platforms.
  2. **Fallback**: if the primary lookup finds no chat id (the click
     didn't originate from within the regular sidebar at all),
     `resolveFallbackTargetChat(target)` is tried — a `protected
     virtual` hook, default no-op, that lets a platform recognize an
     alternate native DOM shape carrying chat rows elsewhere on the
     page. See "Per-platform fallback" below.
- Each adapter (`ChatGPTAdapter`, `ClaudeAdapter`, `DeepSeekAdapter`,
  `GeminiAdapter`) implements the remaining platform-specific parts:
  - `createMenuItem(trigger?)` — finds the native menu's content
    container (`nativeMenuSelector`) and appends a cloned-style "Add to
    Folder" node, wiring `mouseenter`/`mouseleave` to open/close the
    first cascade level via the shared `showLevelMenu()`. The optional
    `trigger` is the element the user clicked; platforms whose menu is
    rendered *inside* the clicked chat row (ChatGPT since 1.3.6) must
    resolve the container from it — `trigger.closest(chatWrapperSelector)
    .querySelector(nativeMenuSelector)` — because a global
    `document.querySelector(nativeMenuSelector)` only ever returns the first
    match in document order, which is the hidden menu of the first row.
  - `getChatInfo()` — resolves the final `{ id, title, url }` payload,
    preferring the cached `currentTargetChat` and falling back to
    parsing the current page's URL/DOM.
- **`closeNativeMenu()`** is a `protected virtual` method on the base
  class that dismisses the *native* platform menu once a folder has
  been picked — distinct from `removeCascadeMenus()`, which only tears
  down our own injected submenu. It exists because different platforms
  close their native menus through fundamentally different mechanisms:
  - **Default (ChatGPT / Claude / DeepSeek)**: these use Radix-style
    dropdown menus, which dismiss via a document-level "was this
    interaction outside the menu" check. The base implementation
    dispatches a real `Escape` `keydown` on `document.body` to trigger
    that check. It targets `document.body` specifically (not
    `document`) — an event's propagation path only includes the
    target's *ancestors*, and `body` is a descendant of `document`, so
    dispatching on `document` would never reach a listener bound to
    `document.body`.
  - **Gemini override**: Gemini's menu used to be an Angular Material /
    CDK Overlay, injected into a shared `div.cdk-overlay-container`.
    Unlike the Radix pattern, CDK dismisses the overlay via a real,
    physical `.cdk-overlay-backdrop` element that sits on top of the
    page and must literally *be* the click's target (via the
    browser's normal hit-testing) — a synthetic event dispatched
    elsewhere in the document never reaches it. `GeminiAdapter`
    overrides `closeNativeMenu()` to call `.click()` directly on that
    backdrop element, letting Angular run its own real detach cycle
    (unsubscribing the overlay's internal observables, releasing the
    scroll lock, restoring `aria-hidden` on background content, and
    resetting `MatMenuTrigger`'s internal open state) — all things a
    manual `cdk-overlay-container.innerHTML = ''` would skip, silently
    corrupting Angular's internal state for that menu instance.
    Since the 2026-12 React rewrite the menu is a `div[role="menu"]`
    inside a layer host at the end of `<body>`, with **no backdrop at
    all** — so the override keeps the backdrop branch for the legacy
    layout and otherwise dispatches a real `pointerdown` / `mousedown` /
    `mouseup` sequence on `document.body`, which is what the React
    layer's outside-interaction check listens for. `Escape` is
    dispatched as well as a safety net.

### Per-platform fallback
- **ClaudeAdapter**: Claude's "Show more" expanded history view
  replaces the main chat panel with a `<table data-cds="Table">`
  listing recent chats, structurally unrelated to the sidebar — the
  primary `leftSideNavSelector`/`chatWrapperSelector` lookup never matches a click
  there. `resolveFallbackTargetChat()` is overridden to:
  1. Match the click against a row via
     `div.dframe-content-inner table[data-cds="Table"] tr`.
  2. Extract the chat id from that row's `a[href*="/chat/"]`, same as
     the normal path (`cleanChatId()` on the last href segment).
  3. Resolve the title from `row.querySelector('span.truncate')` —
     **not** from the link element. Unlike sidebar rows, this table's
     title text isn't inside the anchor at all; it lives in a sibling
     `<span class="contents">` next to it, with the actual truncated
     title in a nested `span.truncate`. Reusing `getRowTitle(linkEl)`
     here would look in the wrong subtree and silently fall back to
     `document.title`.
  - Other three platforms don't override this hook and are unaffected.

### Interaction Logic
- Hovering the injected "Add to Folder" item opens level 0 of the
  cascade, anchored to the item's bounding rect.
- Hovering a folder row with children opens the next level to its
  right; hovering a sibling folder (or one without children) tears
  down any deeper levels via `removeSubMenus()`. `showLevelMenu()` also
  clears any *existing* menu at the same depth (`removeSubMenus(level -
  1)` for `level > 0`), so hovering a second sibling folder replaces
  the previous sibling's submenu instead of leaving both on screen.
- Moving the mouse off the whole cascade starts a short close-delay
  timer (`startCloseTimer`), cancelled if the mouse re-enters any
  level (`clearCloseTimer`), so briefly crossing a gap between levels
  doesn't collapse the menu.
- Clicking a folder row: saves the chat to that folder
  (`aichat:save-to-folder` custom event), removes our cascade menu,
  and calls `closeNativeMenu()` to close the native menu too.

### Injected item accent colour
- **Where it lives**: `ComponentStyles` in
  `src/ui/styles/components.ts`, which is already concatenated into
  `GlobalStyles` and injected into `<head id="aichat-styles">` by
  `RightSidebar.injectStyles()`. Because all four adapters give their
  injected node the same `.aichat-folder-menu-item` class, **one rule
  covers every platform** — no adapter changes, no per-platform styling.
- **The rule**:
  ```css
  .aichat-folder-menu-item,
  .aichat-folder-menu-item * {
      color: #f59e0b !important;
  }
  ```
  The universal selector is required, not incidental: each platform
  nests its icon and label differently (Claude uses sibling `<span>`s,
  ChatGPT adds a `data-menu-row-content` wrapper, Gemini renders a
  Material `<mat-icon>` font icon). It also reaches the SVGs, whose
  `stroke`/`fill` are `currentColor`, so setting `color` repaints them
  without touching those attributes. `!important` is needed because
  the hosts override with Tailwind utilities (`text-primary`) or
  Material's own menu-item styles.
- **Why one tone and no `prefers-color-scheme` branch**: the item
  inherits whatever background the host popover paints, so the accent
  must survive a near-white and a near-black menu. No single hue
  reaches the 4.5:1 small-text bar on both (the balanced optimum caps
  out around 3.7:1), but amber-500 measures ~2.1:1 on white and
  ~6–7:1 on the dark surfaces these platforms actually use. A
  colour-scheme media query would be wrong anyway: each platform has
  its own Light/Dark toggle, so `prefers-color-scheme` (which tracks
  only the OS) would misjudge a user who set the site theme opposite
  to the system theme.
- **Scope of the tint**: the whole item — folder icon, "Add to Folder"
  label, and the trailing `▶` chevron — so the entry reads as one
  unit. The label is deliberately not left at the host's colour: it
  sits inside the same amber block and a mixed-colour entry looked
  inconsistent.

### Files Involved
- `src/utils/logger.ts` — shared diagnostic module. `isDebug()` is the single
  gate, backed by the compile-time constant `ISDEBUG`; `logDebug()` /
  `logWarn()` / `logError()` all emit under the `[AIChatFolders:<tag>]`
  prefix, and `describeEl()` renders a node as `tag#id.class[attrs]` while
  `describeNode()` renders the same shape but keeps every attribute except
  `style` — the latter is what tree dumps and selector probes use, because they
  only run after a selector already missed and a renamed `data-*` key is the
  usual cause.
  `logDebug()`'s own early return fires *after* its arguments are evaluated,
  so any call site that passes a computed value (`describeEl()`,
  `dumpDomTree()`, `querySelectorAll()`, `.slice()`) must guard the call with
  `if (isDebug())` itself; call sites passing only literals or references
  already in hand rely on the in-function check. `logWarn()` / `logError()`
  stay unconditional on purpose — they report failures that actually happened,
  not diagnostics.
- `src/adapters/LeftSidebar.ts` — `initClickListener`,
  `resolveFallbackTargetChat` (default no-op), `showLevelMenu`,
  `insertCascadeMenu` (default appends to `document.body`),
  `placeCascadeMenu` (default assigns viewport `left`/`top`),
  `removeCascadeMenus`, `removeSubMenus`,
  `startCloseTimer`/`clearCloseTimer`, `closeNativeMenu` (default
  Escape-based implementation), plus the shared diagnostics helpers
  `logSelectorHealth()` (selector + match-count snapshot on every click — not
  in `init()`, where the SPA's sidebar is still rendering and every selector
  would read as `DEAD` — plus an outline of the first matching chat row, so
  the link, the action button and the row wrapper can be re-keyed from one
  dump; when no row matches, it outlines the sidebar container at depth 2
  instead, so the row-level siblings are still visible in exactly the case the
  snapshot exists to catch) and
  `logSelectorProbe()` (per-selector
  match count and node descriptions, defaulting to `describeNode()` so
  attributes outside `describeEl()`'s whitelist are visible).
- `src/adapters/ChatGPTAdapter.ts` —
  `nativeMenuSelector`, `createMenuItem`, `resolveMenuContainer`, `getChatInfo` per platform; inherits
  the default `closeNativeMenu()` and `resolveFallbackTargetChat()`.
  `createMenuItem(trigger)` resolves the menu container from the clicked
  row rather than the whole document, and installs a `MutationObserver`
  that keeps the injected item as the last native entry — rows for chats
  inside a project mount extra items (e.g. "Remove from project") after
  our injection, which would otherwise push our item upward. Because
  ChatGPT pre-renders one menu per row and our item survives the menu
  closing, re-entering an already-injected row makes `createMenuItem()`
  return early at its "item already exists" guard — so the item's
  `mouseenter` handler re-resolves `currentMenuContainer` from the
  hovered item itself (`button.closest(nativeMenuSelector)`) instead of
  relying on the field assigned at injection time, which would still
  point at whichever row was injected most recently.
  Overrides `insertCascadeMenu()` to mount level 0 as a *sibling* of the
  Radix popper wrapper — the parent of
  `[data-radix-popper-content-wrapper]`, normally `document.body` —
  rather than inside `div[role="menu"]`. Radix lays that container out as
  a flex column and its wrapper carries a `transform`, so a child mounted
  there renders as one more row of the native menu, and a
  `position: fixed` child would be positioned against the wrapper instead
  of the viewport. As a sibling it shares the native menu's stacking
  context (so `z-index` still wins) without joining its layout flow.
  `level-N` keeps nesting inside the `level-(N-1)` menu, and a
  `cascadeHost` field records the actual host so deeper levels resolve
  their parent in that scope. Overrides `placeCascadeMenu()` to measure
  the mounted menu's origin and offset `left`/`top` by it, compensating
  for the transformed coordinate space the cascade now lives in.
  `resolveMenuContainer()` replaced the row-scoped lookup: ChatGPT now
  portals the menu, so it tries the row first (legacy inline layout),
  then the trigger's `aria-controls` target, then any visible
  `div[role="menu"]` in the document, and records which one matched.
  When nothing resolves yet, `createMenuItem()` retries up to 4 times
  (150ms apart) instead of giving up, because Radix mounts the portal a
  tick after the click; the chain stops as soon as the trigger is
  disconnected, so a menu that already closed never gets a late
  injection. A missing native `[role="menuitem"]` retries the same way,
  since the portal can appear before its items. `leftSideNavSelector`
  includes both `#app-shell-sidebar` (wide) and
  `#browser-sidebar-popover` (narrow) so chat-id resolution works in
  either layout.
- `src/adapters/ClaudeAdapter.ts` — same, plus a
  `resolveFallbackTargetChat()` override for the expanded history
  table; inherits the default `closeNativeMenu()`. Claude ships two
  sidebar designs at once, so every row-level selector is declared twice
  and `applyDesignProfile()` copies the set matching the design on screen
  into the fields the base class reads:
  - **Old design:** `leftSideNavSelector` = `[data-testid="sidebar"]`,
    `chatWrapperSelector` = `li.sb-row, li[data-row-key]`,
    `chatLinkSelector` = `a[href*="/chat/"]`, `nativeMenuSelector` =
    `[role="menu"] div[role="group"]`.
  - **New design:** `leftSideNavSelector` = `nav[data-drag-side], nav.kf-nav`,
    `chatWrapperSelector` = `div[data-select-row-key^="chat:"], div[data-pin-row^="chat:"]`
    (anchored on `chat:` because the same row shape is reused for projects,
    which would otherwise resolve a project id), `chatLinkSelector` =
    `a[href*="/chat/"]`. The menu container is unchanged between designs.
  - `getRowTitle()` prefers `span[dir="auto"]`, which both designs kept.
  Two extra methods handle the new menu lifecycle:
  - `resolveMenuContainer()` — Claude portals its menu to `document.body`
    and only mounts it while open, so a plain global `querySelector` can
    hit a stale hidden menu. It filters to menus that actually contain a
    `[role="menuitem"]`, prefers a visible one (`offsetParent !== null`),
    and returns that menu's `div[role="group"]` (falling back to the
    first menuitem's parent if a menu omits the group wrapper).
  - `createMenuItem()` / `tryInject()` — the base class calls
    `createMenuItem()` ~50ms after the click, but the Base UI popup is
    still absent at that point. Instead of giving up, it starts a retry
    chain polling `resolveMenuContainer()` every 25ms for up to 60
    attempts (~1.5s) and injects as soon as a container resolves. An
    `injectGeneration` token is bumped on each click so a newer click
    supersedes an in-flight chain and can never inject into the wrong
    menu.
- `src/adapters/DeepSeekAdapter.ts` — `nativeMenuSelector` =
  `.ds-floating-position-wrapper .ds-dropdown-menu`,
  `leftSideNavSelector` =
  `div.ds-scroll-area.ds-scroll-area--show-on-focus-within`,
  `chatWrapperSelector` / `chatLinkSelector` = `a[href*="/a/chat/s/"]`
  (the row *is* the anchor, so both are the same); inherits the default
  `closeNativeMenu()`, `resolveMenuContainer()` and
  `resolveFallbackTargetChat()`. The injected item reuses DeepSeek's own
  `ds-dropdown-menu-option` / `ds-dropdown-menu-option__label` class
  names rather than cloning a native row, so it inherits the native
  spacing and theme. `createMenuItem(trigger, attempt)` retries up to 6
  times at 150ms intervals (~900ms), because the dropdown mounts
  asynchronously: an empty `.ds-floating-position-wrapper` shell appears
  first and its `.ds-dropdown-menu` content is filled in a beat later,
  so the base class's single ~50ms call runs before the menu exists. The
  retry re-queries `nativeMenuSelector` until the menu appears, then
  falls back to `logMenuDiagnostics()`.
- `src/adapters/GeminiAdapter.ts` — same base contract, with a handful
  of overrides that exist because of Gemini's 2026-12 React rewrite:
  - **Selectors re-keyed.** `nativeMenuSelector` = `[role="menu"]` (the only
    hook that survived — `div.mat-mdc-menu-content` and
    `div.cdk-overlay-container` are both gone), `leftSideNavSelector` =
    `nav:has(> div[data-test-id="conversation"])`, `chatWrapperSelector` =
    `div[data-test-id="conversation"]`, `chatLinkSelector` =
    `a[href*="/app/"]`, and `getRowTitle()` prefers
    `[data-test-id="conversation-title"]` inside the anchor over the
    anchor's whole text.
  - **`resolveFallbackTargetChat()` override.** The old `closest(chatWrapperSelector)`
    path still works for the normal sidebar shape, but the hook covers
    clicks that did not originate inside it. It is deliberately guarded
    to the row's action-menu trigger only
    (`[aria-haspopup="menu"], [data-test-id="actions-menu-button"]`),
    because the base class calls this for *every* unresolved click
    and guessing a "row" from an arbitrary target would be wrong.
    Resolution then walks up from the trigger to the nearest ancestor
    holding exactly one chat link (`findRowBySingleLink()`, max 12
    levels, aborting if an ancestor holds two or more links — that means
    it walked past the row into the list), so it does not depend on any
    exact tag or class the rewrite might change next. The title comes
    from the row's own link, falling back to the trigger's `aria-label`
    (Gemini puts the chat title there, inside 「…」).
  - **`resolveMenuContainer()`.** Gemini keeps the previous menu mounted
    while a new one opens, so a plain `querySelector` can return a
    stale/hidden menu. The override filters to menus with a non-zero
    width or an `offsetParent`, then prefers the one whose `aria-label`
    contains the title cached on click, and falls back to the last
    visible candidate. When nothing resolves at the base class's 50ms
    call, it retries once at ~350ms before reporting a stale selector —
    which distinguishes "Gemini changed the DOM" from "the menu mounted
    late".
  - **`buildMenuButton()` instead of inline styling.** The first version
    hand-wrote `padding: 10px 16px`, and the label ended up shifted
    right of the native entries. The React menu's padding, icon-column
    width and row height live in generated style classes, so hand-written
    values cannot match. The item now adopts a native row's own
    `className`/`role`, clones its shallow children as the icon and label
    slots (reserving an exactly-matching-width `<span>` when the native
    icon is an inline `<svg>`, which cannot hold an emoji), and only
    replaces the text and glyph. Colour still comes from the shared
    `.aichat-folder-menu-item` rule.
  - **`closeNativeMenu()` override.** Clicks `.cdk-overlay-backdrop`
    when present (legacy layout), otherwise dispatches a real
    `pointerdown` / `mousedown` / `mouseup` sequence on `document.body`
    for the backdrop-less React layer, plus `Escape` as a safety net.

## Known Limitations
- `closeNativeMenu()`'s default (Escape-based) path assumes the native
  menu treats a synthetic `Escape` keydown the same as a real one. If a
  platform's menu library explicitly checks `event.isTrusted` (some do,
  for security reasons), the default path would silently no-op for it —
  same as any other platform whose native menu turns out to need its
  own override, this would need a dedicated `closeNativeMenu()` override,
  the way Gemini has one.
- Gemini's `closeNativeMenu()` handles two layouts: the legacy
  `.cdk-overlay-backdrop` click and the current backdrop-less React
  layer. If Gemini moves the menu onto a third mechanism (e.g. the
  native HTML Popover API), neither branch may dismiss it, and the
  method would silently fall through to the base `Escape` behavior,
  which may or may not work. Its `resolveMenuContainer()` also assumes
  that a visible `[role="menu"]` belongs to the chat cached on click —
  it disambiguates by `aria-label`, so a future Gemini release that
  stops labelling the menu would make it pick the last visible menu
  instead.
- Claude's `resolveFallbackTargetChat()` is keyed to the current
  `div.dframe-content-inner table[data-cds="Table"]` markup of the expanded
  "Show more" view. If Claude changes that view's structure again, the
  fallback would silently stop matching and "Add to Folder" would once
  more fail to inject there — the same class of risk the primary
  sidebar lookup already has, just for a second DOM shape.
- Claude's `tryInject()` retry chain gives the Base UI popup ~1.5s
  (60 × 25ms) to mount. If a slow machine ever exceeds that, the
  injection silently no-ops for that click — the user has to reopen the
  menu. Raising `MAX_ATTEMPTS` would widen the window at the cost of
  keeping a timer alive longer after a click that never opened a menu.
- Claude's `resolveMenuContainer()` distinguishes the live menu from a
  stale hidden one by `offsetParent !== null`. If Claude ever renders
  menus in a way that leaves a *visible* empty shell alongside the real
  one, the "prefer visible" filter could pick the wrong node; the
  `[role="menuitem"]` filter runs first specifically to reduce that
  risk.
- ChatGPT's third fallback ("any visible `div[role="menu"]`") assumes
  at most one menu is open at a time — true today, because Radix
  dismisses the previous menu when a new trigger opens. If ChatGPT ever
  shows two menus at once, that fallback could pick the wrong one; the
  row and `aria-controls` lookups run first specifically to make it
  unlikely.
- ChatGPT's retry chain gives the Radix portal ~600ms (4 × 150ms). On a
  slower machine the injection silently no-ops and the menu has to be
  reopened; raising the attempt count would widen that window at the
  cost of keeping a timer alive longer after a click that never opened a
  menu.
- DeepSeek's retry chain gives the dropdown ~900ms (6 × 150ms) to mount,
  because its menu content arrives after an empty
  `.ds-floating-position-wrapper` shell. On a slower machine the
  injection silently no-ops and the menu has to be reopened; raising the
  attempt count would widen that window at the cost of keeping a timer
  alive longer after a click that never opened a menu.

## Revision History
| Date | Commit | Description |
|------|--------|--------------|
| — | — | Initial implementation (predates this document): native "Add to Folder" menu item injection and cascading folder submenu, across all four platforms. |
| 2026-07-28 | `<commit-hash>` | Fixed the native platform menu staying open after picking a folder. Added a virtual `closeNativeMenu()`; default dispatches a real `Escape` keydown on `document.body` (Radix-style platforms). Gemini overrides it to click the real `.cdk-overlay-backdrop` element instead, since its Angular CDK Overlay menu only dismisses via that physical element being the click's actual target — a synthetic event elsewhere in the document never reached it. |
| 2026-08-07 | `<commit-hash>` | Fixed "Add to Folder" failing to inject in Claude's expanded "Show more" history table. Moved `initClickListener()`'s chat-id resolution to a two-stage lookup: primary sidebar-shape lookup, then a new `protected virtual resolveFallbackTargetChat()` hook (default no-op) for platforms with an alternate native DOM shape. ClaudeAdapter overrides it to recognize the `<table data-cds="DataTable">` rows in that view and pull the title from a sibling `span.truncate` rather than the anchor itself. |
| 2026-10-08 | `<commit-hash>` | Fixed "Add to Folder" failing on ChatGPT after a sidebar DOM restructuring. Updated `ChatGPTAdapter` selectors: `itemSelector` from `[role="menu"] > div[role="group"]:last-child` to `div[role="menu"]`, `historySelector` from `#history` to `#app-shell-sidebar`, `rowSelector` from `li` to `div[role="listitem"]`, and the active-chat title fallback from `#history a[data-active]` to `#app-shell-sidebar a[aria-current="page"]`. Updated the injected menu item HTML to match ChatGPT's new `data-menu-row-content` row layout, preventing text wrapping inside the native menu. |
| 2026-10-09 | `<commit-hash>` | Fixed "Add to Folder" cascade submenu being unclickable on ChatGPT narrow viewports. Narrow layout uses `#browser-sidebar-popover` instead of `#app-shell-sidebar`; added it to `historySelector` so chat-id resolution works. Added `insertCascadeMenu()` virtual method on `LeftSidebarAdapter` (default: `document.body`); `ChatGPTAdapter` overrides it to append the cascade submenu into `#browser-sidebar-popover` when present, placing it inside the same stacking context as the native menu so the popover's overlay/backdrop does not intercept pointer events. |
| 2026-11-13 | `<commit-hash>` | Fixed four ChatGPT menu-injection regressions after ChatGPT began pre-rendering the context menu inside every chat row (`div[role="listitem"]`): (1) the injected item no longer appeared, because `document.querySelector(itemSelector)` returned the first row's hidden menu (which had no `menuitem`, so `createMenuItem` bailed out silently) — the container is now resolved from the click target via a new optional `createMenuItem(trigger?)` argument; (2) the injected item drifted upward on chats inside a project, because such rows mount extra items after our injection — a `MutationObserver` now keeps it pinned as the last native entry, ignoring our own cascade menus when comparing; (3) the folder cascade was covered by ChatGPT's native submenus — all cascade levels are now mounted inside ChatGPT's own menu container (replacing the `#browser-sidebar-popover` override) so they share the native menu's stacking context; (4) the cascade stopped opening on a previously visited row after another row's menu had been opened in between — `currentMenuContainer` is now re-resolved from the hovered item on every `mouseenter`, since re-entering an already-injected row returns early from `createMenuItem()` and never refreshes the cached container. Also made same-depth submenus mutually exclusive in `showLevelMenu()`. |
| 2026-12-13 | `<commit-hash>` | Fixed "Add to Folder" no longer injecting on Claude after its Base UI / sidebar rewrite. Four selectors were stale: `historySelector` `div.flex.flex-col` → `[data-testid="sidebar"]`, `rowSelector` `div[data-row-key]` → `li.sb-row, li[data-row-key]` (the row wrapper changed tag from `<div>` to `<li>`, so `closest()` never matched and no chat id was ever resolved), `itemSelector` `[role="menu"] div:first-child` → `[role="menu"] div[role="group"]` (the old selector hit the `data-cds-sheet-scroll` shell, putting our item outside the native items' group), and `getRowTitle()` now prefers `span[dir="auto"]`. Added `resolveMenuContainer()` to pick the visible, populated menu (Claude portals menus to `document.body`), and made `createMenuItem()` retry via `tryInject()` every 25ms for up to 60 attempts, because the Base UI popup mounts asynchronously and was still absent at the base class's 50ms call; an `injectGeneration` token cancels superseded chains. |
| 2026-12-13 | `<commit-hash>` | Tinted the injected "Add to Folder" item amber (`#D97706`) so it stands out among the host's 4-5 native menu entries. Implemented as a single rule in `ComponentStyles` targeting `.aichat-folder-menu-item` and its descendants, so all four platforms are covered with no adapter changes. One tone is used with no `prefers-color-scheme` branch: amber-600 clears the 3:1 graphic bar on both light (~3.2:1) and dark (~4.2–5.3:1) popovers, and a colour-scheme query would misjudge users who set each platform's own Light/Dark toggle opposite to the OS theme. |
| 2026-12-13 | `<commit-hash>` | Fixed ChatGPT "Add to Folder" after ChatGPT moved the chat-row action menu into a Radix portal rendered outside the chat row. Added `resolveMenuContainer()` (row-scoped query → trigger `aria-controls` → any visible menu) plus a 4 × 150ms retry that stops once the trigger is disconnected. Moved level 0 of the cascade out of `div[role="menu"]` and mounted it as a sibling of `[data-radix-popper-content-wrapper]`, because Radix's flex column plus transformed wrapper turned a nested `position: fixed` menu into one more native row; added a `placeCascadeMenu()` hook on the base class to compensate for that coordinate space. Also made `.aichat-cascade-menu` opt into `pointer-events: auto`, since Radix sets `pointer-events: none` on `<body>` while a menu is open. |
| 2026-12-21 | `<commit-hash>` | Fixed "Add to Folder" no longer injecting on Gemini after Gemini replaced its Angular Material sidebar and menu with a React implementation. Re-keyed every selector onto the surviving `data-test-id` / `role` hooks (`itemSelector` `div.mat-mdc-menu-content` → `[role="menu"]`, `historySelector` `gem-nav-list-item` → `nav:has(> div[data-test-id="conversation"])`, `rowSelector` → `div[data-test-id="conversation"]`, title from `[data-test-id="conversation-title"]`). Added `resolveFallbackTargetChat()` — guarded to the row's action-menu trigger, resolving the row as the nearest ancestor holding exactly one chat link — because the rewritten row is no longer matched by `closest(rowSelector)` from every click path. Added `resolveMenuContainer()` to pick the visible, aria-label-matching menu (Gemini keeps the previous menu mounted while a new one opens) with a single ~350ms retry, and replaced hand-written inline padding with `buildMenuButton()`, which adopts a native row's classes and clones its icon/label slots so the entry aligns with the native ones instead of sitting to their right. `closeNativeMenu()` now falls back to a real pointer/mouse sequence on `document.body` for the backdrop-less React menu. |
| 2026-12-22 | `<commit-hash>` | No injection change — added failure diagnostics so the next redesign is diagnosable from the console instead of by hand. Every adapter's `init()` now calls the base-class `logSelectorHealth()`, which prints each selector with its current match count, so a selector that stopped matching is visible at startup rather than discovered click-by-click. Each adapter gained a `logMenuDiagnostics()` that fires when injection fails (Claude's `tryInject()` retry chain exhausting, ChatGPT's Radix portal never resolving, DeepSeek's `itemSelector` matching nothing) and dumps the platform-specific candidate selectors via `logSelectorProbe()`. All of it is gated by the shared compile-time `ISDEBUG` constant in `src/utils/logger.ts` (Gemini's two private probe loops were folded onto the same helper). |
| 2026-12-22 | `<commit-hash>` | Renamed the four per-adapter selectors to describe the DOM node each one actually targets, since the old names were read as something else (`itemSelector` looked like "menu item" but is the menu *container*). `historySelector` → `leftSideNavSelector` (the whole left navigation panel, not a history list), `rowSelector` → `chatWrapperSelector` (a single chat row's wrapper; DeepSeek sets it equal to `chatLinkSelector` because its row *is* the anchor), `linkSelector` → `chatLinkSelector` (the chat anchor, whose `href` supplies the chat id), `itemSelector` → `nativeMenuSelector` (the native menu container our entry is appended into). No selector values changed and no behaviour changed. |
| 2026-12-22 | `<commit-hash>` | Superseded the `init()` selector-health snapshot from the first row of this date, which was unusable on SPA platforms: at `document_idle` the sidebar is still rendering, so all seven selectors reported `DEAD` and the output could not distinguish "not rendered yet" from "no longer matches". `logSelectorHealth()` now runs from `initClickListener()` on every click (where the sidebar and transcript are fully mounted) and is no longer called from any adapter's `init()`. When `chatWrapperSelector` still matches, it also outlines the first matching row, so the chat link, the action button and the row wrapper can be re-keyed from one dump. The native menu is deliberately left out of that dump — it does not exist until opened, and a menu subtree is too large to paste into a report; `nativeMenuSelector` legitimately counts 0 at click time because the handler runs before the platform mounts its menu, and the real menu shape still comes from `scheduleMenuSnapshot()`. |
| 2026-12-23 | — | Fixed "Add to Folder" not injecting on Claude's second sidebar design. The new design re-renders the chat row when its menu opens, remounting every node inside it, so the `click` event arrived after the pressed button had been replaced and carried `target=body` — no chat id, no injection. `initClickListener()` now resolves on `pointerdown` (whose target is still the live button, and which also fires for right-click where no `click` follows), keeps `click` as a keyboard-activation fallback (Enter/Space emit no `pointerdown`), and suppresses the trailing `click` when a pointerdown was seen within the last second so one press is handled once. Every row-level Claude selector is now declared twice (`...Old` / `...New`) and `applyDesignProfile()` copies the matching set into the fields the base class reads — the new design's row wrapper is `div[data-select-row-key^="chat:"]` / `div[data-pin-row^="chat:"]` and its sidebar is `nav[data-drag-side], nav.kf-nav`, while the chat link and the native menu container are unchanged. |
| 2026-12-27 | `<commit-hash>` | Fixed "Add to Folder" no longer injecting on DeepSeek. The row menu now mounts asynchronously — an empty `.ds-floating-position-wrapper` shell appears first and its `.ds-dropdown-menu` content is filled in a beat later — so the single 50ms lookup in `createMenuItem()` ran before the menu existed and injection was skipped every time. `createMenuItem()` now retries up to 6 times at 150ms intervals before falling back to `logMenuDiagnostics()`; the selector itself is unchanged and still matches once the menu is mounted. |

## TODO
- [ ] None currently.