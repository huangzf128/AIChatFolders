/**
 * @file RightSidebar.ts
 * @description Orchestrates the folder tree UI panel, persistent user interaction state,
 * modal anchoring for editing forms, and event delegation for advanced drag-and-drop tree reordering.
 */
import { FolderManager } from '../models/FolderManager';
import { FolderEditor } from './FolderEditor';
import { ICONS, MARKER_ICONS } from './icons';
import { GlobalStyles } from '../ui/styles/index';
import type { FolderData, AccountSettings, DomainSettings, NativeChangeType } from '../models/Folder';
import { DEFAULT_ACCOUNT_SETTINGS, DEFAULT_DOMAIN_SETTINGS, DEFAULT_GLOBAL_SETTING, MARKER_TABLE, resolveColor } from '../models/Folder';
import { LeftSidebarAdapter } from '../adapters/LeftSidebar';
import { logDebug } from '../utils/logger';

// Class name applied to native sidebar rows that should be hidden
const NATIVE_HIDDEN_CLASS = 'aichat-native-hidden';

/**
 * Main presentation component responsible for rendering and handling interactions
 * on the right slide-out drawer panel inside the targeted AI platform interface.
 */
export class RightSidebar {
    private panel: HTMLElement | null = null;	// The root DOM reference containing the rendered folder framework drawer
    private dock: HTMLElement | null = null;	// The floating trigger handle injected globally into the document viewport edge
	private adapter: LeftSidebarAdapter | null; // Reference to the active site-specific adapter layer
	private AccountSettings: AccountSettings = DEFAULT_ACCOUNT_SETTINGS;
	private domainSettings: DomainSettings = DEFAULT_DOMAIN_SETTINGS;

	// Chat ids currently saved somewhere in the folder tree, used by the full-scan toggle
	private savedChatIds = new Set<string>();

	// Watches the whole document for DOM mutations, so lazily-loaded native
	// sidebar rows (initial hydration AND further items loaded on scroll)
	// get hidden/shown automatically, with no polling/timeout needed.
	private mutationObserver: MutationObserver | null = null;
	// Batches multiple mutation callbacks into a single DOM pass per animation frame.
	private applyScheduled = false;

	// Debounces bursts of chrome.storage.onChanged events that stem from a
	// SINGLE logical cloud-sync operation being split across multiple
	// physical acf_* keys (e.g. deleting a folder that contains chats
	// touches both acf_folders and acf_c_*, each firing its own onChanged
	// event). Only watchCloudSyncChanges() goes through this timer —
	// interactive callers (button clicks, saving a chat) keep calling
	// refresh() directly and unthrottled, since they need the render to
	// land immediately so follow-up DOM work (flashNode, showEditor, ...)
	// can rely on it.
	private cloudChangeRefreshTimer: number | null = null;

	// Chat id currently mid-"just added" glow animation, plus when that
	// animation is expected to finish (see reapplyPendingFlash()).
	private pendingFlashChatId: string | null = null;
	private pendingFlashDeadline = 0;
	// Matches `aichat-flash-highlight 1.5s ease-in-out 3` in styles/folder.ts.
	private static readonly FLASH_DURATION_MS = 1500 * 3;

	/**
     * Constructs the RightSidebar interface component.
     * @param {LeftSidebarAdapter | null} adapter - Platform operational binder link.
     */
    constructor(adapter: LeftSidebarAdapter | null) {
        this.adapter = adapter;
        this.init();
    }

	/**
     * Triggers sequential asynchronous boot sequences for core UI attachment routines.
     * @private
     * @returns {Promise<void>}
     */
    private async init(): Promise<void> {
        this.injectStyles();
        this.createDockTrigger();
        this.createPanel();
		this.bindDragEvents();

		this.AccountSettings = await FolderManager.getAccountSettings();
		this.domainSettings  = await FolderManager.getDomainSettings();
		this.watchDomainSettingsChanges();
		this.watchCloudSyncChanges();
		this.updateHideToggleUI();

        await this.refresh();
		await this.maybeShowDockHint();

		// Start watching BEFORE the manual pass below. Any mutation that happens
		// in between (e.g. the native sidebar still hydrating) is never missed —
		// it just triggers another apply pass through the observer callback.
		this.startObservingNativeSidebar();
		this.applyHideToAllRows(); // handle whatever native rows are already in the DOM right now		
    }

	/**
	 * Plays a one-time attention animation on the dock trigger for accounts
	 * that have never saved anything to a folder yet, so first-time users
	 * notice the edge tab instead of missing the extension entirely.
	 * Gated by a persisted per-account flag (`hasSeenDockHint`) — this only
	 * ever fires once per account, even if the user later empties out their
	 * folders again. Must run after `refresh()`, since it depends on the
	 * freshly-rebuilt `savedChatIds`.
	 * @private
	 */
	private async maybeShowDockHint(): Promise<void> {
		if (this.AccountSettings.hasSeenDockHint) return;

		if (this.savedChatIds.size > 0) {
			// Not actually a first-time user (e.g. imported data) — mark as
			// seen without animating, so this check doesn't keep re-running.
			this.AccountSettings = await FolderManager.updateAccountSettings({ hasSeenDockHint: true });
			return;
		}

		this.dock?.classList.add('aichat-dock-hint');
		this.dock?.addEventListener('animationend', () => {
			this.dock?.classList.remove('aichat-dock-hint');
		}, { once: true });

		this.AccountSettings = await FolderManager.updateAccountSettings({ hasSeenDockHint: true });
	}

/**
	 * Keeps the in-memory domainSettings cache in sync with the shared
	 * { td, snc } setting item, so toggles changed on the options page take
	 * effect immediately on already-open tabs, without a page refresh.
	 */
	private watchDomainSettingsChanges(): void {
		if (!this.adapter) return;
		const settingKey = FolderManager.getGlobalSettingStorageKey();
		const code = FolderManager.getPlatformCode(this.adapter.platformId);

		chrome.storage.onChanged.addListener((changes, areaName) => {
			if (areaName !== 'sync') return;
			const change = changes[settingKey];
			if (!change) return;

			const newSetting = { ...DEFAULT_GLOBAL_SETTING, ...(change.newValue || {}) };
			this.domainSettings = {
				enabled: code !== undefined ? newSetting.td.includes(code) : DEFAULT_DOMAIN_SETTINGS.enabled,
				syncNativeChanges: code !== undefined ? newSetting.snc.includes(code) : DEFAULT_DOMAIN_SETTINGS.syncNativeChanges,
			};
			logDebug('settings', 'domain settings updated live', this.domainSettings);
		});
	}

	/**
	 * Re-renders from whichever store is currently active whenever something
	 * relevant changes on chrome.storage.sync from elsewhere:
	 * - the global `cs` toggle flips (options page, this device or another) —
	 *   this tab immediately starts reading from the other store, exactly as
	 *   if the toggle had been flipped locally,
	 * - the shared folder tree (`acf_folders`) changes on another device,
	 * - this platform+account's own chat-ref chunks change on another
	 *   device (`acf_c_{code}_{userId}_*`),
	 * - this platform+account's own AccountSettings item (e.g. hideChat)
	 *   changes on another device (`acf_s_{code}_{userId}`).
	 * Local and cloud are two independent stores (see FolderManager) — this
	 * only ever re-reads and re-renders, it never merges anything.
	 *
	 * Every relevant key change is also checked against
	 * FolderManager.isOwnSyncEcho() before scheduling a refresh.
	 * chrome.storage.onChanged fires for this tab's own writes too, not just
	 * for genuine changes from another device/tab — without this check, an
	 * interactive action that already rendered synchronously (e.g.
	 * collapsing a folder) would render a second time a moment later, once
	 * its own write round-trips back through onChanged. This whole event is
	 * only an echo — and skipped entirely — if EVERY relevant key change in
	 * it matches something this tab just wrote itself.
	 */
	private watchCloudSyncChanges(): void {
		if (!this.adapter) return;
		const settingKey = FolderManager.getGlobalSettingStorageKey();
		const code = FolderManager.getPlatformCode(this.adapter.platformId);
		const userId = this.adapter.getResolvedAccountKey();
		const chatKeyPrefix = code !== undefined && userId
			? `acf_c_${code}_${userId.replace(/[^a-zA-Z0-9_-]/g, '_')}_`
			: null;
		const accountSettingsKey = userId
			? FolderManager.getAccountSettingsSyncKey(this.adapter.platformId, userId)
			: null;

		chrome.storage.onChanged.addListener((changes, areaName) => {
			if (areaName !== 'sync') return;

			const relevantKeys = Object.keys(changes).filter(k =>
				k === settingKey || k === 'acf_folders' || k === accountSettingsKey ||
				(chatKeyPrefix ? k.startsWith(chatKeyPrefix) : false)
			);
			if (relevantKeys.length === 0) return;

			const hasGenuineChange = relevantKeys.some(
				k => !FolderManager.isOwnSyncEcho(k, changes[k]!.newValue)
			);
			if (!hasGenuineChange) return;

			this.scheduleRefreshFromCloudChange();
		});
	}

	/**
	 * Debounced entry point for refreshes triggered by
	 * chrome.storage.onChanged (see cloudChangeRefreshTimer above). A single
	 * cloud-sync write (e.g. deleting a folder with chats in it) can touch
	 * several acf_* keys, each firing its own onChanged event in quick
	 * succession; without debouncing, each of those events would trigger
	 * its own full refresh() + render(), redundantly rebuilding the same
	 * final tree multiple times. Every call here resets the timer, so only
	 * the last event in a burst actually runs a refresh — once storage.sync
	 * has settled, not once per individual key change.
	 * @private
	 */
	private scheduleRefreshFromCloudChange(): void {
		if (this.cloudChangeRefreshTimer) window.clearTimeout(this.cloudChangeRefreshTimer);
		this.cloudChangeRefreshTimer = window.setTimeout(async () => {
			this.cloudChangeRefreshTimer = null;
			// AccountSettings isn't part of refresh()'s own re-read (it only
			// pulls folders), so pick it up explicitly here. refresh() runs
			// first since applyHideToAllRows() below depends on the
			// freshly-rebuilt savedChatIds it populates.
			this.AccountSettings = await FolderManager.getAccountSettings();
			await this.refresh();
			this.updateHideToggleUI();
			this.applyHideToAllRows();
		}, 500);
	}

	/**
     * Injects custom standalone utility styling rules into the current runtime document environment head.
     * @private
     */
    private injectStyles(): void {
        if (document.getElementById('aichat-styles')) return;
        const style = document.createElement('style');
        style.id = 'aichat-styles';
        style.textContent = GlobalStyles;
        document.head.appendChild(style);
    }

	/**
     * Instantiates and mounts the viewport edge trigger toggle latch to the root document body.
     * @private
     */
    private createDockTrigger(): void {
        this.dock = document.createElement('div');
        this.dock.className = 'aichat-dock-trigger';
		if (this.adapter) {
			this.dock.classList.add(`aichat-dock-${this.adapter.platformId.toLowerCase()}`);
		}		
        this.dock.onclick = () => this.toggle(true);
        document.body.appendChild(this.dock);
    }

	/**
	 * Starts observing the whole document for DOM mutations. Started once and
	 * kept alive for the panel's whole lifetime; the callback itself decides
	 * whether there's actually anything to do.
	 */
	private startObservingNativeSidebar(): void {
		if (this.mutationObserver) return;
		this.mutationObserver = new MutationObserver(() => {
			if (!this.AccountSettings.hideChat) return; // nothing to do while the feature is off
			this.scheduleApplyHideToAllRows();
		});
		this.mutationObserver.observe(document.body, { childList: true, subtree: true });
	}

	/** Coalesces bursts of mutation events (e.g. many rows appearing at once) into one DOM pass. */
	private scheduleApplyHideToAllRows(): void {
		if (this.applyScheduled) return;
		this.applyScheduled = true;
		requestAnimationFrame(() => {
			try {
				this.applyHideToAllRows();
			} finally {
				this.applyScheduled = false; // reset after the pass finishes (or throws), not before
			}
		});
	}

	/**
     * Assembles core structural markup skeletons representing the persistent management node tray.
     * @private
     */
    private createPanel(): void {
        this.panel = document.createElement('div');
        this.panel.className = 'aichat-panel';
		// Platform class drives the accent color (see layout.ts), same idea as the dock trigger
		if (this.adapter) {
			this.panel.classList.add(`aichat-panel-${this.adapter.platformId.toLowerCase()}`);
		}
		this.panel.innerHTML = `
			<div class="aichat-header">
				<h2 class="aichat-title">Chat Folder <a href="https://github.com/huangzf128/AIChatFolders/wiki" target="_blank" rel="noopener" class="aichat-help-link" title="Help & Documentation"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="7"/><text x="8" y="12" text-anchor="middle" font-size="10" font-weight="bold" fill="currentColor" stroke="none">?</text></svg></a></h2>
				<div style="display: flex; gap: 12px; align-items: center;">
					<div id="add-folder-root" class="aichat-header-btn" title="Add New Top-level Folder">
						${ICONS.ADD_FOLDER_HEADER}
					</div>
					<div id="aichat-close-btn" class="aichat-header-btn" title="Close">
						${ICONS.CLOSE}
					</div>
				</div>
			</div>
			<div class="aichat-body" id="aichat-body">
				<div id="aichat-folder-list"></div>
			</div>
			<div class="aichat-footer" id="aichat-footer">
				<div id="aichat-toggle-hide-btn" class="aichat-header-btn" title="Hide chats that are already in a folder from the native list">
					${ICONS.EYE}
					<span style="font-size: 12px; margin-left: 6px;">Hide chats</span>
				</div>
				<div id="aichat-collapse-answers-btn" class="aichat-header-btn" title="Fold AI replies for the current conversation only">
					${ICONS.COLLAPSE_ANSWERS}
					<span style="font-size: 12px; margin-left: 6px;">Fold AI replies</span>
				</div>
			</div>
		`;
        document.body.appendChild(this.panel);
        this.bindGlobalEvents();
    }

	/*
     * Controls the layout presence configuration parameters of both the drawer canvas and the toggle anchor.
     * @param {boolean} open - Target state flag indicating true for presenting the pane layout.
     */
    public toggle(open: boolean): void {
        if (!this.panel || !this.dock) return;
        this.panel.classList.toggle('is-open', open);
        this.dock.classList.toggle('is-hidden', open);
    }

	/**
     * Sets up event delegation traps on the root panel node structure to streamline operational interactivity.
     * Handles routing shortcuts, item collapsing persistence, form dispatchers, and record purging hooks.
     * @private
     */
    private bindGlobalEvents(): void {

        this.panel?.addEventListener('click', async (e) => {
            const target = e.target as HTMLElement;
            
			// Intercept chat link anchor navigation targets to handle SPA smooth client transitions safely
			const chatLink = target.closest('.aichat-chat-anchor') as HTMLAnchorElement | null;
			if (chatLink) {
                const chatId = chatLink.dataset.chatId;
                if (chatId) {
                    e.preventDefault();
                    const url = this.adapter?.resolveChatUrl(chatId);
                    await this.adapter?.smoothNavigate(chatId, url ?? chatLink.href);
                }
                return;
			}

			// Marker handling:
			// - clicking the badge before a title clears the marker
			// - clicking an option in the "+" picker sets/replaces the marker
			const markerBadge = target.closest('.aichat-marker-badge') as HTMLElement | null;
			const markerOption = target.closest('.aichat-marker-option') as HTMLElement | null;
			if (markerBadge || markerOption) {
				const el = (markerBadge ?? markerOption)!;
				const id = el.dataset.id!;
				const marker = markerBadge ? null : Number(el.dataset.marker);
				const updated = await FolderManager.setMarker(id, marker);
				this.render(updated);
				return;
			}

			// Parse toggle actions responsible for manipulating local folder visual expansions
			const folderIcon = target.closest('.toggle-folder') as HTMLElement;
			if (folderIcon) {
				const node = folderIcon.closest('.aichat-folder-node') as HTMLElement;
				if (node) {

					const subContainer = node.querySelector('.aichat-sub-container');
					if (!subContainer || subContainer.children.length === 0) return;

					const isCollapsed = node.classList.toggle('is-collapsed');
					const id = folderIcon.dataset.id;
					if (id) {
						const folders = await FolderManager.getFolders();
						const updateStatus = (list: FolderData[]): boolean => {
							for (const f of list) {
								if (f.id === id) {
									f.isCollapsed = isCollapsed;
									return true;
								}
								if (f.children && updateStatus(f.children)) return true;
							}
							return false;
						};
						updateStatus(folders);
						// Swap the icon in place immediately (doesn't need the
						// persisted result), instead of calling this.refresh() —
						// see updateFolderToggleIcon() for why a full re-render
						// here was causing a flicker on every toggle.
						this.updateFolderToggleIcon(node, isCollapsed);
						await FolderManager.saveFolders(folders);
					}
				}
				return;
			}

			// ✅ Click on folder card (but not on action buttons) to toggle expand/collapse
			const card = target.closest('.aichat-folder-card') as HTMLElement;
			if (card && !target.closest('.aichat-actions')) {
				const node = card.closest('.aichat-folder-node') as HTMLElement;
				if (node) {
					const subContainer = node.querySelector('.aichat-sub-container');
					if (subContainer && subContainer.children.length > 0) {
						// Toggle collapse state
						const isCollapsed = node.classList.toggle('is-collapsed');
						const id = card.dataset.id;
						if (id) {
							const folders = await FolderManager.getFolders();
							const updateStatus = (list: FolderData[]): boolean => {
								for (const f of list) {
									if (f.id === id) {
										f.isCollapsed = isCollapsed;
										return true;
									}
									if (f.children && updateStatus(f.children)) return true;
								}
								return false;
							};
							updateStatus(folders);
							this.updateFolderToggleIcon(node, isCollapsed);
							await FolderManager.saveFolders(folders);
						}
					}
					return;
				}
			}			

			if (target.closest('#aichat-close-btn')) {
				this.toggle(false);
				return;
			}

			if (target.closest('#aichat-collapse-answers-btn')) {
				// One-shot action: just moves the anchor. Individually
				// expanded/collapsed turns are left untouched — see
				// LeftSidebarAdapter.collapseOldChats().
				this.adapter?.collapseOldChats();
				return;
			}

            if (target.closest('#add-folder-root')) {
                this.showEditor(null);
            }

			const editBtn = target.closest('.edit-btn') as HTMLElement;
			if (editBtn) {
				const id = editBtn.dataset.id!;
				const folders = await FolderManager.getFolders();
				
				const folderToEdit = this.findFolderById(folders, id);
				
				if (folderToEdit) {
					this.showEditor(folderToEdit.parentId || null, folderToEdit);
				}
			}

			const addSub = target.closest('.add-sub-btn') as HTMLElement;
			if (addSub) {
				const folderId = addSub.dataset.id!;
				// The folder may be collapsed, which hides its children container via CSS.
				// Expand it first so the inline editor we're about to inject is actually visible.
				await FolderManager.expandFolder(folderId);
				await this.refresh();
				this.showEditor(folderId);
			}

			const delBtn = target.closest('.delete-btn') as HTMLElement;
			if (delBtn) {
				const id = delBtn.dataset.id!;
				const node = delBtn.closest('.aichat-folder-node') as HTMLElement;
				const isChatLeaf = node?.classList.contains('aichat-chat-leaf');
				// Pull the display name straight from the rendered card so the confirm
				// dialog can reference the actual item being deleted.
				const titleEl = node?.querySelector('.aichat-folder-title');
				const nodeName = (titleEl?.textContent || '').trim();
				if (isChatLeaf) {
					const parentNode = node.parentElement?.closest('.aichat-folder-node');
					const cardEl = parentNode?.querySelector('.aichat-folder-card');
					const parentId = cardEl instanceof HTMLElement ? cardEl.dataset.id : undefined;
					if (parentId && await this.showConfirmDialog(`Remove "${nodeName}" from the folder?\n(This will not delete your actual chat history)`)) {
						const updated = await FolderManager.deleteNode(id, parentId);
						this.render(updated);
						if (!this.chatExistsInTree(updated, id)) {
							this.savedChatIds.delete(id);
							if (this.AccountSettings.hideChat) this.showRowById(id); // truly gone — restore the native row
						}
					}
				} else {
					if (await this.showConfirmDialog(`Delete folder "${nodeName}" and all its sub-folders?\n(Chats inside will not be deleted from your actual chat history.)`)) {
						// Collect every chat id under this folder BEFORE deleting, so we know what to restore
						const folders = await FolderManager.getFolders();
						const target = this.findFolderById(folders, id);
						const chatIdsToRestore = target ? this.collectChatIds(target) : [];

						const updated = await FolderManager.deleteNode(id);
						this.render(updated);
						chatIdsToRestore.forEach(cid => {
							if (!this.chatExistsInTree(updated, cid)) {
								this.savedChatIds.delete(cid);
								if (this.AccountSettings.hideChat) this.showRowById(cid);
							}							
						}); // restore a batch of native rows
					}
				}
			}

			if (target.closest('#aichat-toggle-hide-btn')) {
				this.AccountSettings.hideChat = !this.AccountSettings.hideChat;
				await FolderManager.updateAccountSettings(this.AccountSettings);
				this.applyHideToAllRows(); // Full scan: loop every native row, decide hide/show
				this.updateHideToggleUI();
				return;
			}
        });

		// Add a safeguard to prevent duplicate event listener registration 
        // in case the content script is re-injected by the browser.
		if (!(window as any).__aichat_listener_attached) {
			window.addEventListener('aichat:save-to-folder', async (e: Event) => {
				const customEvent = e as CustomEvent<{ folderId: string; chatInfo: { id: string; title: string } }>;
				const { folderId, chatInfo } = customEvent.detail;

				if (!folderId || !chatInfo) return;

				// Save directly under current single platform logic
				await FolderManager.saveChatToFolder(folderId, chatInfo);
				this.toggle(true);
				await this.refresh();
				this.flashNode(chatInfo.id); 
				this.hideRowById(chatInfo.id); // NEW: hide this one native row (only if toggle is on)
			});

			window.addEventListener('aichat:native-change', async (e: Event) => {
				// Feature toggle: defaults to on, but users can disable it from settings
				// if they're ever worried about an incorrect automatic sync.
				if (!this.domainSettings.syncNativeChanges) return;
				const detail = (e as CustomEvent<{ chatId: string; type: NativeChangeType; newTitle?: string }>).detail;
				if (!detail?.chatId) return;

				switch (detail.type) {
					case 'delete': {
						const updated = await FolderManager.deleteNode(detail.chatId);
						this.render(updated);
						if (!this.chatExistsInTree(updated, detail.chatId)) {
							this.savedChatIds.delete(detail.chatId);
						}
						break;
					}
					case 'rename': {
						if (!detail.newTitle) break;
						const updated = await FolderManager.renameNode(detail.chatId, detail.newTitle);
						this.render(updated);
						break;
					}
				}
			});

			// Mark the listener as attached
            (window as any).__aichat_listener_attached = true;
		}
    }

	/**
     * Recursively traverses the tree schema layers to resolve a folder record matching a target key identifier.
     * @private
     * @param {FolderData[]} folders - Structured data set array containing active operational profiles.
     * @param {string} id - Explicit query lookup code key indicator.
     * @returns {FolderData | null} Resolution representation object pointer, or null if unlocatable.
     */
	private findFolderById(folders: FolderData[], id: string): FolderData | null {
		for (const folder of folders) {
			if (folder.id === id) return folder;
			if (folder.children && folder.children.length > 0) {
				const found = this.findFolderById(folder.children, id);
				if (found) return found;
			}
		}
		return null;
	}

	/**
     * Clears internal listing markers and triggers comprehensive re-injection sweeps into the structural UI container.
     * @param {FolderData[]} folders - Complete hierarchical folder configuration matrix.
     */
    public render(folders: FolderData[]): void {
        const list = document.getElementById('aichat-folder-list');
        if (!list) return;

        const rootFolders = folders.filter(f => !f.parentId);
        list.innerHTML = this.renderFolderTree(rootFolders, 0);
        // Re-apply any still-active "just added" glow to the freshly-created
        // DOM node — see reapplyPendingFlash() for why this is needed here.
        this.reapplyPendingFlash();
    }

	/**
	 * Swaps a folder node's expand/collapse icon (FOLDER_OPEN vs
	 * FOLDER_CLOSED) in place, instead of calling render() to rebuild the
	 * entire tree just to update one glyph. A full render() replaces
	 * #aichat-folder-list's innerHTML wholesale, destroying and recreating
	 * every DOM node — including whichever one is currently under the
	 * cursor — which resets hover-driven CSS transitions (the
	 * .aichat-actions button row fade-in, card hover background) and shows
	 * up as a visible flicker on every single collapse/expand, regardless
	 * of storage mode. Targeting just the one icon that actually changed
	 * avoids that entirely.
	 * @private
	 */
	private updateFolderToggleIcon(node: HTMLElement, isCollapsed: boolean): void {
		const iconEl = node.querySelector('.aichat-folder-icon.toggle-folder');
		if (iconEl) iconEl.innerHTML = isCollapsed ? ICONS.FOLDER_CLOSED : ICONS.FOLDER_OPEN;
	}

	/**
     * Mounts or modifies inline form editor instances under contextual node hierarchies.
     * Supports branching generation creation modes and inline detail corrections.
     * @private
     * @param {string | null} parentId - Tracking context indicator referencing the parent tree depth.
     * @param {FolderData} [existingData] - Pre-existing folder payload entity used to differentiate update actions.
     */
	private showEditor(parentId: string | null, existingData?: FolderData): void {
		let container: HTMLElement | null;
		let referenceNode: Node | null = null;

		if (existingData) {
			// Edit mode: locate the card reference DOM node block currently targeted for adjustments
			const card = this.panel?.querySelector(`.aichat-folder-card[data-id="${existingData.id}"]`);
			const node = card?.closest('.aichat-folder-node') as HTMLElement;
			container = node?.parentElement as HTMLElement;
			referenceNode = node; // We'll insert at the current node's position
		} else {
			// Creation mode: append template anchors based on explicit target structural containers
			container = parentId 
				? document.getElementById(`children-of-${parentId}`) 
				: document.getElementById('aichat-folder-list');
			referenceNode = container?.firstChild || null;
		}

		if (!container || container.querySelector('.aichat-edit-card')) return;

		const form = FolderEditor.render(
			() => this.refresh(),
			() => { 
				form.remove();
				if (existingData) {
					(referenceNode as HTMLElement).style.display = 'block';
				}
			},
			parentId,
			existingData
		);

		if (existingData && referenceNode) {
			(referenceNode as HTMLElement).style.display = 'none';
			container.insertBefore(form, referenceNode);
		} else {
			container.insertBefore(form, referenceNode);
		}

		const input = form.querySelector('#new-folder-name') as HTMLInputElement | null;
		if (input) {
			// Provide localized grace intervals allowing complete client rendering tasks to resolve focus
			setTimeout(() => {
				input.focus();
				input.select();
			}, 50);
		}		
	}

	/**
     * Pulls structural storage parameters from core configurations and pushes updates downstream to view frameworks.
     */
    public async refresh(): Promise<void> {
        const folders = await FolderManager.getFolders();
        this.render(folders);
		this.savedChatIds = this.collectAllChatIds(folders);
    }

	private collectAllChatIds(folders: FolderData[]): Set<string> {
		const ids = new Set<string>();
		const walk = (list: FolderData[]) => {
			for (const f of list) {
				if (f.isChat) ids.add(f.id);
				if (f.children?.length) walk(f.children);
			}
		};
		walk(folders);
		return ids;
	}

	/**
     * Configures extensive persistent Drag-and-Drop lifecycle bindings to oversee tree structure mutations.
     * Employs strict boundary guards preventing inverted tree circular reference faults.
     * @private
     */
	private bindDragEvents(): void {
		let draggedId: string | null = null;
		let lastPotentialNode: HTMLElement | null = null;
		let currentTargetNode: HTMLElement | null = null;
		let dragEnterTimer: number | null = null;
		// tracks whether the native 'drop' event already committed the move,
		// so the 'dragend' fallback below doesn't run twice.
		let dropHandled = false;

		// Cleans up all temporary CSS classes used for highlighting drop zones
		const clearStyles = () => {
			this.panel?.querySelectorAll('.has-drop-before').forEach(n => 
				n.classList.remove('has-drop-before'));
			this.panel?.querySelectorAll('.drop-inside').forEach(c => 
				c.classList.remove('drop-inside'));	
			this.panel?.querySelectorAll('[data-drop-pos]').forEach(n => {
					delete (n as HTMLElement).dataset.dropPos;
    			});				
		};

		// Standardizes operational drag parameter attributes on transition end sequences
		const finalizeDrag = () => {
			if (dragEnterTimer) window.clearTimeout(dragEnterTimer);
            clearStyles();
            document.querySelectorAll('.dragging').forEach(el => el.classList.remove('dragging'));

            draggedId = null;
            lastPotentialNode = null;
            currentTargetNode = null;
		};

		// This is a verbatim copy of the original inline 'drop' handler body,
		// extracted only so both the normal 'drop' path and the 'dragend'
		// fallback (for hosts like DeepSeek that swallow 'drop') can call the
		// exact same logic. Nothing about the logic itself has changed.
		const commitMove = async (targetNode: HTMLElement | null, movingId: string | null) => {
			if (!targetNode || !movingId) {
				finalizeDrag();
				return;
			}

			const card = targetNode.querySelector('.aichat-folder-card') as HTMLElement;
			const targetId = card?.dataset.id;
			const isInside = card?.classList.contains('drop-inside');
			const isAfter = targetNode.dataset.dropPos === 'after';

			const draggedNode = document.querySelector('.dragging')?.closest('.aichat-folder-node');
			const isDraggingChat = draggedNode?.classList.contains('aichat-chat-leaf');

			// Determine whether the target node is still inside aichat-folder-list
			// (i.e., has not been dragged out of the container).
			const isStillInsideContainer = targetNode.closest('#aichat-folder-list') !== null;

			// Tear down visual UI configurations before launching storage mutation routines
			finalizeDrag();

			if (targetId && movingId !== targetId) {
				let position: 'before' | 'inside' | 'after' = 'before';
				if (isInside) position = 'inside';
				else if (isAfter) position = 'after';

				// The chat record must not be dragged outside of aichat-folder-list
				// (i.e. it must not lose its parent folder).
				if (isDraggingChat && !isStillInsideContainer) {
					return;
				}

				// NEW: A chat record must never become a root-level (top-level) node —
				// it must always belong to some folder. Dropping it "before"/"after"
				// a root-level folder would set its parentId to null, orphaning it
				// outside any folder. Only block this when the drop would actually
				// land at root level; dropping "inside" a root folder is still fine.
				if (isDraggingChat && position !== 'inside') {
					const folders = await FolderManager.getFolders();
					const targetNodeData = this.findFolderById(folders, targetId);
					const targetIsRootLevel = !targetNodeData || !targetNodeData.parentId;
					if (targetIsRootLevel) {
						return;
					}
				}

				await FolderManager.reorder(movingId, targetId, position);

				window.requestAnimationFrame(() => {
					this.refresh();
				});
			}
		};

		// Start dragging the card
		this.panel?.addEventListener('dragstart', (e) => {
			const target = e.target as HTMLElement;
			const card = target.closest('.aichat-folder-card') as HTMLElement;
			if (!card) return;

			draggedId = card.dataset.id || null;
			dropHandled = false;
			card.classList.add('dragging');
			
			if (e.dataTransfer) {
				e.dataTransfer.effectAllowed = 'move';
				e.dataTransfer.setData('text/plain', draggedId || '');
			}
		});

		// Manage placeholder logic when entering a node
		this.panel?.addEventListener('dragenter', (e) => {

			const card = (e.target as HTMLElement).closest('.aichat-folder-card') as HTMLElement;
            if (!card) return;

            const node = card.closest('.aichat-folder-node') as HTMLElement;
            if (!node || node === lastPotentialNode) return;

            if (card.dataset.id === draggedId) return;

			const draggedNode = document.querySelector('.dragging')?.closest('.aichat-folder-node');

			// Defensive Rule: A parent folder structural segment cannot be dropped into itself or its own nested descendants
			if (draggedNode && node && draggedNode.contains(node)) {
				clearStyles();
				return;
			}

			// Optimization bypass: Skip updates if checking adjacent layout segments immediately following
			const draggedElement = document.querySelector('.dragging')?.closest('.aichat-folder-node');
			if (draggedElement && draggedElement.nextElementSibling === node) {
				clearStyles();
				lastPotentialNode = node;
				currentTargetNode = node;
				return;
			}

			lastPotentialNode = node;
			if (dragEnterTimer) window.clearTimeout(dragEnterTimer);

			// Debounce processing tracks to suppress visual layout flickering spikes during transition events
			dragEnterTimer = window.setTimeout(() => {
				if (lastPotentialNode === node) {
					clearStyles();
					node.classList.add('has-drop-before');
					currentTargetNode = node;
				}
				dragEnterTimer = null;
			}, 100);
		});

		this.panel?.addEventListener('dragover', (e) => {
			e.preventDefault();
			if (!currentTargetNode) return;

			// Terminal leaf nodes (chats) cannot act as containers for other folders/chats
			if (currentTargetNode.classList.contains('aichat-chat-leaf')) {
				return;
			}

			const card = currentTargetNode.querySelector('.aichat-folder-card') as HTMLElement;
			const rect = card.getBoundingClientRect();

			// Calculate the Y coordinate of the mouse relative to the card's top edge
			const relY = e.clientY - rect.top;
			const height = rect.height;

			// Determine drop placement based on cursor vertical position:
			// Top 20%    -> BEFORE target
            // Middle 60% -> INSIDE target
            // Bottom 20% -> AFTER target			
			const isInside = relY > height * 0.2 && relY < height * 0.8;
			const isAfter = relY >= height * 0.8;
			const isLast = !currentTargetNode.nextElementSibling;

			card.classList.toggle('drop-inside', isInside);

			if (isLast) {
				if (isAfter) {
					currentTargetNode.dataset.dropPos = 'after';
					currentTargetNode.classList.remove('has-drop-before');

				} else if (currentTargetNode.dataset.dropPos === 'after' && relY <= height * 0.2) {
					delete currentTargetNode.dataset.dropPos;
					currentTargetNode.classList.toggle('has-drop-before', relY <= height * 0.2);
				}
			}
		});

		this.panel?.addEventListener('drop', async (e) => {
			e.preventDefault();
			dropHandled = true;
			await commitMove(currentTargetNode, draggedId);
		});

		this.panel?.addEventListener('dragend', () => {
			// Fallback: on hosts like DeepSeek, the native 'drop' event never
			// reaches this.panel (confirmed via console logging), so 'drop' above
			// never runs. 'dragend' always fires regardless, so run the identical
			// commitMove logic here using the last known drag state.
			// No 'else' branch needed here — commitMove() already calls
			// finalizeDrag() internally on every path (both the early-return guard
			// and the normal success path), so when 'drop' already ran there's
			// nothing left to clean up.
			if (!dropHandled) {
				void commitMove(currentTargetNode, draggedId);
			}
		});
	}

	/**
	 * Briefly flashes the target card to draw the user's eye to something
	 * that was just added (e.g. a newly saved chat). Only kicks off the
	 * animation and remembers the target — reapplyPendingFlash() (called
	 * here and from every render() pass) does the actual DOM work, so the
	 * highlight survives a re-render landing mid-animation.
	 * @private
	 * @param {string} id - data-id of the target folder-card element.
	 */
	private flashNode(id: string): void {
		this.pendingFlashChatId = id;
		this.pendingFlashDeadline = performance.now() + RightSidebar.FLASH_DURATION_MS;

		// In case the panel content overflows, make sure the new item is
		// actually in view. Only done here (not from reapplyPendingFlash()),
		// so a re-render landing mid-animation doesn't repeatedly yank the
		// scroll position back to this card.
		const card = this.panel?.querySelector(`.aichat-folder-card[data-id="${id}"]`) as HTMLElement | null;
		card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

		this.reapplyPendingFlash();
	}

	/**
	 * (Re)starts the "just added" glow on whichever DOM node currently
	 * represents pendingFlashChatId, if the highlight window hasn't expired
	 * yet. Called both from flashNode() and at the end of every render()
	 * pass.
	 *
	 * A full render() replaces #aichat-folder-list's entire innerHTML,
	 * which destroys the exact DOM node flashNode() originally added the
	 * animation class to. Without this, ANY re-render landing mid-animation
	 * — a debounced cloud-sync refresh, or simply some other local action —
	 * silently cuts the glow short (it looks like a single flash that
	 * immediately vanishes, well before the animation's natural 3 pulses
	 * finish). Making the highlight resilient to a re-render, rather than
	 * trying to prevent or reorder the re-render itself, is the fix that
	 * actually holds regardless of what triggered that re-render.
	 * @private
	 */
	private reapplyPendingFlash(): void {
		if (!this.pendingFlashChatId) return;
		if (performance.now() > this.pendingFlashDeadline) {
			this.pendingFlashChatId = null;
			return;
		}
		const id = this.pendingFlashChatId;
		const card = this.panel?.querySelector(`.aichat-folder-card[data-id="${id}"]`) as HTMLElement | null;
		if (!card) return; // node no longer exists (e.g. deleted) — nothing to (re)flash

		// Force a reflow so re-adding the class restarts the animation
		// cleanly, even if this exact node was already flashing a moment ago.
		card.classList.remove('aichat-just-added');
		void card.offsetWidth;
		card.classList.add('aichat-just-added');
		card.addEventListener('animationend', () => {
			card.classList.remove('aichat-just-added');
			// Only clear the pending target if nothing re-armed it in the
			// meantime (e.g. a same-id flashNode() call while this one was
			// still playing).
			if (this.pendingFlashChatId === id) this.pendingFlashChatId = null;
		}, { once: true });
	}

	/**
     * Recursively parses tree node parameters down into validated HTML templates.
     * Dispatches proper layouts based on node behavior (abstract containers vs chat leaf markers).
     * @private
     * @param {FolderData[]} folders - Active nested segment structure array.
     * @param {number} level - Numeric matrix tracking current parsing recursion depth.
     * @returns {string} Compiled structural string markup template.
     */
	private renderFolderTree(folders: FolderData[], level: number): string {
		return folders.map(folder => {
			const hasChildren = folder.children && folder.children.length > 0;
			const isCollapsed = !!folder.isCollapsed;
			const collapseClass = isCollapsed ? 'is-collapsed' : '';

			// Render branch leaf instances representing mapped native chat history items
			if (folder.isChat) {
				const targetChatId = folder.id;
				const marker = folder.marker ?? 0;
				let dynamicUrl = '#';
				if (this.adapter) {
					dynamicUrl = this.adapter.resolveChatUrl(targetChatId);
				}

				// Badge shown before the title; clicking it removes the marker
				const markerBadge = marker && MARKER_ICONS[marker]
					? `<span class="aichat-marker-badge" data-id="${folder.id}" data-marker="${marker}" title="Remove marker">${MARKER_ICONS[marker]}</span>`
					: '';

				// Hover picker: one option per marker code
				const markerOptions = Object.keys(MARKER_ICONS).map(Number).map(code =>
					`<span class="aichat-marker-option" data-id="${folder.id}" data-marker="${code}" title="${MARKER_TABLE[code] ?? ''}">${MARKER_ICONS[code]}</span>`
				).join('');

				const markerAdd = `
					<div class="aichat-marker-wrap">
						<span class="aichat-marker-add" title="Add marker">${ICONS.PLUS}</span>
						<div class="aichat-marker-picker">${markerOptions}</div>
					</div>`;

				return `
				<div class="aichat-folder-node aichat-chat-leaf" data-id="${folder.id}">
					<div class="aichat-folder-card aichat-chat-card" data-id="${folder.id}" draggable="true">
						<div class="aichat-folder-header">
							<span class="aichat-folder-title">
								${markerBadge}
								<a href="${dynamicUrl}" class="aichat-chat-anchor" title="${folder.name}" target="_blank" data-chat-id="${targetChatId}">
									${folder.name}
								</a>
							</span>
							<div class="aichat-actions">
								${markerAdd}
								<span class="delete-btn" data-id="${folder.id}">${ICONS.TRASH}</span>
							</div>
						</div>
					</div>
				</div>
				`;
			}

			// Inside the folder rendering section
			const iconClass = hasChildren ? 'aichat-folder-icon colored toggle-folder' : 'aichat-folder-icon toggle-folder';
			const glowStyle = hasChildren ? `style="--glow-color: ${resolveColor(folder.color)};"` : '';
			const folderIcon = (isCollapsed || !hasChildren) ? ICONS.FOLDER_CLOSED : ICONS.FOLDER_OPEN;

			return `
			<div class="aichat-folder-node ${collapseClass}" style="--glow-color: ${resolveColor(folder.color)};">
				<div class="aichat-folder-card" data-id="${folder.id}" draggable="true"
					style="border-left: 4px solid ${resolveColor(folder.color)};">
					<div class="aichat-folder-header">
						<span class="aichat-folder-title">
							<span class="${iconClass}" data-id="${folder.id}" ${glowStyle}>
								${folderIcon}
							</span>
							<span>${folder.name}</span>
						</span>
						<div class="aichat-actions">
							<span class="edit-btn" data-id="${folder.id}">${ICONS.EDIT}</span>
							<span class="add-sub-btn" data-id="${folder.id}">${ICONS.PLUS}</span>
							<span class="delete-btn" data-id="${folder.id}">${ICONS.TRASH}</span>
						</div>
					</div>
				</div>
				<div class="aichat-sub-container" id="children-of-${folder.id}">
					${this.renderFolderTree(folder.children || [], level + 1)}
				</div>
			</div>
			`;


		}).join('');
	}

	/** Hides a single native sidebar row by chat id, only when the toggle is currently on. */
	private hideRowById(chatId: string): void {
		if (!this.AccountSettings.hideChat) return;
		const row = this.adapter?.getChatRowById(chatId);
		row?.classList.add(NATIVE_HIDDEN_CLASS);
	}

	/** Restores a single native sidebar row by chat id. Safe to call even if it wasn't hidden. */
	private showRowById(chatId: string): void {
		const row = this.adapter?.getChatRowById(chatId);
		row?.classList.remove(NATIVE_HIDDEN_CLASS);
	}

	/** Full scan: walks every currently rendered native row and hides/shows it based on current settings. */
	private applyHideToAllRows(): void {
		if (!this.adapter) return;
		this.adapter.getChatRows().forEach(({ chatId, row }) => {
			const shouldHide = this.AccountSettings.hideChat && this.savedChatIds.has(chatId);
			row.classList.toggle(NATIVE_HIDDEN_CLASS, shouldHide);
		});
	}

	/** Recursively collects every chat leaf id under a given folder node (including itself if it's a chat). */
	private collectChatIds(node: FolderData): string[] {
		const ids: string[] = [];
		const walk = (n: FolderData) => {
			if (n.isChat) ids.push(n.id);
			(n.children || []).forEach(walk);
		};
		walk(node);
		return ids;
	}

	/** Syncs the header button's visual "active" state with the current toggle value. */
	private updateHideToggleUI(): void {
		const btn = this.panel?.querySelector('#aichat-toggle-hide-btn');
		if (!btn) return;
		btn.classList.toggle('is-active', this.AccountSettings.hideChat);
		const icon = this.AccountSettings.hideChat ? ICONS.EYE_OFF : ICONS.EYE;
		const label = 'Hide chats';
		btn.innerHTML = `${icon}<span style="font-size: 12px; margin-left: 6px;">${label}</span>`;
		btn.setAttribute('title', this.AccountSettings.hideChat
			? 'Show all chats in the native sidebar'
			: 'Hide chats that are already in a folder from the native list');
	}

	/** Checks whether a given chat id still exists anywhere in the folder tree. */
	private chatExistsInTree(folders: FolderData[], chatId: string): boolean {
		for (const f of folders) {
			if (f.isChat && f.id === chatId) return true;
			if (f.children?.length && this.chatExistsInTree(f.children, chatId)) return true;
		}
		return false;
	}

	/**
	 * Renders a custom in-DOM confirmation modal and resolves once the user responds.
	 * `window.confirm()` is unreliable inside some embedded browsing contexts (e.g. Vivaldi's
	 * side panel), where the host silently suppresses native blocking dialogs instead of
	 * showing them — this replaces it entirely so the confirmation always renders.
	 * @private
	 * @param {string} message - The prompt text to display inside the modal body.
	 * @returns {Promise<boolean>} Resolves true if confirmed, false if cancelled/dismissed.
	 */
	private showConfirmDialog(message: string): Promise<boolean> {
		return new Promise((resolve) => {
			const overlay = document.createElement('div');
			overlay.className = 'aichat-confirm-overlay';

			const card = document.createElement('div');
			card.className = 'aichat-confirm-card';

			if (this.adapter) {
            	card.classList.add(`aichat-confirm-${this.adapter.platformId.toLowerCase()}`);
        	}

			const titleEl = document.createElement('div');
			titleEl.className = 'aichat-confirm-title';
			titleEl.textContent = 'AI Chat Folders';
			card.appendChild(titleEl);

			const messageEl = document.createElement('div');
			messageEl.className = 'aichat-confirm-message';
			// Use textContent (not innerHTML) so folder/chat names containing
			// HTML-special characters can never be interpreted as markup.
			messageEl.textContent = message;
			card.appendChild(messageEl);

			const btnGroup = document.createElement('div');
			btnGroup.className = 'aichat-btn-group';
			btnGroup.innerHTML = `
			<button class="aichat-btn btn-cancel">Cancel</button>
			<button class="aichat-btn btn-danger">Delete</button>
			`;
			card.appendChild(btnGroup);
			overlay.appendChild(card);
			document.body.appendChild(overlay);

			const cleanup = (result: boolean) => {
				document.removeEventListener('keydown', onKeydown);
				overlay.remove();
				resolve(result);
			};
			const onKeydown = (e: KeyboardEvent) => {
				if (e.key === 'Escape') cleanup(false);
			};
			document.addEventListener('keydown', onKeydown);
			// Clicking the dimmed backdrop (outside the card) cancels, mirroring native confirm's dismiss behavior
			overlay.addEventListener('click', (e) => {
				if (e.target === overlay) cleanup(false);
			});
			btnGroup.querySelector('.btn-cancel')?.addEventListener('click', () => cleanup(false));
			btnGroup.querySelector('.btn-danger')?.addEventListener('click', () => cleanup(true));
		});
	}
}