const API_PATH = "/_editor/api/document";
const HISTORY_PATH = "/_editor/api/history";
const CHECKPOINT_PATH = "/_editor/api/checkpoint";
const REQUEST_TIMEOUT = 15_000;

async function boundedFetch(url, options) {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
	try {
		const response = await fetch(url, { ...options, signal: controller.signal });
		return { response, body: await response.text() };
	} finally { clearTimeout(timeout); }
}

/** Same-origin transport that renews the dev capability after a server restart. */
export function createDocumentTransport({ boot, onDisk, onReconnect }) {
	let token = boot.token;
	let renewing = null;
	let polling = false;
	let writeEpoch = 0;
	let interval;

	async function renewToken() {
		renewing ??= (async () => {
			const { response, body } = await boundedFetch("/_editor",
				{ cache: "no-store", credentials: "same-origin" });
			if (!response.ok) throw new Error("Writing session is unavailable");
			const html = new DOMParser().parseFromString(body, "text/html");
			const data = JSON.parse(html.getElementById("local-editor-bootstrap")?.textContent ?? "null");
			if (data?.origin !== location.origin || typeof data.token !== "string") {
				throw new Error("Writing session origin changed");
			}
			token = data.token;
		})().finally(() => { renewing = null; });
		return renewing;
	}

	async function request(method, payload, { path = API_PATH, query = "" } = {}) {
		const url = method === "GET"
			? `${path}?documentId=${encodeURIComponent(boot.documentId)}${query}` : path;
		async function send() {
			return boundedFetch(url, {
				method,
				cache: "no-store",
				credentials: "same-origin",
				headers: { "X-Local-Editor-Token": token,
					...(payload ? { "Content-Type": "application/json" } : {}) },
				...(payload ? { body: JSON.stringify(payload) } : {}),
			});
		}
		let { response, body } = await send();
		if (response.status === 403) {
			await renewToken();
			({ response, body } = await send());
		}
		let result;
		try { result = JSON.parse(body); }
		catch {
			// A restarting dev server can answer with an HTML error page. Without a
			// status this stays an unconfirmed save that retries on reconnect.
			throw new Error(`The dev server sent an unexpected response (${response.status})`);
		}
		if (!response.ok) throw Object.assign(new Error(result.error?.message ?? "Writing request failed"),
			result.error, { status: response.status });
		return result;
	}

	async function observeDisk() {
		if (polling) return;
		polling = true;
		const observedEpoch = writeEpoch;
		try {
			const current = await request("GET");
			// A GET begun before or during a PUT can report an older disk state
			// after that PUT is acknowledged. A fresh poll will inspect the disk.
			if (observedEpoch === writeEpoch) onDisk?.(current);
			onReconnect?.();
		} catch { /* A disconnected dev server must not replace the live buffer. */ }
		finally { polling = false; }
	}

	function startObserving() {
		if (interval) return;
		interval = setInterval(observeDisk, 2000);
		window.addEventListener("focus", observeDisk);
		window.addEventListener("online", observeDisk);
		document.addEventListener("visibilitychange", visible);
	}
	function visible() { if (document.visibilityState === "visible") void observeDisk(); }
	function stopObserving() {
		clearInterval(interval);
		interval = null;
		window.removeEventListener("focus", observeDisk);
		window.removeEventListener("online", observeDisk);
		document.removeEventListener("visibilitychange", visible);
	}

	async function save(payload) {
		writeEpoch++;
		try { return await request("PUT", payload); }
		finally { writeEpoch++; }
	}
	const history = {
		list: () => request("GET", undefined, { path: HISTORY_PATH }),
		read: (snapshotId) => request("GET", undefined,
			{ path: HISTORY_PATH, query: `&snapshotId=${encodeURIComponent(snapshotId)}` }),
		restore: (snapshotId) => request("POST", { documentId: boot.documentId, snapshotId }, { path: HISTORY_PATH }),
		/** Keep on-screen text in History before the page replaces it; skipped when already kept. */
		keep: (source, reason) => request("POST", { action: "keep", documentId: boot.documentId, source, reason },
			{ path: HISTORY_PATH }),
	};
	const checkpoint = (message) => request("POST", { documentId: boot.documentId, message }, { path: CHECKPOINT_PATH });
	/** Fire-and-forget save that may outlive the page; the browser backup covers a failure. */
	function saveOnLeave(payload) {
		try {
			void fetch(API_PATH, { method: "PUT", keepalive: true, cache: "no-store", credentials: "same-origin",
				headers: { "X-Local-Editor-Token": token, "Content-Type": "application/json" },
				body: JSON.stringify(payload) }).catch(() => {});
			return true;
		} catch { return false; }
	}
	return { read: () => request("GET"), save, history, checkpoint, saveOnLeave,
		observeDisk, startObserving, stopObserving };
}
