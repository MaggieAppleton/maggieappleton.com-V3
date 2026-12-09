import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createDocumentIndex } from "../../src/editor/server/document-index.mjs";
import { createFileStore } from "../../src/editor/server/file-store.mjs";
import { createHistoryStore, keepOnScreenText } from "../../src/editor/server/history-store.mjs";

const note = (body) => `---
title: Cozy web
startDate: 2026-09-24
updated: 2026-09-24
type: note
growthStage: seedling
---

${body}\n`;
const documentId = "notes:cozy-web";

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), "local-editor-pre-reload-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const path = join(root, "src/content/notes/cozy-web.mdx");
	await mkdir(join(root, "src/content/notes"), { recursive: true });
	await writeFile(path, note("Saved paragraph."));
	const index = createDocumentIndex({ projectRoot: root,
		loadEntries: async () => [{ collection: "notes", id: "cozy-web", filePath: path, data: {} }] });
	await index.refresh();
	let clock = 1_800_000_000_000;
	const history = createHistoryStore({ projectRoot: root, now: () => (clock += 1000) });
	const store = createFileStore({ index, history, validateCandidate: async () => {} });
	const keep = (source, reason = "pre-reload") => keepOnScreenText({ index, history, documentId, source, reason });
	return { path, index, history, store, keep };
}

test("text on screen before a disk reload is kept in History with its reason", async (t) => {
	const { history, keep } = await fixture(t);
	const onScreen = note("Ten careful minutes of new writing.");
	const result = await keep(onScreen);
	assert.equal(result.kept, true);
	const [latest] = await history.list(documentId);
	assert.equal(latest.reason, "pre-reload");
	assert.equal((await history.read(documentId, latest.id)).source, onScreen);
});

test("a browser-copy restore keeps the replaced text as pre-restore", async (t) => {
	const { history, keep } = await fixture(t);
	await keep(note("Before recovery."), "pre-restore");
	assert.equal((await history.list(documentId))[0].reason, "pre-restore");
});

test("text History already has is not kept twice", async (t) => {
	const { history, store, keep } = await fixture(t);
	const { revision } = await store.readDocument(documentId);
	const saved = note("Saved by the editor.");
	await store.saveDocument({ documentId, baseRevision: revision, requestId: "r1", source: saved });
	await history.record({ documentId, source: note("Something later.") });
	const before = (await history.list(documentId)).length;
	const result = await keep(saved);
	assert.equal(result.kept, false);
	assert.equal((await history.list(documentId)).length, before);
});

test("the page may only record its own reasons, for indexed documents", async (t) => {
	const { keep, index, history } = await fixture(t);
	await assert.rejects(keep(note("x"), "save"), { status: 400, code: "invalid_history_entry" });
	await assert.rejects(keep(note("x"), "restore"), { status: 400 });
	await assert.rejects(keep(undefined), { status: 400 });
	await assert.rejects(keepOnScreenText({ index, history, documentId: "notes:missing", source: "x", reason: "pre-reload" }));
});

test("History keeps the on-screen text even when the disk now holds an older copy", async (t) => {
	// The incident: something wrote an older version of the essay over the file.
	const { path, history, store, keep } = await fixture(t);
	const { revision } = await store.readDocument(documentId);
	const newest = note("Saved paragraph.\n\nThe new paragraph.");
	await store.saveDocument({ documentId, baseRevision: revision, requestId: "r1", source: newest });
	await writeFile(path, note("Saved paragraph."));
	await keep(newest);
	const sources = await Promise.all((await history.list(documentId)).map((s) => history.read(documentId, s.id)));
	assert.ok(sources.some((s) => s.source === newest));
});
