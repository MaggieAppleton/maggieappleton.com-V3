/** Export (and the browser recovery copy it writes) after this pause in typing. */
export const EXPORT_IDLE_MS = 1000;
/** Even while typing never pauses, export at least this often after the first unsaved keystroke. */
export const EXPORT_MAX_WAIT_MS = 2000;
/** How long an export may wait for an idle moment between keystrokes. */
export const EXPORT_IDLE_CALLBACK_TIMEOUT_MS = 300;

function defaultClock() {
	return {
		now: () => Date.now(),
		setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
		clearTimeout: (id) => globalThis.clearTimeout(id),
		requestIdle: globalThis.requestIdleCallback
			? (callback, timeout) => globalThis.requestIdleCallback(callback, { timeout })
			: (callback) => globalThis.setTimeout(callback, 0),
		cancelIdle: globalThis.cancelIdleCallback
			? (id) => globalThis.cancelIdleCallback(id)
			: (id) => globalThis.clearTimeout(id),
	};
}

/**
 * Debounce the full-document export so it never runs per keystroke, while
 * bounding how much writing can exist only in the editor: an export runs
 * within EXPORT_MAX_WAIT_MS (+ an idle slot) of the first unexported keystroke.
 */
export function createExportScheduler({ run, idleMs = EXPORT_IDLE_MS, maxWaitMs = EXPORT_MAX_WAIT_MS,
	idleTimeoutMs = EXPORT_IDLE_CALLBACK_TIMEOUT_MS, clock = defaultClock() }) {
	let pendingSince = null;
	let timer = null;
	let idle = null;
	function cancel() {
		if (timer !== null) clock.clearTimeout(timer);
		if (idle !== null) clock.cancelIdle(idle);
		timer = idle = null;
	}
	function runNow() {
		cancel();
		if (pendingSince === null) return;
		pendingSince = null;
		run();
	}
	function due() {
		timer = null;
		if (idle === null) idle = clock.requestIdle(() => { idle = null; runNow(); }, idleTimeoutMs);
	}
	return {
		/** A keystroke: the export is now owed. */
		touch() {
			const now = clock.now();
			pendingSince ??= now;
			if (idle !== null) return;
			if (timer !== null) clock.clearTimeout(timer);
			timer = clock.setTimeout(due, Math.max(0, Math.min(idleMs, pendingSince + maxWaitMs - now)));
		},
		/** Export now if one is owed (blur, hide, unload, Save). */
		flush: runNow,
		/** Forget an owed export because the caller exported by other means. */
		clear() { cancel(); pendingSince = null; },
		pending: () => pendingSince !== null,
		dispose: cancel,
	};
}
