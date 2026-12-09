import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { assertCopyWritable, copyBannerText, detectEditorCopy } from "../../src/editor/server/editor-copy.mjs";
import { createDocumentIndex } from "../../src/editor/server/document-index.mjs";
import { createFileStore } from "../../src/editor/server/file-store.mjs";
import { createHistoryStore } from "../../src/editor/server/history-store.mjs";

const run = promisify(execFile);
const note = `---
title: Cozy web
startDate: 2026-09-24
updated: 2026-09-24
type: note
growthStage: seedling
---

Original note.\n`;

/** A real repository with a lane-style linked worktree, and a plain folder outside git. */
async function repositories(t) {
	const base = await mkdtemp(join(tmpdir(), "local-editor-copy-"));
	t.after(() => rm(base, { recursive: true, force: true }));
	const main = join(base, "site");
	await mkdir(main);
	const git = (cwd, ...args) => run("git", ["-c", "user.name=Test", "-c", "user.email=t@example.com", ...args], { cwd });
	await git(main, "init", "-q", "-b", "main");
	await writeFile(join(main, "README.md"), "site\n");
	await git(main, "add", ".");
	await git(main, "commit", "-q", "-m", "init");
	const lane = join(main, ".lane", "trees", "remove-editor-map");
	await mkdir(join(main, ".lane", "trees"), { recursive: true });
	await git(main, "worktree", "add", "-q", "-b", "remove-editor-map", lane);
	const plain = join(base, "fixture-copy");
	await mkdir(plain);
	return { main, lane, plain };
}

test("the main checkout is the writer's real copy", async (t) => {
	const { main } = await repositories(t);
	const copy = await detectEditorCopy({ projectRoot: main, env: {} });
	assert.equal(copy.kind, "main");
	assert.equal(copy.savesAllowed, true);
	assert.equal(copyBannerText(copy), null);
	assert.doesNotThrow(() => assertCopyWritable(copy));
});

test("a lane worktree is a named test copy that refuses saves by default", async (t) => {
	const { lane } = await repositories(t);
	const copy = await detectEditorCopy({ projectRoot: lane, env: {} });
	assert.equal(copy.kind, "worktree");
	assert.equal(copy.lane, "remove-editor-map");
	assert.equal(copy.savesAllowed, false);
	assert.equal(copyBannerText(copy), "Test copy from lane remove-editor-map. This is not your essay.");
	assert.throws(() => assertCopyWritable(copy), { status: 423, code: "test_copy_read_only" });
});

test("a subfolder of a lane worktree is still that lane's copy", async (t) => {
	const { lane } = await repositories(t);
	await mkdir(join(lane, "src"));
	const copy = await detectEditorCopy({ projectRoot: join(lane, "src"), env: {} });
	assert.equal(copy.kind, "worktree");
	assert.equal(copy.lane, "remove-editor-map");
});

test("the explicit flag lets a test copy save, and keeps the banner", async (t) => {
	const { lane } = await repositories(t);
	const copy = await detectEditorCopy({ projectRoot: lane, env: { EDITOR_ALLOW_WORKTREE_SAVES: "1" } });
	assert.equal(copy.savesAllowed, true);
	assert.match(copyBannerText(copy), /^Test copy from lane remove-editor-map/);
	assert.doesNotThrow(() => assertCopyWritable(copy));
	const other = await detectEditorCopy({ projectRoot: lane, env: { EDITOR_ALLOW_WORKTREE_SAVES: "true" } });
	assert.equal(other.savesAllowed, false, "only the exact value 1 enables saves");
});

test("a folder outside git is a test copy", async (t) => {
	const { plain } = await repositories(t);
	const copy = await detectEditorCopy({ projectRoot: plain, env: {} });
	assert.equal(copy.kind, "copy");
	assert.equal(copy.savesAllowed, false);
	assert.equal(copyBannerText(copy), "Test copy in fixture-copy. This is not your essay.");
});

test("without git, a .git folder still marks the main checkout and a .git file a worktree", async (t) => {
	const { main, lane, plain } = await repositories(t);
	const failing = async () => { throw new Error("git timed out"); };
	assert.equal((await detectEditorCopy({ projectRoot: main, env: {}, run: failing })).kind, "main");
	const laneCopy = await detectEditorCopy({ projectRoot: lane, env: {}, run: failing });
	assert.equal(laneCopy.kind, "worktree");
	assert.equal(laneCopy.lane, "remove-editor-map");
	assert.equal(laneCopy.savesAllowed, false);
	assert.equal((await detectEditorCopy({ projectRoot: plain, env: {}, run: failing })).kind, "copy");
});

test("a refused test copy writes nothing on save or restore", async (t) => {
	const { lane } = await repositories(t);
	const path = join(lane, "src/content/notes/cozy-web.mdx");
	await mkdir(join(lane, "src/content/notes"), { recursive: true });
	await writeFile(path, note);
	const index = createDocumentIndex({ projectRoot: lane,
		loadEntries: async () => [{ collection: "notes", id: "cozy-web", filePath: path }] });
	await index.refresh();
	const copy = await detectEditorCopy({ projectRoot: lane, env: {} });
	const history = createHistoryStore({ projectRoot: lane });
	const store = createFileStore({ index, history, validateCandidate: async () => {},
		assertWritable: () => assertCopyWritable(copy) });
	const { revision } = await store.readDocument("notes:cozy-web");
	await assert.rejects(store.saveDocument({ documentId: "notes:cozy-web", baseRevision: revision,
		requestId: "r1", source: note.replace("Original", "Overwritten") }), { status: 423, code: "test_copy_read_only" });
	assert.equal(await readFile(path, "utf8"), note);
	const snapshot = await history.record({ documentId: "notes:cozy-web", source: note.replace("Original", "Older") });
	await assert.rejects(store.restoreSnapshot({ documentId: "notes:cozy-web", snapshotId: snapshot.id }),
		{ status: 423 });
	assert.equal(await readFile(path, "utf8"), note);
});
