/**
 * @file LeftSidebarAdapter.ts
 * @description Base abstract class defining the contract for site-specific AI platform sidebar adaptations.
 * Provides shared capabilities including DOM mutation monitoring and multi-level cascade menu management.
 */

import type { NativeChangeType } from '../models/Folder';
import { isDebug, logDebug, describeEl, describeNode, describeAncestors, dumpDomTree } from '../utils/logger';

/**
 * Abstract adapter that bridges the application core with specific AI platform UIs (e.g., Gemini, ChatGPT).
 * Subclasses must implement site-specific selectors, ingestion hooks, and routing handlers.
 */
export abstract class LeftSidebarAdapter {
    abstract platformId: string;	// Unique identifier string for the target AI platform (e.g., 'gemini', 'chatgpt')
    /**
     * CSS selector for the native row-action menu CONTAINER into which the
     * "Add to Folder" entry is injected — not an individual menu item.
     * Examples: ChatGPT `div[role="menu"]`, DeepSeek `.ds-dropdown-menu`,
     * Claude `[role="menu"] div[role="group"]`.
     */
    abstract nativeMenuSelector: string;
    protected closeTimer: any = null;	// Reference identifier for the delayed menu closure timer mechanism

	// ── Native sidebar row lookup ──────────────────────────────────────────
	// All four platforms share the same "sidebar → rows → link → chatId"
	// shape, so the traversal logic lives here once; subclasses only declare
	// the three selectors below.

	/**
	* CSS selector for the sidebar element(s) that contain the native chat list —
	* i.e. the whole left navigation panel (Claude's `[data-testid="sidebar"]`,
	* Gemini's `nav`, ChatGPT's `#app-shell-sidebar`, DeepSeek's scroll area).
	* querySelectorAll is used (not querySelector), because some platforms
	* render multiple independent sections — e.g. Claude's "Starred" and
	* "Recents" are two separate <ul class="flex flex-col"> elements, and
	* ChatGPT has one panel per viewport width.
	*/
	protected abstract leftSideNavSelector: string;

	/**
	* CSS selector (relative to the left side nav) for a single chat row's
	* wrapper element. Most platforms wrap the link in a non-anchor element
	* (e.g. 'li', a custom tag). For platforms where the row IS the anchor
	* itself (e.g. DeepSeek), set this to the same value as `chatLinkSelector`.
	*/
	protected abstract chatWrapperSelector: string;

	/**
	* CSS selector for the chat's anchor link — either the row itself or a
	* descendant of it. MUST match an <a> whose href's LAST path segment is
	* the chat id (e.g. 'a[href*="/c/"]'), since the id and title are both
	* read off this element.
	*/
	protected abstract chatLinkSelector: string;

	/**
	 * Hook for platforms that ship more than one DOM design and let the user
	 * switch between them at runtime. Called immediately before every read of
	 * the three selector fields above, so an override can copy the set matching
	 * the design currently on screen into them.
	 *
	 * Copying into the fields — rather than returning a value — keeps every
	 * consumer unchanged: `closest()`, `matches()`, `querySelector()`, and the
	 * string concatenations in `smoothNavigate()` / `collapseOldChats()` all
	 * read one plain selector either way.
	 *
	 * Default: no-op. A platform that does override this must keep the fields
	 * pointing at values that still work when no design marker is recognised.
	 * @protected
	 * @virtual
	 */
	protected applyDesignProfile(): void {}

	/**
     * Shared state to temporarily cache the target chat metadata.
     * Populated by the initClickListener before the native context menu renders.
     * @protected
     */
    protected currentTargetChat: { id: string; title: string } | null = null;

	/**
   	* Cached unique identifier for the currently logged-in user.
   	* @protected
   	*/
    protected accountKey: string | null = null;

	/**
	 * Explicitly initializes DOM listeners and UI injection for the adapter.
	 * This should only be called after confirming the user is logged in.
	 */
	abstract init(): void;

	/**
	 * Scrapes and returns the unique user identifier (e.g., email or account ID) for the current platform session.
	 * Must be implemented by all site-specific adapters.
	 * Async because some platforms (e.g. DeepSeek) must make a network request
	 * to fetch the current user info, which cannot be done synchronously.
	 * @abstract
	 * @returns {Promise<string | null>} Unique user identifier string, or null if the user is not logged in.
	 */
	abstract getAccountKey(): Promise<string | null>;

	/**
	 * Synchronously reads the already-resolved user id.
	 * Call this AFTER getAccountKey() has been awaited once (e.g. during app startup in content.ts).
	 * No Promise involved — just a plain field read, safe to call anywhere downstream (e.g. FolderManager).
	 * @returns {string | null}
	 */
	public getResolvedAccountKey(): string | null {
		return this.accountKey;
	}

	// ── Diagnostics ────────────────────────────────────────────────────────
	// Shared logging helpers so every adapter reports its DOM assumptions the
	// same way, and a selector that silently stopped matching (site redesign)
	// shows up in the console instead of being discovered click-by-click later.

	/**
	 * One-line-per-selector sanity check for every selector this adapter depends on.
	 * Counts are evaluated against the current document, so a `DEAD` marker means the
	 * related feature is silently broken right now (typically a site redesign).
	 * Called from the click listener rather than from `init()`: at init the SPA's
	 * sidebar is usually still rendering, so every selector reads as `DEAD` and the
	 * snapshot can't tell "not rendered yet" from "no longer matches".
	 * One selector per line on purpose: DevTools truncates a long object with `…`.
	 * When `chatWrapperSelector` still matches, the first matching row is outlined as
	 * well: a single row contains the chat link, the action button and the row wrapper
	 * itself, i.e. everything the remaining selectors need to be re-keyed against.
	 * When it no longer matches, the sidebar container is outlined instead (depth 2),
	 * so the row-level siblings are still visible — otherwise the one situation that
	 * this table exists to catch would print no DOM at all.
	 * The native menu is deliberately not outlined here — it does not exist until it
	 * is opened, and one menu subtree is far too large to paste into a bug report.
	 * Note: the menu selector legitimately counts 0 while no native menu is open.
	 * Returns immediately when debugging is off: the DOM queries and the row dump
	 * below are real work, and doing them for output that would be discarded is
	 * pure overhead on every click.
	 * @protected
	 */
	protected logSelectorHealth(): void {
		if (!isDebug()) return;
		logDebug(this.platformId, 'selector health:');
		const entries: [string, string, number][] = [
			['leftSideNavSelector', this.leftSideNavSelector, document.querySelectorAll(this.leftSideNavSelector).length],
			['chatWrapperSelector', this.chatWrapperSelector, document.querySelectorAll(this.chatWrapperSelector).length],
			['chatLinkSelector', this.chatLinkSelector, document.querySelectorAll(this.chatLinkSelector).length],
			['nativeMenuSelector', this.nativeMenuSelector, document.querySelectorAll(this.nativeMenuSelector).length],
		];
		if (this.scrollContainerSelector) {
			entries.push(['scrollContainer', this.scrollContainerSelector, document.querySelectorAll(this.scrollContainerSelector).length]);
		}
		if (this.transcriptContainerSelector) {
			entries.push(['transcriptContainer', this.transcriptContainerSelector, document.querySelectorAll(this.transcriptContainerSelector).length]);
		}
		if (this.transcriptTurnSelector) {
			entries.push(['transcriptTurn', this.transcriptTurnSelector, document.querySelectorAll(this.transcriptTurnSelector).length]);
		}
		if (this.transcriptResponseSelector) {
			entries.push(['transcriptResponse', this.transcriptResponseSelector, document.querySelectorAll(this.transcriptResponseSelector).length]);
		}
		entries.forEach(([name, sel, count]) => {
			const state = count > 0 ? 'ok  ' : 'DEAD';
			const note = name === 'nativeMenuSelector' ? '  (0 is expected until a menu opens)' : '';
			logDebug(this.platformId, `  ${state} ${name} '${sel}' count=${count}${note}`);
		});

		// Outline one live row, so the link, the action button and the row wrapper
		// can all be read off a single dump instead of one selector at a time.
		const firstRow = document.querySelector(this.chatWrapperSelector);
		if (firstRow) {
			this.logDomTree('first chatWrapper', firstRow, 4);
			return;
		}
		// `chatWrapperSelector` is dead — which is precisely the case this table
		// exists to diagnose, and the row outline above can't run because no row
		// matched. Fall back to outlining the sidebar itself: depth 2 is enough to
		// show the row-level siblings (each row wrapper, its link and its trigger)
		// without dumping every row's whole subtree.
		const sidebar = document.querySelector(this.leftSideNavSelector);
		if (sidebar) {
			this.logDomTree('sidebar (chatWrapperSelector DEAD)', sidebar, 2);
		}
	}

	/**
	 * Prints the subtree rooted at `root` as an indented outline, so the exact
	 * shape of a resolved container (an open native menu, a chat row) can be
	 * read straight off the console and re-keyed without guessing.
	 * @protected
	 * @param label - Short prefix describing what is being dumped.
	 * @param root - Node to outline; a null root is reported instead of throwing.
	 * @param maxDepth - Levels below `root` to include.
	 */
	protected logDomTree(label: string, root: Element | null, maxDepth = 4): void {
		if (!isDebug()) return;
		if (!root) {
			logDebug(this.platformId, `  ${label} tree: null root`);
			return;
		}
		logDebug(this.platformId, `  ${label} tree (root=${describeNode(root)}, depth<=${maxDepth}):`);
		dumpDomTree(root, maxDepth).forEach(line => logDebug(this.platformId, `  ${line}`));
	}

	/**
	 * Prints the click target's ancestor chain, deepest first, with each level's
	 * child count. This is what makes a broken `leftSideNavSelector`/`chatWrapperSelector`
	 * diagnosable: the row wrapper is the shallowest ancestor owning both the
	 * chat link and the menu trigger, so it can be picked off this list directly.
	 * @protected
	 * @param el - The clicked element (or any node to walk up from).
	 * @param maxDepth - How many ancestors to include.
	 */
	protected logAncestors(el: Element | null, maxDepth = 10): void {
		if (!isDebug()) return;
		logDebug(this.platformId, '  click-path ancestors (deepest first):');
		describeAncestors(el, maxDepth).forEach(line => logDebug(this.platformId, line));
	}

	/**
	 * Outlines the most recently mounted native popup. Every adapter ends up
	 * needing exactly this when its menu lookup misses, so the traversal lives
	 * here and each platform only supplies the selectors it considers a popup.
	 * @protected
	 * @param selector - What counts as a popup on this platform.
	 * @param maxDepth - Levels below the popup root to include.
	 */
	protected logLastOpenMenu(selector = '[role="menu"], [role="dialog"]', maxDepth = 6): void {
		if (!isDebug()) return;
		const menus = Array.from(document.querySelectorAll<HTMLElement>(selector));
		if (!menus.length) {
			logDebug(this.platformId, `  no popup mounted for '${selector}' — nothing rendered to inspect`);
			return;
		}
		logDebug(this.platformId, `  ${menus.length} popup node(s) for '${selector}'; outlining the last one`);
		this.logDomTree('open menu', menus[menus.length - 1]!, maxDepth);
	}

	/**
	 * Debug-only: dumps the menu that opened after a trigger click, even when the
	 * click never resolved a chat id. Without this the menu structure stays
	 * invisible exactly when the row selectors are broken — i.e. when it matters
	 * most — because injection is skipped before it ever probes the menu.
	 * @protected
	 * @param delay - Grace period for the platform's portal to mount.
	 */
	protected scheduleMenuSnapshot(delay = 400): void {
		if (!isDebug()) return;
		setTimeout(() => {
			logDebug(this.platformId, `menu snapshot at +${delay}ms:`);
			this.logLastOpenMenu(this.popupSnapshotSelector);
			logDebug(this.platformId, `  nativeMenuSelector '${this.nativeMenuSelector}' matches ${document.querySelectorAll(this.nativeMenuSelector).length} node(s)`);
		}, delay);
	}

	/**
	 * Prints, for each probe selector, how many nodes currently match and a
	 * short description of the first few. Used when a keyed selector missed,
	 * so the new DOM can be re-keyed from the log without guessing.
	 * @protected
	 * @param label - Short prefix describing the probe batch (e.g. 'probe').
	 * @param selectors - Candidate selectors to evaluate.
	 * @param formatNode - Per-node formatter; defaults to `describeNode`, which keeps
	 * every attribute. A probe only runs when a selector already missed, i.e. exactly
	 * when the site may have renamed a `data-*` key, and the curated list in
	 * `describeEl` would hide the very attribute that needs to be found.
	 * @param limit - Max nodes described per selector.
	 */
	protected logSelectorProbe(
		label: string,
		selectors: string[],
		formatNode: (el: HTMLElement) => string = describeNode,
		limit = 3
	): void {
		if (!isDebug()) return;
		selectors.forEach(sel => {
			const nodes = Array.from(document.querySelectorAll<HTMLElement>(sel));
			logDebug(
				this.platformId,
				`  ${label} "${sel}" count=${nodes.length}`,
				nodes.slice(0, limit).map(formatNode).join(' | ')
			);
		});
	}

	/**
	* Initializes global click listeners to capture chat metadata (ID and Title)
	* exactly when the user clicks the native options button.
	*
	* Shared across all platforms — only the three selectors above differ.
	* If no chatId can be resolved (click landed outside a chat row, or on
	* some unrelated native menu), the stale cache is cleared and menu
	* injection is skipped entirely, so "Add to Folder" never leaks into
	* menus that have nothing to do with a chat.
	* @protected
	*/
	protected initClickListener(): void {
		// Resolve on `pointerdown`, not `click`. Claude's new sidebar design
		// re-renders the row when its menu opens: the row is remounted and every
		// node in it gets a fresh React id, so the button that was pressed is gone
		// by the time `click` dispatches and the event arrives with `target=body`.
		// That is why chatId never resolved and injection was always skipped. The
		// pointerdown target is still the live button, so resolving there works
		// for left-click, right-click (which fires no `click` at all) and any
		// platform whose menu trigger re-renders.
		//
		// `click` is kept as a fallback for keyboard activation (Enter/Space on a
		// focused trigger), which never produces a pointerdown. Anything already
		// handled by a pointerdown within the last second is skipped, so a normal
		// click is processed exactly once.
		document.body.addEventListener('pointerdown', (e) => {
			this.lastPointerDownAt = Date.now();
			this.handleMenuTrigger(e.target as HTMLElement, 'pointerdown');
		}, true);
		document.body.addEventListener('click', (e) => {
			if (Date.now() - this.lastPointerDownAt < 1000) return;
			this.handleMenuTrigger(e.target as HTMLElement, 'click');
		}, true);
	}

	/** Timestamp of the last handled pointerdown, used to skip its trailing `click`. */
	private lastPointerDownAt = 0;

	/**
	 * Resolves the chat row under a press and schedules menu injection.
	 * @private
	 * @param target - The pressed element.
	 * @param source - Which listener fired ('pointerdown' or 'click'), for the log.
	 */
	private handleMenuTrigger(target: HTMLElement, source: string): void {

			// Clicks inside our own injected UI (the "Add to Folder" trigger, or
			// any level of the cascading folder-picker menu) must NOT touch
			// currentTargetChat. This listener runs in the capture phase, which
			// always fires before the folder item's own click handler at the
			// target phase — without this guard, clicking a folder to save wipes
			// the cache right before getChatInfo() reads it, forcing every
			// adapter to fall back to whatever "currently active chat" heuristic
			// it has (wrong chat, wrong title).
			if (target.closest('.aichat-folder-menu-item, .aichat-cascade-menu')) {
				return;
			}

			// Resolve which design is on screen before any selector is read below.
			this.applyDesignProfile();

			const menuTrigger = target.closest('button, [role="button"], [aria-haspopup], gem-icon-button');
			if (isDebug()) {
				logDebug(this.platformId, source, describeEl(target), menuTrigger ? `trigger=${describeEl(menuTrigger)}` : 'trigger=none');
			}

			// Print the selector table on the click rather than in `init()`: the DOM
			// is fully rendered by then, so a `DEAD` line means the selector really
			// stopped matching, not that the SPA hadn't mounted the sidebar yet.
			this.logSelectorHealth();

			let chatId = '';
			// get chat info
			const sidebarContainer = target.closest(this.leftSideNavSelector);	// left nav panel
			if (sidebarContainer) {
				const chatRow = target.closest(this.chatWrapperSelector) as HTMLElement | null;
				if (isDebug()) logDebug(this.platformId, 'sidebar matched', describeEl(sidebarContainer), 'row:', describeEl(chatRow));
				if (chatRow) {
					chatId = this.extractChatIdFromRow(chatRow);
					if (chatId) {
						const linkEl = (chatRow.matches(this.chatLinkSelector) ? chatRow : chatRow.querySelector(this.chatLinkSelector)) as HTMLElement | null;
						const title = this.getRowTitle(linkEl);
						this.currentTargetChat = { id: chatId, title };
						logDebug(this.platformId, 'resolved target chat', this.currentTargetChat);
					} else {
						logDebug(this.platformId, `chatWrapperSelector '${this.chatWrapperSelector}' matched, but chatLinkSelector '${this.chatLinkSelector}' found no chat id in it`);
						this.logDomTree('row', chatRow, 3);
					}
				} else {
					logDebug(this.platformId, `chatWrapperSelector '${this.chatWrapperSelector}' did NOT match inside the sidebar`);
					this.logAncestors(target);
				}
			} else if (menuTrigger) {
				logDebug(this.platformId, `leftSideNavSelector '${this.leftSideNavSelector}' did NOT match the click path`);
				if (isDebug()) {
					logDebug(this.platformId, '  selector counts in document:', {
						sidebarContainers: document.querySelectorAll(this.leftSideNavSelector).length,
						rows: document.querySelectorAll(this.chatWrapperSelector).length,
						links: document.querySelectorAll(this.chatLinkSelector).length,
					});
				}
				this.logAncestors(target);
			}

			// Primary lookup above only knows about the regular sidebar shape. Some
			// platforms surface chat rows in an entirely different DOM structure
			// elsewhere on the page (e.g. Claude's "Show more" expanded history
			// list, rendered as a <table> in #main-content instead of the sidebar).
			// Give the adapter one chance to recognize that alternate shape before
			// giving up.
			if (!chatId) {
				const fallback = this.resolveFallbackTargetChat(target);
				if (fallback) {
					this.currentTargetChat = fallback;
					chatId = fallback.id;
				}
			}

			// No chat id resolved: this click didn't open a chat-row menu, so clear any
			// stale target and skip injecting the folder menu item into unrelated menus.
			if (!chatId) {
				this.currentTargetChat = null;
				if (menuTrigger) {
					logDebug(this.platformId, 'no chatId resolved -> menu injection skipped');
					this.scheduleMenuSnapshot();
				}
				return;
			}
			// Defer execution slightly to allow the SPA to render the context menu DOM into the document
			logDebug(this.platformId, 'scheduling menu injection in 50ms for chat', chatId);
			setTimeout(() => {
				this.createMenuItem(target);
			}, 50);
	}

	/**
	 * Secondary resolution hook, tried only when the primary
	 * leftSideNavSelector/chatWrapperSelector/chatLinkSelector lookup above failed to resolve
	 * a chat id — i.e. the click didn't originate from within the regular
	 * sidebar at all. Lets a platform recognize an alternate native DOM shape
	 * that carries chat rows elsewhere on the page.
	 * Default: no fallback (most platforms only ever have the sidebar shape).
	 * @protected
	 * @virtual
	 * @param target - The original click event target.
	 * @returns Resolved chat id/title pair, or null if this click doesn't match.
	 */
	protected resolveFallbackTargetChat(target: HTMLElement): { id: string; title: string } | null {
		return null;
	}
	
	/**
	* Extracts the display title for a chat row's link element.
	* Default: plain text content of the link, falling back to the document title.
	* Override for platforms whose title lives in a nested element (e.g. Claude).
	* @protected
	* @virtual
	*/
	protected getRowTitle(linkEl: HTMLElement | null): string {
		return linkEl?.textContent?.trim() || document.title;
	}

	/**
	* Locates the native menu container and injects the "Add to Folder" button.
	* Platform-specific because each site's menu markup/classes differ.
	* @param trigger The element the user clicked (usually the native "..." button),
	*   used by adapters whose menu is rendered inside the clicked chat row rather
	*   than portaled to the end of <body>.
	* @abstract
	* @protected
	*/
	protected abstract createMenuItem(trigger?: HTMLElement): void;

	/**
	 * Listens for a native-chat-change report from a platform's MAIN-world
	 * bridge script (e.g. claude-main-bridge.ts) and re-broadcasts it as the
	 * shared, platform-agnostic `aichat:native-change` event that RightSidebar
	 * already knows how to handle.
	 *
	 * This lives here (not per-adapter) because the logic is identical for
	 * every platform — it only depends on the two agreed-upon event names and
	 * a `{ chatId, type, ...extra }` payload shape, not on any platform-
	 * specific DOM/selector details. Subclasses whose platform has a
	 * MAIN-world bridge that dispatches `aichatfolders:conversation-changed`
	 * just need to call this once from their own `init()`.
	 * @protected
	 */
	protected initNativeChatSync(): void {
		window.addEventListener('aichatfolders:conversation-changed', (e: Event) => {
			const detail = (e as CustomEvent<{ chatId: string; type: NativeChangeType; newTitle?: string }>).detail;
			if (!detail?.chatId || !detail.type) return;
			window.dispatchEvent(new CustomEvent('aichat:native-change', { detail }));
		});
	}

	/**
	 * Creates, positions, and manages the operational lifecycle of a multi-level cascading folder menu.
	 * @protected
	 * @param {{ left: number; right: number; top: number }} anchor - Bounding box of the element this menu is anchored to (button or parent menu item).
	 * @param {any[]} folders - Layer segments of the folder tree structure to render.
	 * @param {number} [level=0] - Current absolute depth of the nested cascade layer.
	 */
	protected showLevelMenu(
		anchor: { left: number; right: number; top: number },
		folders: any[],
		level: number = 0
	): void {
		// A menu at level N replaces whatever level N menu was previously open
		// (e.g. hovering a second sibling folder that also has children). Without
		// this, the submenu of the first sibling stays on screen next to the new
		// one. Only levels >= N are cleared so ancestors remain intact.
		if (level === 0) this.removeCascadeMenus();
		else this.removeSubMenus(level - 1);

		const pureFolders = (folders || []).filter(f => !f.isChat);
		logDebug(this.platformId, `showLevelMenu level=${level} folderCount=${pureFolders.length}`, anchor);
		if (pureFolders.length === 0 && level > 0) return;

		const menu = document.createElement('div');
		menu.className = `aichat-cascade-menu level-${level}`;

		menu.addEventListener('mouseenter', () => this.clearCloseTimer());
		menu.addEventListener('mouseleave', () => this.startCloseTimer());

		pureFolders.forEach(folder => {
			const item = document.createElement('div');
			item.className = 'aichat-cascade-item';
			const hasChildren = folder.children && folder.children.some((c: any) => !c.isChat);

			item.innerHTML = `
				<span>${folder.name}</span>
				${hasChildren ? '<span style="font-size: 10px; margin-left:2px;">▶</span>' : ''}
			`;

			item.addEventListener('click', async (e) => {
				e.stopPropagation();
				const info = this.getChatInfo();
				window.dispatchEvent(new CustomEvent('aichat:save-to-folder', {
					detail: { folderId: folder.id, chatInfo: info }
				}));
				this.removeCascadeMenus();
				this.closeNativeMenu();
				// This interaction cycle is fully consumed at this point (info has
				// already been read and dispatched), so drop the cache here rather
				// than relying on some other click handler to invalidate it later.
				this.currentTargetChat = null;
			});

			if (hasChildren) {
				item.addEventListener('mouseenter', () => {
					this.clearCloseTimer();
					const rect = item.getBoundingClientRect();
					// Pass pre-filtered child slices to prevent redundant calculation cycles
					const childFolders = folder.children.filter((c: any) => !c.isChat);
					// Pass the full anchor rect (not just a single x) so the next
					// level can flip to the left side if it would overflow.
					this.showLevelMenu({ left: rect.left, right: rect.right, top: rect.top }, childFolders, level + 1);
				});
			} else {
				item.addEventListener('mouseenter', () => {
					this.clearCloseTimer();
					this.removeSubMenus(level);
				});
			}
			menu.appendChild(item);
		});

		this.insertCascadeMenu(menu);

		// UI Boundary calculation safeguards: Adjust constraints if elements exceed current viewport boundaries
		const menuHeight = menu.offsetHeight;
		const menuWidth = menu.offsetWidth;
		const viewportHeight = window.innerHeight;
		const viewportWidth = window.innerWidth;
		const padding = 10;

		let adjustedY = anchor.top;
		if (anchor.top + menuHeight > viewportHeight - padding) {
			adjustedY = Math.max(padding, viewportHeight - menuHeight - padding);
		}

		// Prefer opening to the right of the anchor, mirroring native OS
		// context menus. If that would overflow the viewport's right edge,
		// flip the menu to open on the LEFT side of the anchor instead of
		// clamping it — clamping just stacks every deeper level on top of
		// its parent once the right edge is reached.
		let adjustedX = anchor.right + 2;
		if (adjustedX + menuWidth > viewportWidth - padding) {
			const flippedX = anchor.left - menuWidth - 2;
			// Only flip if there's actually room on the left; otherwise fall
			// back to clamping so the menu doesn't get pushed off both edges.
			adjustedX = flippedX >= padding ? flippedX : Math.max(padding, viewportWidth - menuWidth - padding);
		}

		this.placeCascadeMenu(menu, adjustedX, adjustedY);
	}

	/**
	 * Applies the final viewport coordinates to a cascade level.
	 * Default: plain fixed-position left/top, correct when the menu is mounted
	 * directly under <body>. Adapters that mount the menu inside a transformed
	 * ancestor (Radix popper wrapper) override this to compensate for the
	 * coordinate space of that ancestor.
	 * @protected
	 * @virtual
	 * @param {HTMLElement} menu - The cascade level container to position.
	 * @param {number} x - Desired viewport-space left coordinate.
	 * @param {number} y - Desired viewport-space top coordinate.
	 */
	protected placeCascadeMenu(menu: HTMLElement, x: number, y: number): void {
		menu.style.left = `${x}px`;
		menu.style.top = `${y}px`;
	}

	/**
	 * Dismisses the native platform's own dropdown/context menu that our
	 * cascade menu is anchored inside. Default: simulate a real Escape
	 * keypress, which almost every accessible menu/overlay listens for.
	 * Dispatch on document.body (not document) — an event's propagation
	 * path only includes the target's ANCESTORS, and body is document's
	 * descendant, not its ancestor, so dispatching on document never
	 * reaches a body-bound listener.
	 * @protected
	 * @virtual
	 */
	protected closeNativeMenu(): void {
		document.body.dispatchEvent(new KeyboardEvent('keydown', {
			key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
			bubbles: true, cancelable: true,
		}));
	}

	/**
     * Starts the delayed grace-period timer before tearing down active popup menu nodes.
     * @protected
     */
    protected startCloseTimer(): void {
        this.clearCloseTimer();
        this.closeTimer = setTimeout(() => this.removeCascadeMenus(), 300);
    }

	/**
     * Annuls the pending destruction sequence timer to maintain UI menu tree presentation.
     * @protected
     */
    protected clearCloseTimer(): void {
        if (this.closeTimer) {
            clearTimeout(this.closeTimer);
            this.closeTimer = null;
        }
    }

	protected insertCascadeMenu(menu: HTMLElement): void {
		document.body.appendChild(menu);
	}

	/**
     * Purges all custom cascading context menu components from the active global DOM document.
     * @protected
     */
    protected removeCascadeMenus(): void {
        document.querySelectorAll('.aichat-cascade-menu').forEach(el => el.remove());
    }

	/**
     * Prunes subset nested menu clusters stretching beyond a designated hierarchical matrix tier.
     * @protected
     * @param {number} currentLevel - The absolute index depth threshold boundary.
     */
    protected removeSubMenus(currentLevel: number): void {
        document.querySelectorAll('.aichat-cascade-menu').forEach(menu => {
            const level = parseInt(menu.className.match(/level-(\d+)/)?.[1] || "0");
            if (level > currentLevel) menu.remove();
        });
    }

    /**
     * Scrapes and extracts structural chat telemetry from a targeted native DOM element.
     * @abstract
     * @returns {{ id: string; title: string; url: string }} Extracted safe metadata representing the active chat.
     */
    abstract getChatInfo(): { id: string; title: string; url: string };

	/**
     * Compiles a standard raw conversation identifier into a full, navigable platform hyperlink.
     * @abstract
     * @param {string} chatId - The unique native session identifier string.
     * @returns {string} Fully structured routing address URL bound to the target stream.
     */
    abstract resolveChatUrl(chatId: string): string;

	/**
	 * CSS selector (evaluated against `document`, not the row container) for
	 * the platform's scrollable list element. Used only as a fallback when the
	 * target row hasn't rendered yet (lazy/virtualized list) — scrolling this
	 * element forces more rows to load before retrying the lookup.
	 *
	 * Intentionally separate from `leftSideNavSelector`: on some platforms the
	 * element rows are searched in is not the element that actually scrolls
	 * (e.g. ChatGPT, Gemini). Leave as `null` (default) to skip the
	 * scroll-and-retry fallback entirely (e.g. Claude, whose current sidebar
	 * markup no longer supports this pattern).
	 * @protected
	 */
	protected scrollContainerSelector: string | null = null;

	/**
	 * What counts as a native popup when taking a diagnostic snapshot of a
	 * menu that opened after a click. Override on platforms whose dropdown
	 * isn't exposed as `[role="menu"]` / `[role="dialog"]` (e.g. DeepSeek's
	 * `.ds-dropdown-menu`). Diagnostics only — never used for injection.
	 * @protected
	 */
	protected popupSnapshotSelector = '[role="menu"], [role="dialog"]';

	/**
	 * Resolves the actual scrollable element used by the scroll-and-retry
	 * fallback. Default: query `scrollContainerSelector` against the whole
	 * document. Override when the scrollable element can't be found this way
	 * — e.g. DeepSeek's `leftSideNavSelector` matches both an outer wrapper and,
	 * nested inside it, an inner element with the same classes; only that
	 * inner element is actually scrollable, so it must be looked up relative
	 * to `container` rather than via a standalone document-level selector.
	 * @protected
	 * @virtual
	 */
	protected resolveScrollContainer(container: HTMLElement | null): HTMLElement | null {
	return this.scrollContainerSelector
		? (document.querySelector(this.scrollContainerSelector) as HTMLElement | null)
		: null;
	}

	/**
	 * Orchestrates decoupled soft client navigation for SPA layout engines.
	 * Shared across all platforms: locate the native row for `chatId` inside
	 * the row-lookup container and click it; if not rendered yet, optionally
	 * scroll the element from `resolveScrollContainer()` a few times to force
	 * more rows to load and retry; finally fall back to a hard navigation.
	 * @virtual
	 * @param {string} chatId - Target transaction thread metadata key.
	 * @param {string} fallbackUrl - The complete destination URL structure backup.
	 * @returns {Promise<void>}
	 */
	async smoothNavigate(chatId: string, fallbackUrl: string): Promise<void> {
		this.applyDesignProfile();
		const targetUrl = this.resolveChatUrl(chatId);
		const container = document.querySelector(this.leftSideNavSelector) as HTMLElement | null;
		const SELECTOR = `${this.chatLinkSelector}[href*="/${chatId}"]`;
		const tryClick = (): boolean => {
			const nativeLink = container?.querySelector(SELECTOR) as HTMLAnchorElement | null;
			if (nativeLink) {
				nativeLink.click();
				return true;
			}
			return false;
		};
		if (tryClick()) return;

		// Not rendered yet (lazy/virtualized list): scroll to force more rows to
		// load. No-op when the platform has no scroll fallback.
		const scrollContainer = this.resolveScrollContainer(container);
		if (scrollContainer) {
			for (let i = 0; i < 5; i++) {
				scrollContainer.scrollTop = scrollContainer.scrollHeight;
				await new Promise((r) => setTimeout(r, 450));
				if (tryClick()) return;
			}
		}

		// Final fallback: hard navigation, guaranteed to work regardless of router state.
		window.location.href = targetUrl || fallbackUrl;
	}

	/** Returns every chat row currently rendered in the native sidebar, paired with its chat id. */
	public getChatRows(): { chatId: string; row: HTMLElement }[] {
		this.applyDesignProfile();
		const containers = document.querySelectorAll<HTMLElement>(this.leftSideNavSelector);
		const result: { chatId: string; row: HTMLElement }[] = [];
		containers.forEach(container => {
			container.querySelectorAll<HTMLElement>(this.chatWrapperSelector).forEach(row => {
				const chatId = this.extractChatIdFromRow(row);
				if (chatId) result.push({ chatId, row });
			});
		});
		return result;
	}

	/** Finds the native sidebar row for a specific chat id, or null if it isn't rendered yet. */
	public getChatRowById(chatId: string): HTMLElement | null {
		return this.getChatRows().find(item => item.chatId === chatId)?.row ?? null;
	}

	/** Extracts the chat id from a row's anchor link (which may be the row itself). */
	protected extractChatIdFromRow(row: HTMLElement): string {
		const link = (row.matches(this.chatLinkSelector) ? row : row.querySelector(this.chatLinkSelector)) as HTMLAnchorElement | null;

		const rawId = link?.getAttribute('href')?.split('/').pop() || '';
		// Strip query string / fragment — some platforms (e.g. Gemini) append
		// tracking params like "?utm_source=..." onto sidebar links.
		return this.cleanChatId(rawId);
	}

	/**
	* Strips query string / fragment from a raw href-derived id segment.
	* Gemini's sidebar links sometimes carry tracking params, e.g.
	* "6bbc94fff9c8175b?utm_source=app_launcher&utm_medium=owned&..." — only
	* the part before "?" (or "#") is the actual conversation id.
	*/
	protected cleanChatId(rawId: string): string {
		return rawId.split('?')[0]!.split('#')[0]!;
	}

	// ── Collapse AI Answers ──────────────────────────────────────────────
	// See docs/features/CollapseAnswers.md. Design: CSS handles the bulk
	// default state via a `~` sibling relationship (`:has(~ .ai-chat-folder-anchor)`),
	// so turns loaded later by infinite scroll (before OR after the anchor)
	// are automatically covered with no JS bookkeeping. JS only (a) moves
	// the anchor marker once per click of the sidebar "collapse" button, and
	// (b) toggles an explicit per-turn override class on individual clicks.
	// Left null (default) on platforms that haven't implemented this yet.
	//
	// Naming: "transcript" = the whole rendered conversation in the main panel.

	/** CSS selector for the scrollable container holding the entire conversation (every turn). */
	protected transcriptContainerSelector: string | null = null;
	/** CSS selector (relative to transcriptContainerSelector's direct children) for one turn wrapper. */
	protected transcriptTurnSelector: string | null = null;
	/** CSS selector (descendant of a turn) for the actual collapsible AI response element. */
	protected transcriptResponseSelector: string | null = null;

	/**
	 * One-shot action bound to the sidebar's "collapse" button: moves the
	 * `ai-chat-folder-anchor` marker class to the CURRENT last conversation
	 * turn. CSS does the rest — every response-content nested inside a turn
	 * that has this anchor as a later sibling gets collapsed. Turns the user
	 * already expanded/collapsed individually are untouched; only the
	 * anchor's position moves.
	 * No-op on platforms where the three selectors above aren't set.
	 */
	public collapseOldChats(): void {
		this.applyDesignProfile();
		if (!this.transcriptContainerSelector || !this.transcriptTurnSelector) return;
		const scroller = document.querySelector(this.transcriptContainerSelector);
		if (!scroller) return;

		const turns = scroller.querySelectorAll(`:scope > ${this.transcriptTurnSelector}`);
		if (turns.length === 0) return;

		// Remove the anchor from wherever it currently sits before re-adding it
		scroller
			.querySelector(`:scope > ${this.transcriptTurnSelector}.ai-chat-folder-anchor`)
			?.classList.remove('ai-chat-folder-anchor');

		turns[turns.length - 1]!.classList.add('ai-chat-folder-anchor');
	}

	/**
	 * Delegated click listener toggling collapse/expand on an individual AI
	 * response. Shared across platforms since the logic only depends on
	 * `transcriptResponseSelector` — call once from a platform's `init()` if
	 * that platform supports turn-collapsing.
	 * @protected
	 */
	protected initCollapseClickListener(): void {
		if (!this.transcriptResponseSelector) return;
		const responseSelector = this.transcriptResponseSelector;

		document.body.addEventListener('click', (e) => {
			const target = e.target as HTMLElement;
			const response = target.closest(responseSelector) as HTMLElement | null;
			if (!response) return;

			if (!document.querySelector('.ai-chat-folder-anchor')) return;

			if (target.closest('a, button, input, textarea, code, pre, [contenteditable]')) return;
			if (window.getSelection()?.toString().length) return;

			const isExpanded = response.classList.contains('ai-chat-folder-expanded');
			if (isExpanded) {
				const rect = response.getBoundingClientRect();
				if ((e.clientY - rect.top) > 40) return;
			}

			response.classList.remove('ai-chat-folder-expanded', 'ai-chat-folder-collapsed');
			response.classList.add(isExpanded ? 'ai-chat-folder-collapsed' : 'ai-chat-folder-expanded');
		});
	}
}