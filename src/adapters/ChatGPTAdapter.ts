/**
 * @file ChatGPTAdapter.ts
 * @description Implementation for OpenAI ChatGPT. Handles native menu injection
 * and custom SPA (Single Page Application) navigation logic.
 */
import { LeftSidebarAdapter } from './LeftSidebar';
import { logDebug, logWarn, describeNode, isDebug } from '../utils/logger';
import { ICONS } from '../ui/icons';
import { FolderManager } from '../models/FolderManager';

export class ChatGPTAdapter extends LeftSidebarAdapter {
    platformId = 'chatgpt';
    // Container of ChatGPT's native popover action menu (the node our entry is appended to).
    nativeMenuSelector = 'div[role="menu"]';
	// The native menu container the current "Add to Folder" item lives in.
	// The cascade menu is inserted as its sibling so it shares the exact same
	// ancestor chain (and therefore the same clipping / stacking context) as
	// ChatGPT's own submenus.
	private currentMenuContainer: HTMLElement | null = null;
	// Which fallback resolved the container: row | aria-controls | global | none.
	private lastMenuSource = 'none';
	private cascadeHost: HTMLElement | null = null;
	protected override leftSideNavSelector = '#app-shell-sidebar, #browser-sidebar-popover';
	protected override scrollContainerSelector = 'div[data-app-action-sidebar-scroll]';
	protected override chatWrapperSelector = 'div[role="listitem"]';
	protected override chatLinkSelector = 'a[href*="/c/"]';

	protected override transcriptContainerSelector = 'div[data-app-shell-active-page="true"] div[data-chatgpt-conversation-selection-target]';
	protected override transcriptTurnSelector = 'div[data-chatgpt-search-unit-key$=":user"]';
	protected override transcriptResponseSelector = 'div[data-chatgpt-search-unit-key$=":assistant"]';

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
		this.initConversationChangeListener();
	}

	/**
	 * Listens for SPA conversation changes and removes all collapse anchors.
	 * ChatGPT caches conversation DOM; without cleanup, a stale anchor on a
	 * cached (non-active) container would keep it collapsed when revisited.
	 */
	private initConversationChangeListener(): void {
		window.addEventListener('aichatfolders:conversation-changed', () => {
			document.querySelectorAll('.ai-chat-folder-anchor')
				.forEach(el => el.classList.remove('ai-chat-folder-anchor'));
		});
	}

	/**
	 * Outlines ChatGPT's conversation DOM so a failing :not(:last-child) fold
	 * can be diagnosed against the current markup. Dumps every container the
	 * transcript selector matches (active + cached), where the anchor currently
	 * sits, and the active container's subtree — the turn/subwrapper sibling
	 * order (i.e. whether the latest turn is a stable :last-child) is the part
	 * that matters for the CSS rule.
	 * @private
	 */
	private logTranscriptDiagnostics(): void {
		if (!isDebug()) return;
		logDebug(this.platformId, 'collapse: dumping ChatGPT conversation shape');

		const chatId = window.location.pathname.split('/').pop() ?? '(none)';
		logDebug(this.platformId, `  url chatId=${chatId}`);

		const containers = Array.from(document.querySelectorAll<HTMLElement>(
			this.transcriptContainerSelector!
		));
		logDebug(this.platformId, `  ${containers.length} transcriptContainer node(s) (active + cached)`);
		containers.forEach((c, i) => {
			const id = c.getAttribute('data-chatgpt-conversation-selection-target');
			const anchored = c.classList.contains('ai-chat-folder-anchor');
			const active = c.closest('div[data-app-shell-active-page="true"]') != null;
			logDebug(this.platformId, `    #${i} selectionTarget=${id} anchored=${anchored} active=${active} ${describeNode(c)}`);
		});

		const anchors = Array.from(document.querySelectorAll<HTMLElement>('.ai-chat-folder-anchor'));
		logDebug(this.platformId, `  ${anchors.length} .ai-chat-folder-anchor node(s)`);
		anchors.forEach(a => logDebug(this.platformId, `    ${describeNode(a)}`));

		const activeContainer = containers.find(c => c.closest('div[data-app-shell-active-page="true"]'));
		if (activeContainer) {
			const users = activeContainer.querySelectorAll(this.transcriptTurnSelector!).length;
			const assistants = activeContainer.querySelectorAll(this.transcriptResponseSelector!).length;
			logDebug(this.platformId, `  active container: userTurns=${users} assistantTurns=${assistants}`);
			this.logDomTree('active conversation container', activeContainer, 6);
		} else {
			logDebug(this.platformId, '  no active conversation container found to outline');
		}
	}

	/**
	 * Adds .ai-chat-folder-anchor on the active conversation container.
	 * CSS folds all but the last turn via :not(:last-child). The last
	 * assistant response is also collapsed directly so the user sees
	 * immediate feedback even on long final replies.
	 * Clears stale anchors from cached (non-active) containers first.
	 */
	public override collapseOldChats(): void {
		this.logTranscriptDiagnostics();
		document.querySelectorAll('.ai-chat-folder-anchor')
			.forEach(el => el.classList.remove('ai-chat-folder-anchor'));

		const chatId = window.location.pathname.split('/').pop();
		if (!chatId) return;

		const selector = `div[data-app-shell-active-page="true"] div[data-chatgpt-conversation-selection-target="${chatId}"]`;
		const container = document.querySelector(selector);
		if (!container) return;

		container.classList.add('ai-chat-folder-anchor');

		const assistants = container.querySelectorAll(this.transcriptResponseSelector!);
		const lastAssistant = assistants[assistants.length - 1];
		if (lastAssistant) {
			lastAssistant.classList.add('ai-chat-folder-collapsed');
		}
	}

    protected createMenuItem(trigger?: HTMLElement, attempt = 0): void {

		// ChatGPT renders the row action menu in a Radix portal outside the chat row,
		// so it must be resolved from the document. See resolveMenuContainer.
		const row = trigger?.closest<HTMLElement>(this.chatWrapperSelector) ?? null;
		const menuContainer = this.resolveMenuContainer(row, trigger);
		const existing = menuContainer?.querySelector('.aichat-folder-menu-item') ?? null;
		const originalItem = menuContainer?.querySelector('[role="menuitem"]') ?? null;

		if (existing) return;

		if (!menuContainer || !originalItem) {
			// Radix mounts the portal (and its items) a tick after the trigger click,
			// so a miss on the first pass is normal. Retry briefly, but stop once the
			// row is gone so a menu that already closed never gets a late injection.
			if (attempt < 4 && trigger?.isConnected) {
				window.setTimeout(() => this.createMenuItem(trigger, attempt + 1), 150);
				return;
			}
			if (trigger?.isConnected) this.logMenuDiagnostics();
			return;
		}

        // Find an existing menu item to clone its classes for consistent styling
        const button = document.createElement('div');
        // Copy original classes to inherit ChatGPT's dark/light mode styles
        button.className = originalItem.className + ' aichat-folder-menu-item';
        button.setAttribute('role', 'menuitem');
        button.style.cursor = 'pointer';
        button.innerHTML = `
			<div data-menu-row-content="true" class="flex w-full items-center gap-[var(--spacing-menu-item-content,calc(var(--spacing)*1.5))]">
				<span class="min-w-0 flex-1 truncate">
					<span class="flex w-full items-center gap-1.5">
						<span class="leadingIcon-nJYd0H">${ICONS.GPT_MENU_ADD_FOLDER}</span>
						<span class="truncate">Add to Folder</span>
					</span>
				</span>
				<svg data-rtl-flip="" aria-hidden="true" class="Icon-X4VkKC text-tertiary" focusable="false" height="16" viewBox="0 0 16 16" width="16" xmlns="http://www.w3.org/2000/svg"><use href="/cdn/assets/icons-fac34c1b33b86f8f.svg#chevron-right-md-light-16" fill="currentColor"></use></svg>
			</div>
        `;

        // Inject before the "Delete" item if possible, which is usually last
        menuContainer.appendChild(button);
		this.currentMenuContainer = menuContainer;

		// Some rows (e.g. chats inside a project) mount extra native items AFTER
		// our injection, which pushes our item upward. Keep it pinned to the end
		// for as long as it stays connected. Our own cascade menu is excluded
		// from the comparison, otherwise it would look like we are never last
		// and the observer would append on every mutation.
		const pinLast = new MutationObserver(() => {
			if (!button.isConnected) {
				pinLast.disconnect();
				return;
			}
			const lastNative = Array.from(menuContainer.children)
				.filter((el) => !el.classList.contains('aichat-cascade-menu'))
				.pop();
			if (lastNative !== button) {
				menuContainer.appendChild(button);
			}
		});
		pinLast.observe(menuContainer, { childList: true });

		button.addEventListener('mouseenter', async () => {

			button.setAttribute('data-state', 'open');
			
			this.clearCloseTimer();

			// Resolve the container from the hovered item rather than trusting the
			// field assigned above. Our item survives menu close/reopen (ChatGPT
			// pre-renders a menu per row and keeps it mounted), so on a second visit
			// to a row createMenuItem() returns early and never refreshes the field.
			// It would still point at the last *other* row we injected into, and the
			// cascade would be appended into that hidden menu instead of this one.
			this.currentMenuContainer =
				button.closest<HTMLElement>(this.nativeMenuSelector) ?? menuContainer;

			const rect = button.getBoundingClientRect();
			const folders = await FolderManager.getFolders();
			this.showLevelMenu({ left: rect.left, right: rect.right, top: rect.top }, folders);
		});

		button.addEventListener('mouseleave', () => {
			button.removeAttribute('data-state');
			this.startCloseTimer();
		});		
    }

	protected override insertCascadeMenu(menu: HTMLElement): void {
		const level = parseInt(menu.className.match(/level-(\d+)/)?.[1] || '0');

		// Level 0 must NOT be appended inside div[role="menu"]: Radix lays that
		// container out as a flex column and its popper wrapper is transformed, so
		// a fixed child is rendered as yet another row of ChatGPT's own menu.
		// Mount it beside the popper instead: same stacking context, no menu flow.
		if (level === 0) {
			const wrapper = this.currentMenuContainer?.closest<HTMLElement>(
				'[data-radix-popper-content-wrapper]'
			);
			this.cascadeHost = wrapper?.parentElement ?? document.body;
			this.cascadeHost.appendChild(menu);
			return;
		}

		const parentLevel = this.cascadeHost?.querySelector<HTMLElement>(
			`.aichat-cascade-menu.level-${level - 1}`
		) ?? null;
		if (parentLevel) {
			parentLevel.appendChild(menu);
			return;
		}

		(this.cascadeHost ?? document.body).appendChild(menu);
	}

	/**
	 * Resolves the native menu container that hosts our injected entry.
	 * Order: row-scoped (legacy inline layout) -> aria-controls of the trigger
	 * -> any visible menu anywhere in the document (Radix portal). Returns null
	 * when nothing is mounted yet, so the caller can retry.
	 * @protected
	 * @param {HTMLElement | null} row - The chat row owning the trigger.
	 * @param {HTMLElement} [trigger] - The clicked menu trigger button.
	 * @returns {HTMLElement | null} The container, or null when not mounted.
	 */
	private resolveMenuContainer(row: HTMLElement | null, trigger?: HTMLElement): HTMLElement | null {
		const isUsable = (el: HTMLElement | null): el is HTMLElement =>
			!!el && el.isConnected && el.getClientRects().length > 0;

		const inlineMenu = row?.querySelector<HTMLElement>(this.nativeMenuSelector) ?? null;
		if (isUsable(inlineMenu)) {
			this.lastMenuSource = 'row';
			return inlineMenu;
		}

		const controlsId = trigger?.getAttribute('aria-controls') ?? null;
		const controlledMenu = controlsId ? document.getElementById(controlsId) : null;
		if (isUsable(controlledMenu)) {
			this.lastMenuSource = 'aria-controls';
			return controlledMenu;
		}

		const globalMenus = Array.from(document.querySelectorAll<HTMLElement>(this.nativeMenuSelector));
		const globalMenu = globalMenus.find((el) => isUsable(el)) ?? null;
		if (globalMenu) {
			this.lastMenuSource = 'global';
			return globalMenu;
		}

		this.lastMenuSource = 'none';
		return null;
	}

	/**
	 * Dumps what the page actually rendered for the just-opened menu when the
	 * retry chain gave up, so a stale `nativeMenuSelector` (ChatGPT DOM redesign) can
	 * be re-keyed from the log instead of guessed.
	 * @private
	 */
	private logMenuDiagnostics(): void {
		logDebug(this.platformId, `menu diagnostics — nativeMenuSelector "${this.nativeMenuSelector}" never yielded a usable container + [role="menuitem"]`);

		this.logSelectorProbe('probe', [
			'[role="menu"]',
			'[role="menuitem"]',
			'[role="dialog"]',
			'[data-radix-popper-content-wrapper]',
			'[class*="menu"]',
		], describeNode, 5);

		this.logLastOpenMenu();
	}

	/**
	 * ChatGPT's menu lives in a Radix popper whose wrapper is translated, so
	 * "position: fixed" resolves against that wrapper instead of the viewport.
	 * Measure where the cascade lands at (0, 0) and offset the requested
	 * viewport coordinates by that measured origin.
	 * @protected
	 * @override
	 * @param {HTMLElement} menu - The cascade level container to position.
	 * @param {number} x - Desired viewport-space left coordinate.
	 * @param {number} y - Desired viewport-space top coordinate.
	 */
	protected override placeCascadeMenu(menu: HTMLElement, x: number, y: number): void {
		menu.style.left = '0px';
		menu.style.top = '0px';
		const origin = menu.getBoundingClientRect();
		menu.style.left = `${Math.round(x - origin.left)}px`;
		menu.style.top = `${Math.round(y - origin.top)}px`;
	}

    getChatInfo() {

		if (this.currentTargetChat) {
            return {
                id: this.currentTargetChat.id,
                title: this.currentTargetChat.title,
                url: this.resolveChatUrl(this.currentTargetChat.id)
            };
        }

        // ChatGPT encodes conversation ID in the URL: /c/uuid
        const pathParts = window.location.pathname.split('/');
        const chatId = pathParts[pathParts.length - 1];
        
        // ChatGPT's sidebar active item title
        const activeChatEl = document.querySelector('#app-shell-sidebar a[aria-current="page"] span');
        const titleText = activeChatEl?.textContent || document.title;

        return {
            id: chatId || Date.now().toString(),
            title: titleText.trim(),
            url: window.location.href
        };
    }

	/**
     * Resolves raw identifier strings back into functional navigation paths.
     * USING RELATIVE PATHS: This is crucial for history.pushState to avoid cross-origin reload blocks.
     */
    resolveChatUrl(chatId: string): string {
        return `https://chatgpt.com/c/${chatId}`;
    }

	async getAccountKey(): Promise<string | null> {
		if (this.accountKey) {
			return this.accountKey;
		}

		const script = document.getElementById("client-bootstrap");

		if (!script) {
			return null;
		}

		try {
			const data = JSON.parse(script.textContent ?? "");

			this.accountKey =
				data?.session?.account?.id ??
				data?.session?.user?.id ??
				data?.session?.user?.email ??
				null;

			return this.accountKey;
		} catch (e) {
			logWarn(this.platformId, 'Parse client-bootstrap failed.', e);
			return null;
		}
	}

}