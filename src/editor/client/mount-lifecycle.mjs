// Ties a mount's cleanup to the page's lifetime. Kept on the window rather than
// in module state so a re-evaluated module still finds the earlier instance.
const ACTIVE = Symbol.for("local-writing-editor:active-mount");

/**
 * Run `mount` for this page, first tearing down any instance an earlier call left
 * running, and tear the new one down when the page is unloaded or swapped out.
 * Returns the teardown, which is safe to call more than once.
 */
export function mountForPage(mount, { window: win = globalThis.window, document: doc = globalThis.document } = {}) {
	win[ACTIVE]?.();
	const cleanup = mount();
	let done = false;
	// A page kept in the back/forward cache comes back intact, so only a real unload tears down.
	const onPageHide = (event) => { if (!event.persisted) teardown(); };
	function teardown() {
		if (done) return;
		done = true;
		win.removeEventListener("pagehide", onPageHide);
		doc.removeEventListener("astro:before-swap", teardown);
		if (win[ACTIVE] === teardown) delete win[ACTIVE];
		if (typeof cleanup === "function") cleanup();
	}
	win.addEventListener("pagehide", onPageHide);
	doc.addEventListener("astro:before-swap", teardown);
	win[ACTIVE] = teardown;
	return teardown;
}
