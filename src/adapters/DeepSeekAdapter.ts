/**
 * @file DeepSeekAdapter.ts
 * @description Implementation for DeepSeek with native menu injection and SPA smooth navigation.
 */
import { LeftSidebarAdapter } from './LeftSidebar';
import { logDebug, logWarn, describeNode, isDebug } from '../utils/logger';
import { FolderManager } from '../models/FolderManager';
import { ICONS } from '../ui/icons';

export class DeepSeekAdapter extends LeftSidebarAdapter {
    platformId = 'deepseek';
    // Selector for DeepSeek's row-action dropdown menu container (the native
    // menu our "Add to Folder" entry is injected into) — not the chat list.
    nativeMenuSelector = '.ds-floating-position-wrapper .ds-dropdown-menu'; 
	protected override leftSideNavSelector = 'div.ds-scroll-area.ds-scroll-area--show-on-focus-within';
	protected override scrollContainerSelector = this.leftSideNavSelector;
	protected override chatWrapperSelector = 'a[href*="/a/chat/s/"]';
	protected override chatLinkSelector = 'a[href*="/a/chat/s/"]';
	// DeepSeek's dropdown is not exposed as [role="menu"], so the generic
	// popup snapshot has to be told what to look for. Kept deliberately broad
	// (dialog/listbox/popup/popper/overlay/floating/menu) so a menu that was
	// renamed away from "dropdown" is still captured by diagnostics.
	protected override popupSnapshotSelector = '.ds-dropdown-menu, .ds-floating-position-wrapper, [role="menu"], [role="dialog"], [role="listbox"], [class*="popup"], [class*="popper"], [class*="overlay"], [class*="floating"], [class*="menu"]';

	// Collapse AI Answers — see LeftSidebar.ts and collapse.ts for the shared
	// mechanics. Confirmed DOM shape (see logTranscriptDiagnostics output):
	//   div.ds-virtual-list (…--printable ds-scroll-area)   ← the message list
	//     div.ds-virtual-list-items > div.ds-virtual-list-visible-items
	//       div[data-virtual-list-item-key]                 ← one turn wrapper
	//         div.ds-message > div.ds-markdown              ← AI response content
	// The latest turn is stably the :last-child, so collapse.ts uses
	// `:not(:last-child)` and the anchor sits on the container — not a turn —
	// because the virtual list recycles off-screen turn nodes.
	protected override transcriptContainerSelector = 'div.ds-virtual-list';
	protected override transcriptTurnSelector = 'div[data-virtual-list-item-key]';
	protected override transcriptResponseSelector = 'div.ds-markdown';

	/** Chat id folding was last applied to; cleared (and the anchor dropped) on chat switch. */
	private collapseChatId: string | null = null;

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

	protected createMenuItem(trigger?: HTMLElement, attempt = 0): void {
        const menuContainer = document.querySelector(this.nativeMenuSelector);
        if (!menuContainer) {
			// DeepSeek mounts the dropdown asynchronously: the empty
			// `.ds-floating-position-wrapper` shell appears first and its
			// `.ds-dropdown-menu` content is filled in a beat later, so a miss
			// on the first (50ms) pass is normal. Retry briefly before giving up.
			if (attempt < 6) {
				window.setTimeout(() => this.createMenuItem(trigger, attempt + 1), 150);
				return;
			}
			this.logMenuDiagnostics();
			return;
		}
        if (menuContainer.querySelector('.aichat-folder-menu-item')) return;

        const button = document.createElement('div');
        button.className = 'aichat-folder-menu-item ds-dropdown-menu-option ds-dropdown-menu-option--none';
		button.setAttribute('role', 'menu');
        button.innerHTML = `
			<div class="ds-dropdown-menu-option__icon">${ICONS.GPT_MENU_ADD_FOLDER}</div>
            <div class="ds-dropdown-menu-option__label">Add to Folder</div>
            <span style="font-size: 10px; opacity: 0.5; margin-left: 4px;">▶</span>
        `;
        
        menuContainer.appendChild(button);

        button.addEventListener('mouseenter', async () => {
            this.clearCloseTimer();
            const rect = button.getBoundingClientRect();
            const folders = await FolderManager.getFolders();
            this.showLevelMenu({ left: rect.left, right: rect.right, top: rect.top }, folders);
        });

        button.addEventListener('mouseleave', () => this.startCloseTimer());	
	}

	/**
	 * Dumps what the page actually rendered for the just-opened dropdown when
	 * `nativeMenuSelector` missed, so a stale selector (DeepSeek DOM redesign) can be
	 * re-keyed from the log instead of guessed.
	 * @private
	 */
	private logMenuDiagnostics(): void {
		logDebug(this.platformId, `menu diagnostics — nativeMenuSelector "${this.nativeMenuSelector}" matched nothing`);

		this.logSelectorProbe('probe', [
			'.ds-dropdown-menu',
			'[role="menu"]',
			'[role="menuitem"]',
			'.ds-floating-position-wrapper',
			'[class*="dropdown"]',
			'[class*="popup"]',
			'[class*="popper"]',
			'[class*="floating"]',
			'[class*="overlay"]',
			'[class*="menu"]',
			'[role="dialog"]',
			'[role="listbox"]',
		], describeNode, 5);

		this.logLastOpenMenu(this.popupSnapshotSelector);

		// The probe above runs at ~50ms, before an asynchronously-mounted menu
		// (Claude-style popup) may exist. Take a later snapshot so a late-mounted
		// menu is still captured and can be re-keyed.
		this.scheduleMenuSnapshot(500);
	}

	/**
	 * DeepSeek recycles off-screen turn nodes, so the shared base
	 * implementation (which places the anchor on the last turn) would lose the
	 * marker the moment the virtual list reuses that node. Instead the anchor
	 * is placed on the message-list container (`div.ds-virtual-list`); the
	 * CSS then folds every turn except the `:last-child` purely via
	 * `:not(:last-child)`, so turns loaded later are covered with no JS rescan.
	 * The latest AI reply is also folded directly for immediate feedback.
	 * @public
	 * @override
	 */
	public override collapseOldChats(): void {
		// Drop stale anchors from any other (cached) conversation first.
		document.querySelectorAll('.ai-chat-folder-anchor')
			.forEach(el => el.classList.remove('ai-chat-folder-anchor'));

		const chatId = window.location.pathname.split('/').pop();
		if (!chatId) return;

		const container = document.querySelector<HTMLElement>(this.transcriptContainerSelector!);
		if (!container) return;

		container.classList.add('ai-chat-folder-anchor');
		this.collapseChatId = chatId;

		const responses = container.querySelectorAll<HTMLElement>(this.transcriptResponseSelector!);
		const lastResponse = responses[responses.length - 1];
		if (lastResponse) {
			lastResponse.classList.add('ai-chat-folder-collapsed');
		}
	}

	/**
	 * DeepSeek rebuilds the whole virtual-list container on chat switch, so the
	 * CSS rules reset themselves. This listener only clears the anchor/cache
	 * marker so a click on "Fold AI replies" starts from a clean slate.
	 * @private
	 */
	private initConversationChangeListener(): void {
		window.addEventListener('aichatfolders:conversation-changed', () => {
			this.collapseChatId = null;
			document.querySelectorAll('.ai-chat-folder-anchor')
				.forEach(el => el.classList.remove('ai-chat-folder-anchor'));
		});
	}

	/**
	 * Dumps the DeepSeek conversation shape when "Fold AI replies" is clicked.
	 * DeepSeek's message markup now uses hashed CSS-module class names (e.g.
	 * `_6d215eb`), so the old `ds-markdown`/`ds-virtual-list` probes all read 0.
	 * The only stable hooks left are the `ds-scroll-area` primitives — two divs
	 * (sidebar + chat message list) plus the input textarea. Outlines the chat
	 * list's subtree so the turn wrapper and the sibling order (i.e. whether the
	 * latest turn is a stable `:last-child`) can be read off the log directly.
	 * @private
	 */
	private logTranscriptDiagnostics(): void {
		if (!isDebug()) return;
		logDebug(this.platformId, 'collapse: DeepSeek transcript selectors are unset — dumping conversation shape');

		// DeepSeek nests its scroll areas: the sidebar is two nested
		// `div.ds-scroll-area` (outer frame + inner chat list), so the earlier
		// "second scroll area = chat list" heuristic landed on the inner sidebar
		// instead of the conversation. Dump every `div.ds-scroll-area`, tagging
		// each with its chat-link count — the conversation message list is the
		// one with zero chat links, and it gets the deep outline.
		const scrollAreas = Array.from(document.querySelectorAll<HTMLElement>('div.ds-scroll-area'));
		logDebug(this.platformId, `  ${scrollAreas.length} div.ds-scroll-area node(s)`);

		scrollAreas.forEach((area, i) => {
			const chatLinks = area.querySelectorAll('a[href*="/a/chat/s/"]').length;
			const isSidebar = chatLinks > 0;
			const label = isSidebar
				? `scroll-area #${i} (sidebar, chatLinks=${chatLinks})`
				: `scroll-area #${i} (non-sidebar, children=${area.children.length})`;
			this.logDomTree(label, area, isSidebar ? 2 : 5);
		});
	}

    /**
     * Extracts chat telemetry metadata from the active DeepSeek session.
     */
    getChatInfo(): { id: string; title: string; url: string } {

		if (this.currentTargetChat) {
            return {
                id: this.currentTargetChat.id,
                title: this.currentTargetChat.title,
                url: this.resolveChatUrl(this.currentTargetChat.id)
            };
        }

        // DeepSeek typically uses a unique chat ID path segment (e.g., /chat/[id] or similar)
        const pathParts = window.location.pathname.split('/');
        const chatId = pathParts[pathParts.length - 1] || '';
        
        const titleText = document.title;
        return {
            id: chatId || Date.now().toString(),
            title: titleText.trim(),
            url: window.location.href
        };
    }

    /**
     * Resolves raw chat identifiers into complete DeepSeek navigable URLs.
     */
    resolveChatUrl(chatId: string): string {
        return `https://chat.deepseek.com/a/chat/s/${chatId}`;
    }

	/**
	 * `leftSideNavSelector` matches both an outer wrapper and, nested inside it,
	 * an inner element sharing the same classes — only that inner element is
	 * actually scrollable, so it's looked up relative to `container`.
	 * @protected
	 * @override
	 */
	protected override resolveScrollContainer(container: HTMLElement | null): HTMLElement | null {
		return (container?.querySelector(this.leftSideNavSelector) as HTMLElement | null) ?? null;
	}

	/**
	 * Reads the DeepSeek session token from localStorage.
	 * Format: localStorage['userToken'] = '{"value":"<token>","__version":"0"}'
	 * @private
	 * @returns {string | null} The raw token string, or null if not found / malformed.
	 */
	private findAuthToken(): string | null {
		const raw = localStorage.getItem('userToken');
		if (!raw) return null;

		try {
			const parsed = JSON.parse(raw);
			return parsed?.value ?? null;
		} catch (e) {
			logWarn(this.platformId, 'Failed to parse DeepSeek userToken from localStorage.', e);
			return null;
		}
	}

	/**
	 * Polls localStorage for the auth token until it appears or the timeout is reached.
	 * This is necessary because content scripts can execute before the page's own
	 * login/init JS has finished writing the token into localStorage — especially
	 * right after a fresh login, where there's no DOM event we can hook into
	 * (localStorage writes within the same tab don't fire the `storage` event).
	 * @private
	 * @param {number} timeoutMs - Maximum total time to wait, in milliseconds.
	 * @param {number} intervalMs - Delay between each retry attempt, in milliseconds.
	 * @returns {Promise<string | null>} The resolved token, or null if it never appeared in time.
	 */
	private async waitForAuthToken(timeoutMs = 8000, intervalMs = 300): Promise<string | null> {
		const deadline = Date.now() + timeoutMs;

		while (Date.now() < deadline) {
			const token = this.findAuthToken();
			if (token) return token;
			await new Promise(resolve => setTimeout(resolve, intervalMs));
		}

		// One final check right at the deadline, just in case
		return this.findAuthToken();
	}

	/**
	 * Fetches the currently logged-in DeepSeek user's unique account ID.
	 * Requires both the session cookie AND the Bearer token from localStorage.
	 * @returns {Promise<string | null>}
	 */
	async getAccountKey(): Promise<string | null> {
		if (this.accountKey) return this.accountKey;

		// Wait (with polling) instead of failing immediately — the page's own
		// login/init script may not have written the token yet at this point.
		const token = await this.waitForAuthToken();
		if (!token) {
			logWarn(this.platformId, 'auth token not found after waiting.');
			return null;
		}

		try {
			const resp = await fetch('https://chat.deepseek.com/api/v0/users/current', {
				method: 'GET',
				credentials: 'include',
				headers: {
					'Authorization': `Bearer ${token}`
				}
			});

			if (!resp.ok) return null;

			const json = await resp.json();
			if (json.code === 0 && json.data?.biz_code === 0) {
				const userId: string | undefined = json.data?.biz_data?.id;
				if (userId) {
					this.accountKey = userId;
					return userId;
				}
			}
			return null;
		} catch (e) {
			logWarn(this.platformId, 'Failed to fetch user info.', e);
			return null;
		}
	}

}