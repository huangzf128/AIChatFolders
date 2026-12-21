/**
 * @file GeminiAdapter.ts
 * @description Implementation for Google Gemini with native menu injection.
 */
import { LeftSidebarAdapter, logDebug, describeEl } from './LeftSidebar';
import { FolderManager } from '../models/FolderManager';

export class GeminiAdapter extends LeftSidebarAdapter {
    platformId = 'gemini';
    // Gemini's menu content container selector.
    // 2026-12 DOM: the "..." row menu is no longer an Angular Material menu
    // (`div.mat-mdc-menu-content` / `.cdk-overlay-container` are both gone);
    // it is now a React layer rendered as `div[role="menu"]` with an
    // aria-label naming the chat, mounted inside a layer host at the end of
    // <body>. Only the ARIA role survived the rewrite, so key off that.
    itemSelector = '[role="menu"]';
	protected override historySelector = 'nav:has(> div[data-test-id="conversation"])';
	protected override scrollContainerSelector = 'infinite-scroller';
	protected override rowSelector = 'div[data-test-id="conversation"]';
	protected override linkSelector = 'a[href*="/app/"]';

	// Collapse AI Answers — see LeftSidebar.ts for the shared mechanics.
	// DOM shape (confirmed via inspection):
	//   infinite-scroller[data-test-id="chat-history-container"]
	//     > conversation-container            (one per turn; anchor lands here)
	//         > model-response > response-container
	//             > .response-container-content > .response-content   (collapse target)
	protected override collapseContainerSelector = '[data-test-id="chat-history-container"]';
	protected override collapseTurnSelector = '.conversation-container';
	protected override collapseResponseSelector = '.response-content';

	constructor() {
        super();
    }

	/**
	 * Invoked only after user authentication is confirmed in content.ts
	 */
	public init(): void {
		logDebug(this.platformId, 'init() called');
		this.logSelectorHealth();
		this.initClickListener();
		this.initNativeChatSync();
		this.initCollapseClickListener();
	}

	/**
	 * One-line sanity check for every selector this adapter depends on.
	 * A zero here means that feature silently stops working, so it is logged
	 * at startup instead of being discovered click-by-click later.
	 * @private
	 */
	private logSelectorHealth(): void {
		logDebug(this.platformId, 'selector health', {
			historySelector: this.historySelector,
			historyContainers: document.querySelectorAll(this.historySelector).length,
			rowSelector: this.rowSelector,
			rows: document.querySelectorAll(this.rowSelector).length,
			linkSelector: this.linkSelector,
			links: document.querySelectorAll(this.linkSelector).length,
			menuSelector: this.itemSelector,
			collapseContainer: this.collapseContainerSelector
				? document.querySelectorAll(this.collapseContainerSelector).length
				: 'n/a',
			collapseTurns: this.collapseTurnSelector
				? document.querySelectorAll(this.collapseTurnSelector).length
				: 'n/a',
			collapseResponses: this.collapseResponseSelector
				? document.querySelectorAll(this.collapseResponseSelector).length
				: 'n/a',
		});
	}

	protected createMenuItem(trigger?: HTMLElement): void {
		if (trigger) {
			const row = trigger.closest(this.rowSelector);
			const controlsEl = trigger.closest('[aria-controls]');
			logDebug(
				this.platformId,
				'createMenuItem trigger', describeEl(trigger),
				'row:', describeEl(row),
				'aria-controls:', controlsEl?.getAttribute('aria-controls') ?? 'none'
			);
		}

        const menuContainer = this.resolveMenuContainer();
		if (!menuContainer) {
			this.logMenuDiagnostics('50ms');
			setTimeout(() => {
				if (this.resolveMenuContainer()) this.createMenuItem(trigger);
				else this.logMenuDiagnostics('350ms');
			}, 300);
			return;
		}
		if (menuContainer.querySelector('.aichat-folder-menu-item')) {
			logDebug(this.platformId, 'createMenuItem: item already present ->', describeEl(menuContainer));
			return;
		}
		logDebug(
			this.platformId,
			'createMenuItem: injecting into', describeEl(menuContainer),
			'parent:', describeEl(menuContainer.parentElement),
			'cachedChat:', this.currentTargetChat
		);

        const button = this.buildMenuButton(menuContainer);
        menuContainer.appendChild(button);
		logDebug(this.platformId, 'createMenuItem: injected, item count in container =', menuContainer.querySelectorAll('.aichat-folder-menu-item').length);

        button.addEventListener('mouseenter', async () => {
            this.clearCloseTimer();
            const rect = button.getBoundingClientRect();
            const folders = await FolderManager.getFolders();
			logDebug(this.platformId, 'menu item hovered, folders loaded =', folders?.length ?? 0);
            this.showLevelMenu({ left: rect.left, right: rect.right, top: rect.top }, folders);
        });

        button.addEventListener('mouseleave', () => this.startCloseTimer());		
	}

	/**
	 * Builds the injected entry so it lines up with the native rows above it.
	 *
	 * The React-era menu is styled by its own stylesheet (stylex hash classes
	 * carry the padding, icon-slot width, row height and hover treatment), so
	 * hand-written inline values can never match exactly — the first attempt
	 * used `padding:10px 16px` and the label ended up shifted right. Instead
	 * this adopts the host's own layout: the item takes the native row's
	 * classes (so padding/height/hover all come from the site), and the
	 * icon/label slots are cloned from the native row's own children so the
	 * icon column keeps its native width. Only the text and glyph are ours.
	 * Colour still comes from the shared `.aichat-folder-menu-item` rule.
	 * @private
	 * @param menuContainer - The live native menu holding the reference rows.
	 */
	private buildMenuButton(menuContainer: HTMLElement): HTMLElement {
		const nativeItem = this.findNativeMenuItem(menuContainer);
		if (nativeItem) {
			logDebug(this.platformId, 'native item reference', describeEl(nativeItem));
		}

		const item = document.createElement('div');
		item.className = (nativeItem ? `${nativeItem.className} ` : '') + 'aichat-folder-menu-item';
		item.setAttribute('role', nativeItem?.getAttribute('role') || 'menuitem');
		item.setAttribute('tabindex', '0');

		const nativeChildren = nativeItem ? (Array.from(nativeItem.children) as HTMLElement[]) : [];

		if (nativeChildren.length >= 2) {
			// Typical shape: [icon slot, label slot] (sometimes + trailing slot).
			// Cloning them shallowly keeps the host's icon-column width and text
			// metrics, which is exactly what makes the label align.
			const first = nativeChildren[0]!;
			let iconSlot: HTMLElement;
			if (first.tagName.toLowerCase() === 'svg') {
				// The native icon is an inline <svg>; an emoji can't be placed
				// inside it, so reserve a slot of the exact same width instead.
				const width = first.getBoundingClientRect().width;
				iconSlot = document.createElement('span');
				iconSlot.style.cssText = `display:inline-flex;align-items:center;justify-content:center;`
					+ `width:${width}px;flex:0 0 ${width}px;font-size:16px;line-height:1;`;
			} else {
				iconSlot = first.cloneNode(false) as HTMLElement;
				iconSlot.style.fontSize = '16px';
				iconSlot.style.lineHeight = '1';
				iconSlot.style.flexShrink = '0';
			}
			iconSlot.textContent = '\u{1F4C1}';

			// With three children the middle one is the label; otherwise the
			// last one is. A native trailing slot is dropped in favour of our
			// own chevron, which rides inside the label column.
			const labelSource = nativeChildren.length >= 3 ? nativeChildren[1]! : nativeChildren[nativeChildren.length - 1]!;
			const labelSlot = labelSource.cloneNode(false) as HTMLElement;
			labelSlot.style.flex = '1';
			labelSlot.style.display = 'flex';
			labelSlot.style.alignItems = 'center';
			labelSlot.innerHTML = '<span style="flex:1;">Add to Folder</span>'
				+ '<span style="font-size:10px;opacity:.6;margin-left:6px;">\u25B6</span>';
			item.append(iconSlot, labelSlot);
		} else if (nativeChildren.length === 1) {
			// Single content wrapper: rebuild the flex row inside it, reusing its
			// own classes so padding is still the host's.
			const wrapper = nativeChildren[0]!.cloneNode(false) as HTMLElement;
			wrapper.style.display = 'flex';
			wrapper.style.alignItems = 'center';
			wrapper.style.width = '100%';
			wrapper.style.gap = '12px';
			wrapper.innerHTML = '<span style="font-size:16px;line-height:1;">\u{1F4C1}</span>'
				+ '<span style="flex:1;">Add to Folder</span>'
				+ '<span style="font-size:10px;opacity:.6;">\u25B6</span>';
			item.appendChild(wrapper);
		} else {
			// No native row to copy (menu shape changed again): neutral fallback.
			item.style.cssText = 'display:flex;align-items:center;gap:12px;box-sizing:border-box;'
				+ 'width:100%;padding:10px 16px;cursor:pointer;font-size:14px;line-height:20px;'
				+ 'user-select:none;white-space:nowrap;';
			item.innerHTML = '<span style="font-size:16px;line-height:1;">\u{1F4C1}</span>'
				+ '<span style="flex:1;">Add to Folder</span>'
				+ '<span style="font-size:10px;opacity:.6;">\u25B6</span>';
		}

		item.style.cursor = 'pointer';
		item.style.whiteSpace = 'nowrap';
		return item;
	}

	/**
	 * First native menu row in the container, used purely as a layout/style
	 * reference. Excludes our own injected entry (which carries the marker
	 * class) so repeated injections can't end up copying themselves.
	 * @private
	 */
	private findNativeMenuItem(menuContainer: HTMLElement): HTMLElement | null {
		const candidates = Array.from(menuContainer.querySelectorAll<HTMLElement>(
			'[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="button"]'
		));
		return candidates.find(el => !el.classList.contains('aichat-folder-menu-item')) ?? null;
	}

	/**
	 * Locates the live chat-row menu. The React layer only mounts a
	 * `[role="menu"]` while it is open, and a previously opened menu can
	 * linger detached/hidden, so filter to a menu that is actually visible
	 * (`offsetParent` or a non-zero rect) and prefer the one whose
	 * aria-label matches the chat we cached on click.
	 * @private
	 */
	private resolveMenuContainer(): HTMLElement | null {
		const candidates = Array.from(document.querySelectorAll<HTMLElement>(this.itemSelector))
			.filter(menu => menu.getBoundingClientRect().width > 0 || menu.offsetParent !== null);
		if (candidates.length === 0) return null;

		const expectedLabel = this.currentTargetChat?.title;
		const matching = expectedLabel
			? candidates.find(menu => (menu.getAttribute('aria-label') || '').includes(expectedLabel))
			: undefined;
		const chosen = matching ?? candidates[candidates.length - 1]!;
		if (candidates.length > 1) {
			logDebug(this.platformId, `resolveMenuContainer: ${candidates.length} visible menus, chose`, describeEl(chosen));
		}
		return chosen;
	}


	/**
	 * Dumps what the page actually rendered for the just-opened menu, so a
	 * stale `itemSelector` (Gemini DOM change) can be re-keyed from the log
	 * without guessing. Runs twice (50ms / 350ms) to distinguish "selector
	 * changed" from "menu mounts later than the base class's 50ms call".
	 * @private
	 */
	private logMenuDiagnostics(phase: string): void {
		logDebug(this.platformId, `menu diagnostics (${phase}) — itemSelector "${this.itemSelector}" found 0 visible nodes`);

		const probeSelectors = [
			'[role="menu"]:not(.aichat-cascade-menu)',
			'[role="menuitem"]',
			'.cdk-overlay-container',
			'.mat-mdc-menu-panel',
			'[role="listbox"]',
			'[class*="menu"]',
		];
		probeSelectors.forEach(sel => {
			const nodes = Array.from(document.querySelectorAll(sel));
			logDebug(
				this.platformId,
				`  probe "${sel}" count=${nodes.length}`,
				nodes.slice(0, 5).map(describeEl).join(' | ')
			);
		});
	}

	/**
	 * Secondary resolution path for Gemini's chat rows.
	 *
	 * Gemini replaced the Angular `<gem-nav-list-item>` history list with a
	 * React/stylex implementation, so `rowSelector` no longer matches and
	 * `closest()` from the "…" trigger returns null. Instead of depending on
	 * any exact tag, this walks UP from the clicked trigger to the first
	 * ancestor that contains exactly one chat link — that ancestor is the
	 * row, whatever its tag/classes are.
	 *
	 * Guarded to the row action-menu trigger only (`aria-haspopup="menu"`),
	 * because the base class calls this hook for every click that didn't
	 * resolve a chat id, and resolving a "row" from an arbitrary click target
	 * elsewhere on the page would be guesswork.
	 * @protected
	 * @override
	 */
	protected override resolveFallbackTargetChat(target: HTMLElement): { id: string; title: string } | null {
		const isMenuTrigger = !!target.closest('[aria-haspopup="menu"], [data-test-id="actions-menu-button"]');
		if (!isMenuTrigger) return null;

		this.logSidebarDiagnostics(target);

		const row = this.findRowBySingleLink(target);
		if (!row) {
			logDebug(this.platformId, 'fallback: no ancestor containing exactly one chat link -> unresolved');
			return null;
		}

		const link = row.querySelector(this.linkSelector) as HTMLAnchorElement | null;
		const rawId = link?.getAttribute('href')?.split('/').pop() || '';
		const id = this.cleanChatId(rawId);
		if (!id) {
			logDebug(this.platformId, 'fallback: row found but its link carries no chat id', describeEl(row));
			return null;
		}

		// Title: the row's own link text first; the trigger's aria-label is a
		// reliable second source on Gemini ("「<chat title>」に関するその他の…").
		const title = this.getRowTitle(link) || this.extractTitleFromAriaLabel(target) || document.title;
		logDebug(this.platformId, 'fallback: resolved row', describeEl(row), { id, title });
		return { id, title };
	}

	/** Nearest ancestor of `target` holding exactly one chat link (the row), or null. */
	private findRowBySingleLink(target: HTMLElement): HTMLElement | null {
		let probe = target.parentElement;
		for (let depth = 0; probe && probe !== document.body && depth < 12; depth++) {
			const linkCount = probe.querySelectorAll(this.linkSelector).length;
			if (linkCount === 1) return probe;
			if (linkCount > 1) return null; // walked past the row into the list
			probe = probe.parentElement;
		}
		return null;
	}

	/** Pulls the quoted chat title out of the trigger's aria-label, if present. */
	private extractTitleFromAriaLabel(target: HTMLElement): string {
		const label = target.getAttribute('aria-label') || '';
		return label.match(/「(.+)」/)?.[1]?.trim() || '';
	}

	/**
	 * Reports which of the candidate container selectors still match, so a stale
	 * `historySelector` / `rowSelector` can be re-keyed from the log instead of
	 * guessed.
	 * @private
	 */
	private logSidebarDiagnostics(target: HTMLElement): void {
		logDebug(this.platformId, 'sidebar diagnostics: trigger', describeEl(target));

		const candidates = [
			'#sidenav-section-content-chats',
			'nav:has(> div[data-test-id="conversation"])',
			'div[data-test-id="conversation"]',
			'[data-test-id="conversation-title"]',
			'infinite-scroller',
			'nav',
			'[role="navigation"]',
		];
		candidates.forEach(sel => {
			const nodes = Array.from(document.querySelectorAll(sel));
			logDebug(
				this.platformId,
				`  container probe "${sel}" count=${nodes.length}`,
				nodes.slice(0, 3).map(n => `${describeEl(n)} links=${n.querySelectorAll(this.linkSelector).length}`).join(' | ')
			);
		});
	}

	/**
	 * Dismisses the native chat-row menu.
	 *
	 * Two generations of menu exist on this site:
	 * 1. Legacy Angular CDK Overlay — dismissed by clicking the real
	 *    `.cdk-overlay-backdrop` element, which must literally BE the click's
	 *    target (via hit-testing); a synthetic event dispatched elsewhere in
	 *    the document never reaches its listener. Clicking it lets Angular
	 *    run its own detach cycle instead of corrupting `MatMenuTrigger`'s
	 *    internal state.
	 * 2. Current React layer (`div[role="menu"]` inside a layer host at the
	 *    end of <body>, no backdrop at all) — it listens for an outside
	 *    interaction, so dispatch a real pointer/mouse sequence on
	 *    `document.body` (a body-bound listener would never see an event
	 *    dispatched on `document`, since propagation only walks ancestors).
	 * Escape is dispatched as well as a safety net.
	 * @protected
	 * @override
	 */
	protected override closeNativeMenu(): void {
		const backdrop = document.querySelector('.cdk-overlay-backdrop') as HTMLElement | null;
		if (backdrop) {
			backdrop.click();
			return;
		}

		document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
		document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
		super.closeNativeMenu();

		setTimeout(() => {
			const stillOpen = this.resolveMenuContainer();
			logDebug(this.platformId, 'closeNativeMenu: menu still open after dismissal?', !!stillOpen);
		}, 100);
	}

	/**
	 * Title resolution: the React-era row keeps the real title in a dedicated
	 * `[data-test-id="conversation-title"]` node inside the anchor, so prefer
	 * that over the anchor's whole text content.
	 * @protected
	 * @override
	 */
	protected override getRowTitle(linkEl: HTMLElement | null): string {
		const titleEl = linkEl?.querySelector('[data-test-id="conversation-title"]');
		const title = titleEl?.textContent?.trim();
		return title || super.getRowTitle(linkEl);
	}

	getChatInfo() {

		if (this.currentTargetChat) {
            return {
                id: this.currentTargetChat.id,
                title: this.currentTargetChat.title,
                url: this.resolveChatUrl(this.currentTargetChat.id)
            };
        }

		// Fallback: no cached target (e.g. the click path was lost). Locate the
		// row representing the chat currently open in the main panel.
		// Legacy Angular list first, then the React-era shape, where the
		// active row is the one whose link carries aria-current="page".
		const legacyActiveRow = document.querySelector('gem-nav-list-item.always-show-hovered-trailing-content');
		const activeLinkEl = (legacyActiveRow?.querySelector('a')
			|| document.querySelector(`${this.rowSelector} a[aria-current="page"]`)) as HTMLAnchorElement | null;

		const chatId = this.cleanChatId(activeLinkEl?.getAttribute('href')?.split('/').pop() || 
                   window.location.pathname.split('/').pop() || '');

		const title = legacyActiveRow?.querySelector('.title-text')?.textContent?.trim() ||
                  activeLinkEl?.querySelector('[data-test-id="conversation-title"]')?.textContent?.trim() ||
                  activeLinkEl?.textContent?.trim() ||
                  document.title;

		logDebug(this.platformId, 'getChatInfo fallback', { anchor: describeEl(activeLinkEl), chatId, title });
		return { id: chatId, title: title, url: window.location.href };
	}

    /**
     * Resolves raw identifier strings back into functional navigation paths.
     */
    resolveChatUrl(chatId: string): string {
        return `https://gemini.google.com/app/${chatId}`;
    }

	/**
	 * Extract unique user ID (email or hash) via fallback methods:
	 * 1. <meta name="og-profile-acct"> tag in <head>
	 * 2. Global WIZ_global_data script object
	 * 3. Account avatar aria-label attribute in DOM
	 * 
	 * @returns {Promise<string | null>} Normalized user ID or null if not logged in.
	 */
	async getAccountKey(): Promise<string | null> {
		// Return cached value if already resolved
		if (this.accountKey) return this.accountKey;

		// Strategy 1: Read from <meta name="og-profile-acct" content="...">
		const metaEl = document.querySelector('meta[name="og-profile-acct"]');
		if (metaEl) {
			const content = metaEl.getAttribute('content')?.trim();
			if (content) {
				this.accountKey = content;
				return this.accountKey;
			}
		}

		// Strategy 2: Extract email or account hash from <script> WIZ_global_data
		const scripts = document.querySelectorAll('script');
		for (const script of Array.from(scripts)) {
			const text = script.textContent || '';
			if (text.includes('WIZ_global_data')) {
				// Match standard email pattern inside JSON string
				const emailMatch = text.match(/"([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})"/);
				if (emailMatch && emailMatch[1]) {
				this.accountKey = emailMatch[1];
				return this.accountKey;
				}

				// Alternative: Match Google Account internal ID string (S086c)
				const accountIdMatch = text.match(/"S086c":"([^"]+)"/);
				if (accountIdMatch && accountIdMatch[1]) {
				this.accountKey = accountIdMatch[1];
				return this.accountKey;
				}
			}
		}

		// Strategy 3: Parse email from DOM aria-label attributes (e.g., Google Account link/avatar)
		const profileElements = document.querySelectorAll('[aria-label*="@"]');
		for (const el of Array.from(profileElements)) {
			const label = el.getAttribute('aria-label') || '';
			const emailMatch = label.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
			if (emailMatch) {
				this.accountKey = emailMatch[0];
				return this.accountKey;
			}
		}

		// Return null if all extraction strategies failed (User not logged in)
		return null;
	}
	
}