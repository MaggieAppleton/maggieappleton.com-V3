const TAKEOVER_KEY = "local-writing-editor:takeover:";

/**
 * One writable editor per document per origin. The first tab holds a Web Lock;
 * later tabs are read-only until they take over. A takeover asks the holder to
 * save (or keep a verified browser copy) before it lets go, so no tab ever
 * writes over another's unsaved text.
 *
 * States: owner, follower (another tab holds it), handing-off, released
 * (this tab gave it away), taking-over.
 */
export function createDocumentLock({ worktreeId, documentId, locks = globalThis.navigator?.locks,
	openChannel = (name) => new BroadcastChannel(name), storage = globalThis.sessionStorage,
	id = globalThis.crypto.randomUUID(), claimTimeout = 2000 } = {}) {
	const name = `local-writing-editor:${worktreeId}:${documentId}`;
	const listeners = new Set();
	let state = { mode: "claiming", error: null };
	let releaseHeld = null;
	let handoff = async () => ({ ok: true });
	let waiting = null;
	let channel = null;
	let disposed = false;

	function set(next) {
		state = { ...state, ...next };
		for (const listener of listeners) listener(state);
	}
	function post(message) { try { channel?.postMessage({ ...message, from: id }); } catch { /* Tab closing. */ } }
	function hold(lock, mode) {
		// A lock granted after dispose() goes straight back, so the next tab isn't kept waiting.
		if (!lock || disposed) return undefined;
		set({ mode, error: null });
		return new Promise((resolve) => { releaseHeld = resolve; });
	}

	async function onMessage({ data }) {
		if (data?.from === id) return;
		if (data?.type === "takeover" && state.mode === "owner") {
			set({ mode: "handing-off" });
			let result;
			try { result = await handoff(); } catch (failure) { result = { ok: false, reason: failure.message }; }
			if (!result?.ok) {
				set({ mode: "owner" });
				post({ type: "refused", to: data.from, reason: result?.reason ?? "The other tab couldn’t save its writing." });
				return;
			}
			set({ mode: "released", error: null });
			const release = releaseHeld;
			releaseHeld = null;
			release?.();
		} else if (data?.type === "refused" && data.to === id && state.mode === "taking-over") {
			waiting?.abort();
			waiting = null;
			set({ mode: "follower", error: data.reason });
		}
	}

	/** Resolves once this tab knows whether it may write. */
	async function start() {
		if (!locks) { set({ mode: "owner" }); return state; }
		try { channel = openChannel(name); channel.addEventListener("message", onMessage); } catch { channel = null; }
		let tookOver = false;
		try { tookOver = storage?.getItem(TAKEOVER_KEY + name) === "1"; storage?.removeItem(TAKEOVER_KEY + name); }
		catch { /* Session storage is a convenience here. */ }
		const granted = new Promise((resolve) => {
			const claim = (lock) => { resolve(Boolean(lock)); return hold(lock, "owner"); };
			if (tookOver) {
				// The tab that just handed off may still be unloading its lock.
				const signal = AbortSignal.timeout(claimTimeout);
				locks.request(name, { signal }, claim).catch(() => resolve(false));
			} else locks.request(name, { ifAvailable: true }, claim).catch(() => resolve(false));
		});
		if (!(await granted)) set({ mode: "follower" });
		return state;
	}

	/** Ask the holder to save and let go. `onAcquired` runs once this tab holds the lock. */
	function takeOver(onAcquired) {
		if (!locks || !["follower", "released"].includes(state.mode)) return;
		set({ mode: "taking-over", error: null });
		waiting = new AbortController();
		locks.request(name, { signal: waiting.signal }, (lock) => {
			waiting = null;
			try { storage?.setItem(TAKEOVER_KEY + name, "1"); } catch { /* See start(). */ }
			const held = hold(lock, "owner");
			onAcquired?.();
			return held;
		}).catch(() => {});
		post({ type: "takeover" });
	}

	return {
		start, takeOver,
		/** The owner's save-before-leaving step: resolve { ok: true } once the writing is safe. */
		setHandoff(fn) { handoff = fn; },
		subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
		get state() { return state; },
		dispose() {
			disposed = true;
			waiting?.abort();
			releaseHeld?.();
			releaseHeld = null;
			try { channel?.close(); } catch { /* Already closed. */ }
		},
	};
}
