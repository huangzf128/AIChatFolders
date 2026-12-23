/**
 * @file ClaudeAdapter.ts
 * @description Implementation for Anthropic Claude with native menu injection and SPA smooth navigation.
 */
import { LeftSidebarAdapter } from './LeftSidebar';
import { isDebug, logDebug, logWarn, describeEl, describeNode } from '../utils/logger';
import { FolderManager } from '../models/FolderManager';
import { ICONS } from '../ui/icons';

/**
 * Ordered list of localStorage keys that may hold the account UUID.
 * These are undocumented internal keys used by Claude's frontend,
 * so we check multiple candidates and fall back gracefully if any are removed/renamed.
 */
const ACCOUNT_UUID_STORAGE_KEYS = [
	'__qk_hint_account_uuid',
	'rq-cache-confirmed-account',
];

/** Matches a UUID string, optionally wrapped in JSON quotes (e.g. "\"xxxx-xxxx\""). */
const UUID_PATTERN = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

export class ClaudeAdapter extends LeftSidebarAdapter {
    platformId = 'claude';
    // Selector for Claude's action menu container. Claude's menu is a Base UI
    // popup with the shape:
    //   [role="menu"] > div[data-cds-sheet-scroll] > div[role="presentation"]
    //                                               + div[role="group"] > div[role="menuitem"]*
    // Native items live inside the [role="group"], so that's where ours must go.
    nativeMenuSelector = '[role="menu"] div[role="group"]';
	// ── Dual design ─────────────────────────────────────────────────────────
	// Claude ships a new sidebar design and keeps the old one behind a toggle,
	// so both selector sets exist at the same time. Only one set is live in any
	// given moment, though: `applyDesignProfile()` decides which design is on
	// screen and copies that set into the three base-class fields, so every
	// consumer reads a single plain selector and needs no change.
	//
	// The old values are also the field defaults on purpose: if no marker is
	// recognised, behaviour stays exactly what it was before this existed.
	//
	// Old design:
	//   DIV[data-testid="sidebar"] > ... > UL > LI.sb-row[data-row-key="chat:<uuid>"]
	//     > B.sb-dot + A[href="/chat/<uuid>"] > SPAN[dir="auto"]   (title text)
	//                + BUTTON[aria-haspopup="menu"]              (the "..." trigger)
	private readonly leftSideNavOld = '[data-testid="sidebar"]';
	private readonly chatWrapperOld = 'li.sb-row, li[data-row-key]';
	private readonly chatLinkOld = 'a[href*="/chat/"]';

	// New design:
	//   NAV.kf-nav[data-drag-side][data-in-steps][aria-label="サイドバー"]
	//     > ... > DIV[role="group"][data-drag-scroller]
	//       > DIV[data-select-domain="kohlrabi"] > DIV.kf-column
	//         > DIV.kp-pins > DIV[role="toolbar"][data-pin-list] > DIV.kf-rows
	//           > DIV[role="presentation"].kp-row[data-select-row-key="chat:<uuid>"][data-pin-row="chat:<uuid>"]
	//             > DIV.kf-item[data-current="true"] > A[href="/chat/<uuid>"]   (data-rail-row, data-row-main-button)
	//                 > SPAN.kp-label > SPAN[dir="auto"].kr-name              (title text — unchanged)
	//             + BUTTON[aria-haspopup="dialog"]                            (icon/colour, NOT the menu)
	//             + BUTTON[aria-haspopup="menu"]                              (the "..." trigger — unchanged)
	//
	// chatLinkNew repeats chatLinkOld verbatim on purpose: the two designs are
	// independent, so a future change to the new design's link shape must not
	// require touching the old set.
	//
	// The sidebar is matched on two independent new-design-only hooks rather than
	// one, since both `data-drag-side` and `.kf-nav` read like state flags that
	// could disappear. `aria-label` is deliberately NOT used: it is localised
	// ("サイドバー"), so it would break on an English account.
	private readonly leftSideNavNew: string | null = 'nav[data-drag-side], nav.kf-nav';
	// Anchored on `chat:` on purpose. The same row shape is reused for projects
	// (`data-select-row-key="project:<uuid>"`, `data-pin-row="0"`), so an
	// unanchored `div[data-select-row-key]` would also match project rows and
	// resolve a project id where a chat id is expected.
	private readonly chatWrapperNew: string | null = 'div[data-select-row-key^="chat:"], div[data-pin-row^="chat:"]';
	private readonly chatLinkNew: string | null = 'a[href*="/chat/"]';

	protected override leftSideNavSelector: string = this.leftSideNavOld;
	protected override chatWrapperSelector: string = this.chatWrapperOld;
	protected override chatLinkSelector: string = this.chatLinkOld;

	/**
	 * Picks the selector set matching the design currently on screen.
	 *
	 * The marker is `leftSideNavNew`: whichever design is mounted brings its own
	 * sidebar container, so testing for the new one is enough. Existence — not
	 * visibility — is the test, on the assumption that the toggle remounts the
	 * sidebar rather than hiding it. If the old sidebar turns out to stay in the
	 * DOM while hidden, this has to switch to a visibility check
	 * (`offsetParent !== null`), or the old set would win forever.
	 * @protected
	 * @override
	 */
	protected override applyDesignProfile(): void {
		const isNew = this.leftSideNavNew !== null && document.querySelector(this.leftSideNavNew) !== null;
		this.leftSideNavSelector = isNew ? this.leftSideNavNew! : this.leftSideNavOld;
		this.chatWrapperSelector = isNew && this.chatWrapperNew ? this.chatWrapperNew : this.chatWrapperOld;
		this.chatLinkSelector = isNew && this.chatLinkNew ? this.chatLinkNew : this.chatLinkOld;
		// The transcript area is picked by its own DOM presence, not by the
		// sidebar marker: the two designs can coexist in the page, and the
		// conversation panel may already be shared by both, so reusing the
		// sidebar verdict would silently point collapse at a missing container.
		const hasNewTranscript = this.transcriptContainerNew !== null && document.querySelector(this.transcriptContainerNew) !== null;
		this.transcriptContainerSelector = hasNewTranscript ? this.transcriptContainerNew! : this.transcriptContainerOld;
	}

	// Collapse AI Answers — see LeftSidebar.ts for the shared mechanics.
	// Old design:
	//   [data-testid="transcript-sizer"]              ← ONE container for the whole conversation
	//     > [data-testid="transcript-row"][data-perf-row="assistant"]  ← each AI turn (siblings)
	//     > [data-testid="transcript-row"][data-perf-row="human"]      ← each user turn (siblings)
	// New design: the container is DIV[role="feed"][data-testid="transcript-list"],
	// while the turns kept `data-perf-row="assistant"` — so only the container
	// needs a second value, and the turn/response selectors below are shared by
	// both designs on purpose.
	// Anchor goes on the last assistant row; CSS `:has(~ .anchor)` collapses
	// every assistant row before it. See collapse.ts.
	private readonly transcriptContainerOld = '[data-testid="transcript-sizer"]';
	private readonly transcriptContainerNew: string | null = 'div[data-testid="transcript-list"]';
	protected override transcriptContainerSelector: string = this.transcriptContainerOld;
	protected override transcriptTurnSelector = '[data-perf-row="assistant"]';
	protected override transcriptResponseSelector = '[data-perf-row="assistant"]';

	constructor() {
        super();
    }

	/**
	 * Invoked only after user authentication is confirmed in content.ts
	 */
	public init(): void {
		logDebug(this.platformId, 'init() called');
		this.initClickListener();
		this.initNativeChatSync();
		this.initCollapseClickListener();
	}

	/**
	 * Override: anchor goes on the last assistant row directly.
	 * CSS `:has(~ .ai-chat-folder-anchor)` on sibling assistant rows
	 * collapses everything before the anchor — see collapse.ts.
	 */
	public override collapseOldChats(): void {
		this.applyDesignProfile();
		if (!this.transcriptContainerSelector || !this.transcriptResponseSelector) return;
		const container = document.querySelector(this.transcriptContainerSelector);
		if (!container) {
			this.logTranscriptDiagnostics();
			return;
		}

		// Outermost assistant rows inside the container, rather than `:scope >`,
		// so a new design that inserts a wrapper level still finds them.
		const responses = Array.from(container.querySelectorAll<HTMLElement>(this.transcriptResponseSelector))
			.filter(el => !el.parentElement?.closest(this.transcriptResponseSelector));
		if (responses.length === 0) {
			this.logTranscriptDiagnostics();
			return;
		}

		// The CSS collapses via `:has(~ .ai-chat-folder-anchor)`, which only works
		// between SIBLINGS. Old design: the rows are already siblings, so the loop
		// breaks on the first pass and the anchor lands on a row. New design wraps
		// every turn in its own DIV.shell-turn (children=1 each), so the rows are
		// cousins — climb until they share a parent, which puts the anchor on the
		// wrapper level where the sibling rule does apply.
		let nodes = responses;
		for (let level = 0; level < 4 && nodes.length > 1; level++) {
			const parent = nodes[0]!.parentElement;
			if (nodes.every(n => n.parentElement === parent)) break;
			nodes = Array.from(new Set(nodes.map(n => n.parentElement).filter((p): p is HTMLElement => p !== null)));
		}
		if (nodes.length === 0) {
			this.logTranscriptDiagnostics();
			return;
		}

		container.querySelectorAll('.ai-chat-folder-anchor')
			.forEach(el => el.classList.remove('ai-chat-folder-anchor'));

		nodes[nodes.length - 1]!.classList.add('ai-chat-folder-anchor');
	}

	/**
	 * Prints the conversation shape when the collapse container matched nothing,
	 * so a second Claude redesign can be re-keyed from the log instead of guessed.
	 * Runs only when the user clicks the collapse button, i.e. on demand.
	 * @private
	 */
	private logTranscriptDiagnostics(): void {
		if (!isDebug()) return;
		logDebug(this.platformId, `collapse: transcriptContainerSelector '${this.transcriptContainerSelector}' found no assistant row`);
		this.logSelectorProbe('transcript', [
			'[data-testid="transcript-sizer"]',
			'[data-testid="transcript-list"]',
			'[role="feed"]',
			'[data-perf-row="assistant"]',
		], describeNode, 3);
		const firstRow = document.querySelector<HTMLElement>(this.transcriptResponseSelector);
		if (firstRow) {
			logDebug(this.platformId, '  assistant row found outside the container — outlining it and its siblings:');
			this.logDomTree('assistant row', firstRow.parentElement ?? firstRow, 3);
			this.logAncestors(firstRow);
		}
	}

	/**
	* Claude's sidebar title lives in a nested span, not the anchor's direct text.
	* @protected
	* @override
	*/
	protected override getRowTitle(linkEl: HTMLElement | null): string {
		// Prefer targeting the main title container (works for most AI sidebars)
		const innerSpan = (linkEl?.querySelector('span[dir="auto"]') || linkEl?.querySelector('span.flex-1 span.inline-block')) as HTMLElement | null;
		if (innerSpan && innerSpan.textContent) {
			return innerSpan.textContent.trim();
		}
		// Fallback strategy
		return linkEl?.textContent?.trim() || document.title;
	}

	// Claude's "Show more" expanded history view replaces the main chat panel
	// with a <table data-cds="DataTable"> listing recent chats — structurally
	// unrelated to the sidebar, so leftSideNavSelector/chatWrapperSelector never match it.
	private readonly expandedHistoryRowSelector = 'div.dframe-content-inner table[data-cds="Table"] tr';
	private readonly expandedHistoryLinkSelector = 'a[href*="/chat/"]';

	/**
	 * Recognizes a click inside the expanded history table (see above) and
	 * resolves the chat id/title from its row, mirroring the normal
	 * sidebar-row extraction.
	 *
	 * Title lookup here can't reuse getRowTitle(linkEl): unlike the sidebar
	 * rows, the title text isn't inside the anchor at all — it lives in a
	 * sibling <span> next to it (a[href] followed by
	 * <span class="contents">...<span class="truncate">Title</span>...</span>).
	 * Look it up from the row instead of the link.
	 * @protected
	 * @override
	 */
	protected override resolveFallbackTargetChat(target: HTMLElement): { id: string; title: string } | null {
		const row = target.closest(this.expandedHistoryRowSelector) as HTMLElement | null;
		if (!row) return null;
		const linkEl = row.querySelector(this.expandedHistoryLinkSelector) as HTMLAnchorElement | null;
		const rawId = linkEl?.getAttribute('href')?.split('/').pop() || '';
		const chatId = this.cleanChatId(rawId);
		if (!chatId) return null;
		const titleEl = row.querySelector('span.truncate') as HTMLElement | null;
		const title = titleEl?.textContent?.trim() || document.title;
		return { id: chatId, title };
	}

	/**
	 * Resolves the container our item should be appended to: the [role="group"]
	 * holding the native menuitems inside the currently open menu. Claude
	 * portals its menu to the document body and only mounts it while open, so
	 * there is at most one populated menu at a time — but we still prefer a
	 * visible one to be safe.
	 */
	private resolveMenuContainer(): HTMLElement | null {
		const menus = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]'));
		const populated = menus.filter((m) => m.querySelector('[role="menuitem"]'));
		const visible = populated.filter((m) => m.offsetParent !== null);
		const root = (visible.length ? visible : populated).pop() ?? null;
		if (!root) return null;
		const group = root.querySelector<HTMLElement>('div[role="group"]');
		if (group) return group;
		// Fallback: some menus skip the group wrapper and place items directly.
		const firstItem = root.querySelector<HTMLElement>('[role="menuitem"]');
		return firstItem?.parentElement ?? null;
	}

	protected createMenuItem(): void {
		// The base class calls this ~50ms after the click, but Claude's Base UI
		// popup mounts asynchronously — it is still absent at 50ms in practice — so
		// retry briefly until the real menu appears instead of giving up.
		const generation = ++this.injectGeneration;
		if (this.injectRetryTimer) {
			clearTimeout(this.injectRetryTimer);
			this.injectRetryTimer = null;
		}
		this.tryInject(generation, 0);
	}

	// Token identifying the most recent injection attempt; a newer click
	// supersedes an in-flight retry chain so it can't inject into the wrong menu.
	private injectGeneration = 0;
	private injectRetryTimer: any = null;

	private tryInject(generation: number, attempt: number): void {
		if (generation !== this.injectGeneration) return;

		const menuContainer = this.resolveMenuContainer();
		if (!menuContainer) {
			const MAX_ATTEMPTS = 60;	// ~1.5s at 25ms intervals
			if (attempt >= MAX_ATTEMPTS) {
				this.logMenuDiagnostics();
				return;
			}
			this.injectRetryTimer = setTimeout(() => this.tryInject(generation, attempt + 1), 25);
			return;
		}

		if (menuContainer.querySelector('.aichat-folder-menu-item')) {
			if (isDebug()) logDebug(this.platformId, 'menu item already present ->', describeEl(menuContainer));
			return;
		}
		// Outline the resolved container before injecting: this is the one place
		// the real menu shape is observable, so a later redesign shows up as a
		// readable tree instead of a silent no-op.
		this.logDomTree('menu', menuContainer, 5);
		if (isDebug()) logDebug(this.platformId, 'injecting into', describeEl(menuContainer), 'cachedChat:', this.currentTargetChat);
		this.injectMenuButton(menuContainer);
	}

	/**
	 * Dumps what the page actually rendered for the just-opened menu when the
	 * retry chain gave up, so a stale `nativeMenuSelector` (Claude DOM redesign) can
	 * be re-keyed from the log instead of guessed.
	 * @private
	 */
	private logMenuDiagnostics(): void {
		logDebug(this.platformId, `menu diagnostics — nativeMenuSelector "${this.nativeMenuSelector}" never matched within 1.5s`);

		this.logSelectorProbe('probe', [
			'[role="menu"]',
			'[role="menuitem"]',
			'[role="dialog"]',
			'[data-cds-sheet-scroll]',
			'[role="presentation"]',
			'[class*="menu"]',
		], describeNode, 5);

		// If a menu did mount but the structural lookup missed it, print its actual
		// shape so the container path can be corrected from the log alone.
		this.logLastOpenMenu();
	}

	private injectMenuButton(menuContainer: HTMLElement): void {
        const button = document.createElement('div');
        button.className = 'aichat-folder-menu-item cds-reset flex w-full items-center gap-xs px-2.5 py-[calc((var(--cds-h-control)-var(--cds-leading-body))/2)] rounded text-body font-normal font-control select-none outline-none data-[disabled]:opacity-50 data-[disabled]:pointer-events-none text-primary data-[highlighted]:bg-fill-ghost-hover justify-between data-[popup-open]:bg-fill-ghost-hover';
		button.setAttribute('role', 'menuitem');
        button.innerHTML = `
			<span class="flex size-icon shrink-0 items-center justify-center">${ICONS.GPT_MENU_ADD_FOLDER}</span>
            <span class="min-w-0 flex-1 truncate">Add to Folder</span>
            <span class="-mr-1 shrink-0 text-muted">▶</span>
        `;
        
        menuContainer.appendChild(button);

        button.addEventListener('mouseenter', async () => {
			button.setAttribute('data-highlighted', '');

            this.clearCloseTimer();
            const rect = button.getBoundingClientRect();
            const folders = await FolderManager.getFolders();
            this.showLevelMenu({ left: rect.left, right: rect.right, top: rect.top }, folders);
        });

        button.addEventListener('mouseleave', () => {
			button.removeAttribute('data-highlighted');
			this.startCloseTimer()
		});
	}

    /**
     * Extracts chat telemetry metadata from the active Claude session.
     */
    getChatInfo(): { id: string; title: string; url: string } {

		if (this.currentTargetChat) {
            return {
                id: this.currentTargetChat.id,
                title: this.currentTargetChat.title,
                url: this.resolveChatUrl(this.currentTargetChat.id)
            };
        }

        // Claude typically encodes conversation IDs in the URL: /chat/[uuid]
        const pathParts = window.location.pathname.split('/');
        const chatId = pathParts[pathParts.indexOf('chat') + 1] || pathParts[pathParts.length - 1] || '';
        
        const titleText = document.title;
        return {
            id: chatId || Date.now().toString(),
            title: titleText.trim(),
            url: window.location.href
        };
    }

    /**
     * Resolves raw chat identifiers into complete Claude navigable URLs.
     */
    resolveChatUrl(chatId: string): string {
        return `https://claude.ai/chat/${chatId}`;
    }

	async getAccountKey(): Promise<string | null> {
		if (this.accountKey) {
			return this.accountKey;
		}
		this.accountKey = this.tryReadAccountUuidFromStorage() ?? await this.waitForAccountUuid();
		return this.accountKey;
	}

	/**
	 * Strategy 1 (preferred): read the account UUID directly from localStorage.
	 * This is cheap and avoids touching React internals.
	 */
	private tryReadAccountUuidFromStorage(): string | null {
		for (const key of ACCOUNT_UUID_STORAGE_KEYS) {
			try {
				const raw = localStorage.getItem(key);
				if (!raw) continue;
				const match = raw.match(UUID_PATTERN);
				if (match) {
					return match[0];
				}
			} catch (e) {
				logWarn(this.platformId, `Failed to read localStorage key "${key}".`, e);
			}
		}
		return null;
	}

	/**
	 * Dispatches a request to the MAIN world bridge script and listens for a single response containing the account UUID.
	 * 
	 * @returns A Promise that resolves to the account UUID string if retrieved, or null.
	 */
	private requestAccountUuidFromMainWorld(): Promise<string | null> {
		// One-time event handler to catch the bridge's response
		return new Promise((resolve) => {
			const handler = (e: Event) => {
				// Immediately clean up the listener to prevent memory leaks and duplicate handling
				window.removeEventListener('aichatfolders:account-uuid-result', handler);
				resolve((e as CustomEvent).detail ?? null);
			};
			// Listen for the result event from the MAIN world
			window.addEventListener('aichatfolders:account-uuid-result', handler);
			// Trigger the MAIN world script to execute `tryReadAccountUuid()`
			window.dispatchEvent(new CustomEvent('aichatfolders:request-account-uuid'));
		});
	}

	/**
	 * Resolves the account UUID from the MAIN world bridge in an event-driven way,
	 * instead of blindly polling on a fixed interval/timeout.
	 *
	 * How it works:
	 * 1. Ask once immediately via the "pull" channel.
	 * 2. Keep listening for the "push" event — the bridge's MutationObserver will
	 *    broadcast the uuid the instant `user-menu-button` appears in the DOM,
	 *    no matter how long login/hydration actually takes.
	 * 3. Re-ask whenever the tab becomes visible again. Background tabs get their
	 *    timers throttled by the browser, so relying on setInterval/setTimeout
	 *    alone can silently miss the window during which login finished.
	 * 4. `timeoutMs` is only a safety net for genuinely logged-out sessions —
	 *    it is no longer the primary mechanism, so its exact value is not critical.
	 *
	 * @param timeoutMs - Fallback timeout in milliseconds before giving up entirely (default: 60000ms).
	 * @returns A Promise resolving to the account UUID, or null if the fallback timeout is reached.
	 */
	private async waitForAccountUuid(timeoutMs = 60000): Promise<string | null> {
		return new Promise((resolve) => {
			let settled = false;

			// Cleans up all listeners/timers and resolves exactly once.
			const finish = (uuid: string | null) => {
				if (settled) return;
				settled = true;
				window.removeEventListener('aichatfolders:account-uuid-result', onResult);
				document.removeEventListener('visibilitychange', onVisibilityChange);
				clearTimeout(timer);
				resolve(uuid);
			};

			// Handles both the immediate "pull" response and any later "push" broadcast.
			const onResult = (e: Event) => {
				const uuid = (e as CustomEvent).detail ?? null;
				// A null result just means "not found yet" — keep waiting for a later push,
				// don't give up early.
				if (uuid) finish(uuid);
			};
			window.addEventListener('aichatfolders:account-uuid-result', onResult);

			// Ask once right away in case the uuid is already available.
			window.dispatchEvent(new CustomEvent('aichatfolders:request-account-uuid'));

			// Re-ask when the tab regains focus, to counter background-tab timer throttling.
			const onVisibilityChange = () => {
				if (document.visibilityState === 'visible') {
					window.dispatchEvent(new CustomEvent('aichatfolders:request-account-uuid'));
				}
			};
			document.addEventListener('visibilitychange', onVisibilityChange);

			// Fallback: stop waiting after timeoutMs in case the user is truly not logged in.
			const timer = setTimeout(() => finish(null), timeoutMs);
		});
	}

}