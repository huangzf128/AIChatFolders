/**
 * @file Entry point for the AIChatFolders application.
 * Handles the application lifecycle, UI mounting, and adapter binding.
 */
import type { LeftSidebarAdapter } from './adapters/LeftSidebar';
import { logDebug } from './adapters/LeftSidebar';
import { RightSidebar } from './ui/RightSidebar';
import { FolderManager } from './models/FolderManager';
import { GeminiAdapter } from './adapters/GeminiAdapter';
import { ChatGPTAdapter } from './adapters/ChatGPTAdapter';
import { DeepSeekAdapter } from './adapters/DeepSeekAdapter';
import { ClaudeAdapter } from './adapters/ClaudeAdapter';


/**
 * Core initialization function that assembles the UI and activates the adapter.
 * Runs asynchronously to fetch remote or local folder configurations.
 */
async function initializeApp() {

    const adapter = getAdapter();
	if (!adapter) return;

	// Check whether the plugin is enabled for this target platform
	const domainSettings = await FolderManager.getDomainSettings(adapter.platformId);
	if (!domainSettings.enabled) {
		logDebug('lifecycle', `extension disabled for platform: ${adapter.platformId}`);
		return;
	}

	// Check user login status and get User ID
	const userId = await adapter.getAccountKey();
	if (!userId) {
		logDebug('lifecycle', 'user is not logged in; skipping initialization');
		return;
	}

	adapter.init();
	FolderManager.init(adapter);

    // Initialize UI
    const sidebar = new RightSidebar(adapter); 

    logDebug('lifecycle', 'app initialized');
}

/**
 * Detects the current host environment and returns the matching AI platform adapter.
 * @returns {LeftSidebarAdapter | null} The matching adapter instance, or null if unsupported.
 */
function getAdapter(): LeftSidebarAdapter | null {
    const host = window.location.hostname;

    if (host.includes('gemini.google.com')) {
        return new GeminiAdapter();

    } else if (host.includes('chatgpt.com') || host.includes('chat.openai.com')) {
        return new ChatGPTAdapter();

    } else if (host.includes('chat.deepseek.com')) {
        return new DeepSeekAdapter();

    } else if (host.includes('claude.ai')) {
        return new ClaudeAdapter();
    }

    return null;
}

// Execute the entry function
initializeApp().catch(err => {
    console.error('AIChatFolders initialization failed:', err);
});