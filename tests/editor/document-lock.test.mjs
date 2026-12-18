import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createDocumentLock } from "../../src/editor/client/document-lock.mjs";

// Node's Web Locks and BroadcastChannel are shared within the process, like tabs on one origin.
function tabs(t) {
	const documentId = `notes:${randomUUID()}`;
	const opened = [];
	const open = (options = {}) => {
		const lock = createDocumentLock({ worktreeId: "w", documentId, storage: null, ...options });
		opened.push(lock);
		return lock;
	};
	t.after(() => { for (const lock of opened) lock.dispose(); });
	return open;
}

const until = async (check, label) => {
	for (let i = 0; i < 200; i++) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	assert.fail(`timed out waiting for ${label}`);
};

test("the first tab writes and a second tab on the same document is read-only", async (t) => {
	const open = tabs(t);
	const first = open();
	const second = open();
	assert.equal((await first.start()).mode, "owner");
	assert.equal((await second.start()).mode, "follower");
});

test("different documents never block each other", async (t) => {
	const a = createDocumentLock({ worktreeId: "w", documentId: `notes:${randomUUID()}`, storage: null });
	const b = createDocumentLock({ worktreeId: "w", documentId: `notes:${randomUUID()}`, storage: null });
	t.after(() => { a.dispose(); b.dispose(); });
	assert.equal((await a.start()).mode, "owner");
	assert.equal((await b.start()).mode, "owner");
});

test("take over saves the first tab before it goes read-only", async (t) => {
	const open = tabs(t);
	const first = open();
	const second = open();
	await first.start();
	await second.start();
	const order = [];
	first.setHandoff(async () => {
		order.push("save started");
		await new Promise((resolve) => setTimeout(resolve, 30));
		order.push("saved");
		return { ok: true };
	});
	let acquired = false;
	second.takeOver(() => { order.push("second acquired"); acquired = true; });
	await until(() => acquired, "the takeover");
	assert.deepEqual(order, ["save started", "saved", "second acquired"]);
	assert.equal(first.state.mode, "released");
	assert.equal(second.state.mode, "owner");
});

test("a first tab that can't save keeps the document and the second tab learns why", async (t) => {
	const open = tabs(t);
	const first = open();
	const second = open();
	await first.start();
	await second.start();
	first.setHandoff(async () => ({ ok: false, reason: "Saving failed in the other tab." }));
	let acquired = false;
	second.takeOver(() => { acquired = true; });
	await until(() => second.state.mode === "follower" && second.state.error, "the refusal");
	assert.equal(second.state.error, "Saving failed in the other tab.");
	assert.equal(first.state.mode, "owner");
	// The refused request is withdrawn, so closing the first tab later can't surprise the second.
	first.dispose();
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(acquired, false);
});

test("a handoff that throws counts as a refusal", async (t) => {
	const open = tabs(t);
	const first = open();
	const second = open();
	await first.start();
	await second.start();
	first.setHandoff(async () => { throw new Error("Disk full"); });
	second.takeOver();
	await until(() => second.state.error, "the refusal");
	assert.equal(second.state.error, "Disk full");
	assert.equal(first.state.mode, "owner");
});

test("taking over after the first tab closed needs no handoff", async (t) => {
	const open = tabs(t);
	const first = open();
	const second = open();
	await first.start();
	await second.start();
	first.dispose();
	let acquired = false;
	second.takeOver(() => { acquired = true; });
	await until(() => acquired, "the lock");
	assert.equal(second.state.mode, "owner");
});

test("the reloaded tab claims the lock its takeover asked for", async (t) => {
	const open = tabs(t);
	const values = new Map();
	const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k) };
	const first = open();
	const second = open({ storage });
	await first.start();
	await second.start();
	let acquired = false;
	second.takeOver(() => { acquired = true; });
	await until(() => acquired, "the takeover");
	// The page reloads: the old instance lets go a moment after the new one starts.
	const reloaded = open({ storage });
	const claim = reloaded.start();
	setTimeout(() => second.dispose(), 20);
	assert.equal((await claim).mode, "owner");
	assert.equal(first.state.mode, "released");
});

test("without Web Locks the editor stays writable", async () => {
	const lock = createDocumentLock({ worktreeId: "w", documentId: "notes:x", locks: null, storage: null });
	assert.equal((await lock.start()).mode, "owner");
});

test("a lock granted after dispose() goes straight back to the next tab", async (t) => {
	const open = tabs(t);
	// A slow grant, as when a takeover waits for the old tab to unload.
	let grant;
	const delayed = { request: (name, options, callback) => new Promise((resolve, reject) => {
		grant = () => navigator.locks.request(name, options, callback).then(resolve, reject);
	}) };
	const first = open({ locks: delayed });
	const started = first.start();
	await until(() => grant, "the lock request");
	// The route is torn down while the lock is still being claimed.
	first.dispose();
	grant();
	await started;
	assert.notEqual(first.state.mode, "owner");
	const next = open();
	assert.equal((await next.start()).mode, "owner");
});
