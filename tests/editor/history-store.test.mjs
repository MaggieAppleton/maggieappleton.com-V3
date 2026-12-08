import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createFileStore } from "../../src/editor/server/file-store.mjs";
import { createDocumentIndex } from "../../src/editor/server/document-index.mjs";
import { createHistoryStore, countWords } from "../../src/editor/server/history-store.mjs";
import { diffLines, collapseDiff } from "../../src/editor/client/history-diff.mjs";

const note = (body) => `---
title: Cozy web
startDate: 2026-09-24
updated: 2026-09-24
type: note
growthStage: seedling
---

${body}\n`;

async function fixture({ maxSnapshots } = {}) {
  const root = await mkdtemp(join(tmpdir(), "local-editor-history-"));
  const path = join(root, "src/content/notes/cozy-web.mdx");
  await mkdir(join(root, "src/content/notes"), { recursive: true });
  await writeFile(path, note("One two three."));
  const index = createDocumentIndex({ projectRoot: root,
    loadEntries: async () => [{ collection: "notes", id: "cozy-web", filePath: path, data: {} }] });
  await index.refresh();
  let clock = 1_800_000_000_000;
  const history = createHistoryStore({ projectRoot: root, maxSnapshots, now: () => (clock += 1000) });
  const store = createFileStore({ index, history, validateCandidate: async () => {} });
  const save = async (body) => {
    const doc = await store.readDocument("notes:cozy-web");
    return store.saveDocument({ documentId: "notes:cozy-web", baseRevision: doc.revision,
      requestId: `r${clock}`, source: note(body) });
  };
  return { root, path, history, store, save };
}

test("saves create snapshots, including the file being overwritten", async () => {
  const { history, save } = await fixture();
  await save("One two three four.");
  const list = await history.list("notes:cozy-web");
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((item) => item.reason), ["save", "before-overwrite"]);
  assert.deepEqual(list.map((item) => item.words), [4, 3]);
  assert.equal(list[0].wordDelta, 1);
  const full = await history.read("notes:cozy-web", list[0].id);
  assert.equal(full.source, note("One two three four."));
});

test("identical consecutive snapshots are deduplicated", async () => {
  const { history } = await fixture();
  assert.ok(await history.record({ documentId: "notes:cozy-web", source: "a" }));
  assert.equal(await history.record({ documentId: "notes:cozy-web", source: "a" }), null);
  assert.ok(await history.record({ documentId: "notes:cozy-web", source: "b" }));
  assert.ok(await history.record({ documentId: "notes:cozy-web", source: "a" }));
  assert.equal((await history.list("notes:cozy-web")).length, 3);
});

test("old snapshots are pruned past the cap", async () => {
  const { root, history } = await fixture({ maxSnapshots: 5 });
  for (let n = 0; n < 9; n++) await history.record({ documentId: "notes:cozy-web", source: `v${n}` });
  const list = await history.list("notes:cozy-web");
  assert.equal(list.length, 5);
  assert.equal((await history.read("notes:cozy-web", list[0].id)).source, "v8");
  const files = await readdir(history.directoryFor("notes:cozy-web"));
  assert.equal(files.length, 10);
  assert.ok(root);
});

test("restore is reversible and snapshots the current text first", async () => {
  const { path, history, store, save } = await fixture();
  await save("Draft two.");
  await save("Draft three, quite different.");
  const before = await history.list("notes:cozy-web");
  const target = before.find((item) => item.words === 2);
  const result = await store.restoreSnapshot({ documentId: "notes:cozy-web", snapshotId: target.id });
  assert.equal(result.unchanged, false);
  assert.equal(await readFile(path, "utf8"), note("Draft two."));
  const after = await history.list("notes:cozy-web");
  const lost = after.find((item) => item.words === 4 && item.id !== target.id);
  assert.equal((await history.read("notes:cozy-web", lost.id)).source, note("Draft three, quite different."));
  await store.restoreSnapshot({ documentId: "notes:cozy-web", snapshotId: lost.id });
  assert.equal(await readFile(path, "utf8"), note("Draft three, quite different."));
});

test("restore rejects bad ids, unknown versions and missing documents", async () => {
  const { store } = await fixture();
  await assert.rejects(store.restoreSnapshot({ documentId: "notes:cozy-web", snapshotId: "../../etc/passwd" }),
    { code: "invalid_snapshot" });
  await assert.rejects(store.restoreSnapshot({ documentId: "notes:cozy-web", snapshotId: "1800000000000-aaaaaaaaaaaa" }),
    { code: "snapshot_missing" });
  await assert.rejects(store.restoreSnapshot({ documentId: "notes:nope", snapshotId: "1800000000000-aaaaaaaaaaaa" }));
});

test("history failures never block a save", async () => {
  const { path, store } = await fixture();
  const broken = createFileStore({ index: store && (await (async () => {
    const index = createDocumentIndex({ projectRoot: join(path, "../../../.."),
      loadEntries: async () => [{ collection: "notes", id: "cozy-web", filePath: path, data: {} }] });
    await index.refresh();
    return index;
  })()), history: { record: async () => null }, validateCandidate: async () => {} });
  const doc = await broken.readDocument("notes:cozy-web");
  const saved = await broken.saveDocument({ documentId: "notes:cozy-web", baseRevision: doc.revision,
    requestId: "x", source: note("Still saves.") });
  assert.equal(saved.unchanged, false);
});

test("word counts ignore frontmatter and the line diff marks changes", () => {
  assert.equal(countWords(note("a b c")), 3);
  const lines = diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne");
  assert.deepEqual(lines.filter((l) => l.type !== "same").map((l) => [l.type, l.text]),
    [["remove", "b"], ["add", "B"], ["add", "e"]]);
  assert.ok(collapseDiff(diffLines("1\n2\n3\n4\n5\n6\n7\n8\n9", "1\n2\n3\n4\n5\n6\n7\n8\nX"), 1)
    .some((l) => l.type === "gap"));
});
