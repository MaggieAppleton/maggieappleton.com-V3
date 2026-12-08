import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createCheckpointStore, } from "../../src/editor/server/checkpoint-store.mjs";
import { createDocumentIndex } from "../../src/editor/server/document-index.mjs";
import { checkpointSummary } from "../../src/editor/client/editor-dock.mjs";

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const note = (body) => `---\ntitle: Cozy web\nstartDate: 2026-09-24\nupdated: 2026-09-24\ntype: note\ngrowthStage: seedling\n---\n\n${body}\n`;

async function fixture() {
	const root = await mkdtemp(join(tmpdir(), "local-editor-checkpoint-"));
	const path = join(root, "src/content/notes/cozy-web.mdx");
	await mkdir(join(root, "src/content/notes"), { recursive: true });
	await writeFile(path, note("One."));
	await writeFile(join(root, "other.txt"), "other\n");
	git(root, "init", "-q", "-b", "main");
	git(root, "config", "user.email", "t@example.com");
	git(root, "config", "user.name", "Test");
	git(root, "config", "commit.gpgsign", "false");
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "init");
	const index = createDocumentIndex({ projectRoot: root,
		loadEntries: async () => [{ collection: "notes", id: "cozy-web", filePath: path, data: {} }] });
	await index.refresh();
	return { root, path, store: createCheckpointStore({ index }) };
}

test("commits only the open document and leaves other staged files alone", async () => {
	const { root, path, store } = await fixture();
	await writeFile(path, note("Two."));
	await writeFile(join(root, "other.txt"), "changed\n");
	git(root, "add", "other.txt");
	const result = await store.checkpoint({ documentId: "notes:cozy-web", message: "Checkpoint: Cozy web" });
	assert.equal(result.committed, true);
	assert.match(result.hash, /^[0-9a-f]{7,}$/);
	assert.equal(git(root, "show", "--name-only", "--format=%s", "HEAD"), "Checkpoint: Cozy web\n\nsrc/content/notes/cozy-web.mdx");
	assert.equal(git(root, "diff", "--cached", "--name-only"), "other.txt");
});

test("reports nothing to commit without an error", async () => {
	const { store } = await fixture();
	const result = await store.checkpoint({ documentId: "notes:cozy-web", message: "Nothing" });
	assert.equal(result.committed, false);
	assert.equal(result.reason, "nothing_to_commit");
	assert.match(checkpointSummary(result), /Nothing to commit/);
});

test("refuses while a merge is in progress", async () => {
	const { root, path, store } = await fixture();
	await writeFile(path, note("Two."));
	await writeFile(join(root, ".git/MERGE_HEAD"), `${git(root, "rev-parse", "HEAD")}\n`);
	await assert.rejects(store.checkpoint({ documentId: "notes:cozy-web", message: "x" }),
		{ code: "git_operation_in_progress", message: /merge is in progress/ });
	assert.equal(git(root, "rev-list", "--count", "HEAD"), "1");
});

test("surfaces git failures with git's own message", async () => {
	const { root, path, store } = await fixture();
	await writeFile(path, note("Two."));
	await mkdir(join(root, ".git/hooks"), { recursive: true });
	await writeFile(join(root, ".git/hooks/pre-commit"), "#!/bin/sh\necho hook says no >&2\nexit 1\n", { mode: 0o755 });
	await assert.rejects(store.checkpoint({ documentId: "notes:cozy-web", message: "x" }),
		{ code: "git_failed", status: 422, message: /hook says no/ });
});

test("rejects empty or oversized messages and mentions untracked images", async () => {
	const { root, path, store } = await fixture();
	await writeFile(path, note("Two."));
	await assert.rejects(store.checkpoint({ documentId: "notes:cozy-web", message: "  " }), { code: "invalid_message" });
	await assert.rejects(store.checkpoint({ documentId: "notes:cozy-web", message: "a".repeat(201) }), { code: "invalid_message" });
	await mkdir(join(root, "src/images/posts/cozy-web"), { recursive: true });
	await writeFile(join(root, "src/images/posts/cozy-web/a.png"), "x");
	const result = await store.checkpoint({ documentId: "notes:cozy-web", message: "-n --amend" });
	assert.deepEqual(result.untrackedImages, ["src/images/posts/cozy-web/a.png"]);
	assert.equal(git(root, "log", "-1", "--format=%s"), "-n --amend");
	assert.equal(git(root, "ls-files", "src/images"), "");
	assert.match(checkpointSummary(result), /1 untracked image not included/);
});
