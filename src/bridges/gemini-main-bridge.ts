// src/bridges/gemini-main-bridge.ts
// Runs in the MAIN world (page's own JS context). Patching fetch / XHR only
// intercepts calls made from the SAME world — content scripts in the isolated
// world have their own copies, so patching them there would never see Gemini's
// own network calls. This mirrors claude-main-bridge.ts's reasoning for the
// same "world": "MAIN" requirement.

/**
 * GraphQL endpoint Gemini uses for conversation mutations.
 * Both rename and delete arrive here as a POST:
 *   rename  { "querySignature": "2/AK6l...", "variables": { "conversationId": "c_<id>", "title": "<new title>" } }
 *   delete  { "querySignature": "2/tdJ4...", "variables": { "request": { "conversationId": "c_<id>" } } }
 */
const GRAPHQL_EXECUTE_PATH = 'GEMINI_WEB_GRAPHQL/executeQuery';

/**
 * `querySignature` values Gemini's client sends for the two conversation
 * mutations.
 *
 * Both stay identical across every operation observed, while each operation
 * used a different conversation id, so they identify the query document rather
 * than the conversation. That makes the signature the single, uniform way to
 * tell these mutations apart — and, in particular, apart from other
 * conversation queries whose bodies carry the same conversation id.
 *
 * These are constants compiled into Gemini's frontend, so a future release may
 * rotate them. When that happens both mutations stop being recognised together
 * (they are detected through the same path), and the bridge logs the unknown
 * signature under 'executeQuery with an unknown querySignature' — which is what
 * to update here.
 */
const RENAME_QUERY_SIGNATURE = '2/AK6lUKXaLqlYDDOn9zA0qKcCFN+eXBsWI9SXBtcRr1o=';
const DELETE_QUERY_SIGNATURE = '2/tdJ4zFa8opZfTfpdLPEa9x9Vwqp+aFSZ7H8xsdLhj84=';

/** The conversation mutations the bridge synchronises. */
type ConversationMutation = 'rename' | 'delete';

/**
 * Diagnostic logging for this bridge.
 * Default: OFF, so a normal browsing session stays quiet. Turn it on at runtime
 * with `localStorage.setItem('aichatfolders:debug', '1')`, then reload.
 */
const BRIDGE_DEBUG: boolean = (() => {
	try {
		return localStorage.getItem('aichatfolders:debug') === '1';
	} catch {
		return false;
	}
})();

function bridgeDebug(tag: string, ...args: unknown[]): void {
	if (!BRIDGE_DEBUG) return;
	console.log(`[AIChatFolders:bridge:${tag}]`, ...args);
}

/** Native ids are prefixed with "c_"; sidebar links and stored chat ids are bare. */
function stripChatPrefix(rawId: string): string {
	return rawId.startsWith('c_') ? rawId.slice(2) : rawId;
}

/** Broadcasts a native chat change (delete, rename, ...) to the isolated world (GeminiAdapter). */
function notifyConversationChanged(
  chatId: string,
  type: 'delete' | 'rename',
  extra?: { newTitle?: string },
): void {
  bridgeDebug('notify', type, chatId, extra ?? '');
  window.dispatchEvent(new CustomEvent('aichatfolders:conversation-changed', { detail: { chatId, type, ...extra } }));
}

/**
 * Extracts a rename from the GraphQL `executeQuery` body.
 *
 * Body shape (confirmed via the network tab):
 *   { "querySignature": "2/AK6l...", "variables": { "conversationId": "c_<id>", "title": "<new title>" } }
 * Whether this body really is a rename is decided by its querySignature
 * (RENAME_QUERY_SIGNATURE), so this only reads the fields.
 */
function extractGraphqlRename(rawBody: string): { chatId: string; newTitle: string } | null {
	try {
		const payload = JSON.parse(rawBody);
		const vars = payload?.variables;
		const rawId = vars?.conversationId;
		const newTitle = vars?.title;
		if (typeof rawId === 'string' && rawId && typeof newTitle === 'string' && newTitle.trim()) {
			return { chatId: stripChatPrefix(rawId), newTitle };
		}
	} catch {
		// Not JSON (or not the shape above) — caller decides what to log.
	}
	return null;
}

/**
 * Extracts the deleted conversation id from a GraphQL `executeQuery` body.
 *
 * Body shape (confirmed via the network tab):
 *   { "querySignature": "2/tdJ4...", "variables": { "request": { "conversationId": "c_<id>" } } }
 * The id sits one level deeper than in the rename shape, and there is no
 * `title`. Whether this body really is a delete is decided by its
 * querySignature (DELETE_QUERY_SIGNATURE), not by the shape.
 */
function extractGraphqlDelete(rawBody: string): string | null {
	try {
		const payload = JSON.parse(rawBody);
		const request = payload?.variables?.request;
		if (!request || typeof request !== 'object') return null;
		const rawId = request.conversationId;
		if (typeof rawId !== 'string' || !rawId) return null;
		return stripChatPrefix(rawId);
	} catch {
		return null;
	}
}

/**
 * Reads an executeQuery response body without consuming the page's copy.
 * `clone()` must run before the page reads the body, so this is called
 * immediately after the request resolves.
 */
async function readResponseText(response: Response): Promise<string | null> {
	try {
		return await response.clone().text();
	} catch {
		return null;
	}
}

/** The parts of an executeQuery response that decide whether an operation succeeded. */
interface GraphqlResponseFacts {
	/** Every `data` object found in the payload. */
	data: Record<string, unknown>[];
	/** True when a non-empty GraphQL `errors` array is present. */
	hasErrors: boolean;
}

/**
 * Extracts the decision-relevant parts of an executeQuery response, or null
 * when the body cannot be read as JSON.
 *
 * The payload is an array of `{ "data": {...}, "path": [] }` entries, but the
 * walker is recursive so nested or differently wrapped shapes still yield their
 * `data` objects. Google's `)]}'` anti-JSON-hijacking prefix is stripped first.
 */
function inspectGraphqlResponse(rawText: string): GraphqlResponseFacts | null {
	const cleaned = rawText.replace(/^\)\]\}'[^\n]*\n?/, '').trim();
	if (!cleaned) return null;

	const facts: GraphqlResponseFacts = { data: [], hasErrors: false };
	const walk = (node: unknown): void => {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) {
			node.forEach(item => walk(item));
			return;
		}
		const record = node as Record<string, unknown>;
		if (record.data && typeof record.data === 'object') {
			facts.data.push(record.data as Record<string, unknown>);
		}
		const errors = record.errors;
		if (Array.isArray(errors) && errors.length > 0) facts.hasErrors = true;
		Object.values(record).forEach(value => walk(value));
	};

	try {
		walk(JSON.parse(cleaned));
	} catch {
		return null;
	}
	return facts;
}

/**
 * Decides whether an executeQuery response confirms the given mutation.
 *
 * Confirmed response bodies:
 *   rename  [{ "data": { "updateConversation": { "clientConversation": { "conversationId": "c_<id>", "title": "<new title>", ... } } } }]
 *   delete  [{ "data": { "deleteConversation": { "_isPresent": true } }, "path": [] }]
 *
 * Returns false on an explicit failure (GraphQL errors, or the confirmation
 * field being present but not successful), and null when the body carries no
 * usable evidence.
 */
function responseConfirmsMutation(rawText: string, mutation: ConversationMutation): boolean | null {
	const facts = inspectGraphqlResponse(rawText);
	if (!facts) return null;
	if (facts.hasErrors) return false;

	for (const data of facts.data) {
		if (mutation === 'rename') {
			const update = data.updateConversation;
			if (!update || typeof update !== 'object') continue;
			const client = (update as Record<string, unknown>).clientConversation;
			return !!client && typeof client === 'object';
		}
		const marker = data.deleteConversation;
		if (!marker || typeof marker !== 'object') continue;
		return (marker as Record<string, unknown>)._isPresent === true;
	}
	return null;
}

/**
 * The single path every conversation mutation goes through: the querySignature
 * decides what the request was, the response decides whether it happened.
 *
 * Only an explicit failure vetoes the broadcast. An unreadable response does
 * not, because the signature already established the operation and a missing
 * response is no evidence that it failed.
 *
 * The id comes from the request body, never from the response, so concurrent
 * calls cannot be mismatched.
 */
async function confirmMutation(
	mutation: ConversationMutation,
	chatId: string,
	newTitle: string | undefined,
	responseText: Promise<string | null>,
): Promise<void> {
	const text = await responseText;
	const verdict = text === null ? null : responseConfirmsMutation(text, mutation);

	if (verdict === false) {
		bridgeDebug('graphql', `${mutation} not broadcast (response reports failure)`, chatId);
		return;
	}
	bridgeDebug(
		'graphql',
		verdict === true
			? `${mutation} confirmed by response`
			: `${mutation} response unreadable; broadcasting on signature match`,
		chatId,
	);
	notifyConversationChanged(chatId, mutation, newTitle === undefined ? undefined : { newTitle });
}

/** True if the given URL is the GraphQL endpoint used for conversation mutations. */
function isGraphqlExecuteUrl(url: string): boolean {
  return url.includes(GRAPHQL_EXECUTE_PATH);
}

/**
 * Handles a GraphQL executeQuery call.
 *
 * Both mutations are recognised the same way, by their querySignature, and both
 * then go through confirmMutation() so a failed request never touches local
 * folder records:
 *   rename  RENAME_QUERY_SIGNATURE  → variables.conversationId + variables.title
 *   delete  DELETE_QUERY_SIGNATURE  → variables.request.conversationId
 *
 * Anything else carrying a conversation id is only logged, so a rotated
 * signature — which would stop both mutations being recognised — shows up in
 * the console instead of silently doing nothing.
 */
function handleGraphqlBody(url: string, bodyText: string, responseText: Promise<string | null>): void {
	let payload: any;
	try {
		payload = JSON.parse(bodyText);
	} catch {
		bridgeDebug('graphql', 'non-JSON body on executeQuery', bodyText.slice(0, 300));
		return;
	}

	const signature = payload?.querySignature;

	if (signature === RENAME_QUERY_SIGNATURE) {
		const renamed = extractGraphqlRename(bodyText);
		if (!renamed) {
			bridgeDebug('graphql', 'rename signature matched but conversationId/title missing', {
				url,
				variables: payload?.variables,
			});
			return;
		}
		bridgeDebug('graphql', 'rename detected (signature match)', renamed);
		confirmMutation('rename', renamed.chatId, renamed.newTitle, responseText)
			.catch(e => bridgeDebug('graphql', 'rename handler failed', e));
		return;
	}

	if (signature === DELETE_QUERY_SIGNATURE) {
		const deletedId = extractGraphqlDelete(bodyText);
		if (!deletedId) {
			bridgeDebug('graphql', 'delete signature matched but conversationId missing', {
				url,
				variables: payload?.variables,
			});
			return;
		}
		bridgeDebug('graphql', 'delete detected (signature match)', deletedId);
		confirmMutation('delete', deletedId, undefined, responseText)
			.catch(e => bridgeDebug('graphql', 'delete handler failed', e));
		return;
	}

	const vars = payload?.variables;
	if (vars && typeof vars === 'object') {
		const nested = vars.request;
		const carriesId = 'conversationId' in vars || (nested && typeof nested === 'object' && 'conversationId' in nested);
		if (carriesId) {
			bridgeDebug('graphql', 'executeQuery with an unknown querySignature', {
				url,
				querySignature: signature,
				variables: vars,
			});
		}
	}
}

// ─── Conversation mutation interception ─────────────────────────────────────
// Gemini may send these calls through either fetch or XHR depending on the
// frontend version. Both are patched — fetch as the primary path, XHR as
// belt-and-braces for alternative code paths.
function resolveRequestUrl(input: RequestInfo | URL): string {
	if (typeof input === 'string') return input;
	if (input instanceof Request) return input.url;
	return input.toString();
}

const originalFetch = window.fetch;
window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
	const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
	const url = resolveRequestUrl(input);

	let bodyText: string | null = null;
	if (method === 'POST' && isGraphqlExecuteUrl(url)) {
		if (typeof init?.body === 'string') {
			bodyText = init.body;
		} else if (input instanceof Request) {
			try {
				bodyText = await input.clone().text();
			} catch (e) {
				console.warn('[AIChatFolders] Failed to clone Gemini request body.', e);
			}
		}
	}

	const response = await originalFetch.call(this, input, init);
	if (method === 'POST' && response.ok && bodyText && isGraphqlExecuteUrl(url)) {
		handleGraphqlBody(url, bodyText, readResponseText(response));
	}
	return response;
};

const originalXhrOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (method: string, url: string | URL, ...rest: any[]) {
  (this as any).__aichatfolders_url = typeof url === 'string' ? url : url.toString();
  return originalXhrOpen.apply(this, [method, url, ...rest] as any);
};
const originalXhrSend = XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
  const url = (this as any).__aichatfolders_url as string | undefined;
  if (url && typeof body === 'string' && isGraphqlExecuteUrl(url)) {
    // handleGraphqlBody only broadcasts after checking the response, so a
    // failed mutation never touches local folder records.
    this.addEventListener('loadend', () => {
      if (this.status >= 200 && this.status < 300) {
        let responseText: string | null = null;
        try {
          responseText = this.responseText;
        } catch {
          // responseType other than ''/'text' exposes no responseText.
        }
        handleGraphqlBody(url, body, Promise.resolve(responseText));
      }
    });
  }
  return originalXhrSend.call(this, body as any);
};