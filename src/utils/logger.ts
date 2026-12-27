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

/**
 * Diagnostic output, printed only while `ISDEBUG` is on.
 *
 * Note: the guard below only stops the printing. Arguments are evaluated by the
 * caller *before* this function is entered, so a call site that computes a
 * `describeEl()` / `dumpDomTree()` / `querySelectorAll()` result must wrap the
 * call in `if (isDebug())` itself, otherwise that work happens even when
 * debugging is off. Plain literals and already-existing references need no
 * call-site guard.
 */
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
			return `${name}="${value.length > 80 ? value.slice(0, 80) + '…' : value}"`;
		})
		.filter(Boolean)
		.join(' ');
	return `${tag}${id}${classStr}${attrs ? ' ' + attrs : ''}`;
}

/**
 * Attribute values are clipped to this length inside tree dumps. Generous on
 * purpose: an `aria-label` carries the row/menu label that identifies which
 * node is which, and Gemini prefixes the title with `「…」`, so clipping too
 * early cuts the only part that can be re-keyed against.
 */
const ATTR_CLIP = 80;

/**
 * Like `describeEl`, but keeps every attribute except `style`, so a renamed
 * `data-*` key (the usual symptom of a site redesign) is visible in the log
 * instead of being filtered out by the curated attribute list above.
 */
export function describeNode(el: Element | null): string {
	if (!el) return 'null';
	const tag = el.tagName.toLowerCase();
	const id = el.id ? `#${el.id}` : '';
	const classes = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean);
	const classStr = classes.length
		? '.' + classes.slice(0, 4).join('.') + (classes.length > 4 ? `(+${classes.length - 4})` : '')
		: '';
	const attrs = Array.from(el.attributes)
		.filter(a => a.name !== 'class' && a.name !== 'id' && a.name !== 'style')
		.map(a => `${a.name}="${a.value.length > ATTR_CLIP ? a.value.slice(0, ATTR_CLIP) + '…' : a.value}"`)
		.join(' ');
	return `${tag}${id}${classStr}${attrs ? ' ' + attrs : ''}`;
}

/**
 * Indented outline of `root` and its descendants, one string per node.
 * Leaf nodes carry a short text snippet so menu items are identifiable by
 * their label rather than by class names alone.
 */
export function dumpDomTree(root: Element, maxDepth = 4, maxChildren = 12): string[] {
	const lines: string[] = [];
	const walk = (el: Element, depth: number): void => {
		const kids = Array.from(el.children);
		let text = '';
		if (kids.length === 0) {
			const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
			if (t) text = ` "${t.length > 60 ? t.slice(0, 60) + '…' : t}"`;
		}
		const more = kids.length > maxChildren ? ` (+${kids.length - maxChildren} more children)` : '';
		lines.push(`${'  '.repeat(depth)}${describeNode(el)}${text}${more}`);
		if (depth >= maxDepth) return;
		kids.slice(0, maxChildren).forEach(k => walk(k, depth + 1));
	};
	walk(root, 0);
	return lines;
}

/**
 * The element itself plus its ancestors, deepest first, each annotated with
 * its child count. `children=N` is the useful bit: the correct row wrapper is
 * the shallowest ancestor that owns both the chat link and the menu trigger.
 */
export function describeAncestors(el: Element | null, maxDepth = 10): string[] {
	const lines: string[] = [];
	let cur: Element | null = el;
	for (let i = 0; cur && i <= maxDepth; i++, cur = cur.parentElement) {
		lines.push(`  up${i} ${describeNode(cur)} children=${cur.children.length}`);
	}
	return lines;
}