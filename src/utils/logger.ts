/**
 * @file logger.ts
 * @description Shared diagnostic logging for every entry point of the extension
 * (content script, MAIN-world bridges, options page).
 *
 * The switch is a plain compile-time constant: flip `ISDEBUG` to `true`, rebuild,
 * reload the page, and every diagnostic line shows up. No localStorage, no
 * runtime toggle, no state to reset.
 *
 * Every line is prefixed `[AIChatFolders:<tag>]`, so the whole extension's
 * output can be filtered in DevTools with a single `AIChatFolders` substring.
 * Tag conventions:
 *   - adapters: the platform id ('claude', 'gemini', 'chatgpt', 'deepseek')
 *   - MAIN-world bridges: 'bridge:<area>' (e.g. 'bridge:graphql')
 *   - other modules: a module name ('lifecycle', 'options', 'settings')
 */

/** Master switch for all diagnostic output. Set to `true` and rebuild to debug. */
export const ISDEBUG = false;

const LOG_PREFIX = '[AIChatFolders';

/** Single gate every logging call goes through. */
export function isDebug(): boolean {
	return ISDEBUG;
}

/** Diagnostic output, printed only while `ISDEBUG` is on. */
export function logDebug(tag: string, ...args: unknown[]): void {
	if (!isDebug()) return;
	console.log(`${LOG_PREFIX}:${tag}]`, ...args);
}

/** Recoverable failure: always printed, so it can't disappear silently. */
export function logWarn(tag: string, ...args: unknown[]): void {
	console.warn(`${LOG_PREFIX}:${tag}]`, ...args);
}

/** Unrecoverable failure: always printed. */
export function logError(tag: string, ...args: unknown[]): void {
	console.error(`${LOG_PREFIX}:${tag}]`, ...args);
}

/**
 * Compact single-line description of a DOM node: tag#id.class[attrs].
 * Class list is truncated to the first 6 entries to keep Angular Material
 * class strings readable.
 */
export function describeEl(el: Element | null): string {
	if (!el) return 'null';
	const tag = el.tagName.toLowerCase();
	const id = el.id ? `#${el.id}` : '';
	const classes = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean);
	const classStr = classes.length
		? '.' + classes.slice(0, 6).join('.') + (classes.length > 6 ? `(+${classes.length - 6})` : '')
		: '';
	const attrs = ['role', 'aria-haspopup', 'aria-expanded', 'aria-controls', 'aria-label', 'data-test-id', 'data-testid']
		.map(name => {
			const value = el.getAttribute(name);
			if (!value) return '';
			return `${name}="${value.length > 40 ? value.slice(0, 40) + '…' : value}"`;
		})
		.filter(Boolean)
		.join(' ');
	return `${tag}${id}${classStr}${attrs ? ' ' + attrs : ''}`;
}