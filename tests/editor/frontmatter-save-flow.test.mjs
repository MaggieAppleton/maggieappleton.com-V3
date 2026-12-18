import assert from "node:assert/strict";
import test from "node:test";

import { applyRecoveredFields, createFieldChanger } from "../../src/editor/client/frontmatter-fields.mjs";
import { createEditorSession } from "../../src/editor/client/session.mjs";
import { assertPermittedSourceChange } from "../../src/editor/server/validate-document.mjs";
import { createSourceDocument } from "../../src/editor/source/document.mjs";
import { applyFrontmatterPatches, frontmatterPatches } from "../../src/editor/source/frontmatter.mjs";

const note = [
  "---",
  'title: "Save flow"',
  'startDate: "2026-11-04"',
  'updated: "2026-11-04"',
  "type: note",
  'growthStage: "seedling"',
  "draft: true",
  "toc: true",
  "---",
  "",
  "Body prose.",
  "",
].join("\n");

/** What the editor adapter does: patch the metadata onto the last saved source. */
function exportFrom(saved, metadata) {
  return applyFrontmatterPatches(saved, frontmatterPatches(createSourceDocument(saved).frontmatter, metadata));
}

const validate = (originalSource, candidateSource) =>
  assertPermittedSourceChange({ originalSource, candidateSource, record: { collection: "notes" } });

function memoryStorage() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: (key) => { values.delete(key); },
  };
}

const drain = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

test("bug: a restored copy without topics doesn't block every later save", () => {
  // The recovered copy is a note with no topics, growth stage or startDate lines.
  const metadata = { title: "Save flow" };
  applyRecoveredFields(metadata, { title: "Save flow", updated: new Date("2026-11-04T00:00:00Z"), draft: true });
  assert.equal(Object.hasOwn(metadata, "topics"), false, "absent topics stay omitted, not null");
  assert.equal(Object.hasOwn(metadata, "growthStage"), false);
  assert.equal(metadata.updated, "2026-11-04");
  assert.equal(metadata.toc, null, "an absent switch means off");
  // A prose-only export after the restore still patches cleanly.
  const withoutTopics = note.replace('growthStage: "seedling"\n', "");
  assert.doesNotThrow(() => exportFrom(withoutTopics, metadata));
  // Even a stale null for a field the file lacks is no change.
  assert.equal(exportFrom(withoutTopics, { topics: null, growthStage: null }), withoutTopics);
});

test("bug: a tab without the write lock can't change publishing fields", () => {
  const metadata = {};
  let writable = false;
  const changes = [];
  const change = createFieldChanger({ metadata, canWrite: () => writable, onChanged: (key) => changes.push(key) });
  assert.equal(change("draft", null), false);
  assert.deepEqual(metadata, {});
  assert.deepEqual(changes, []);
  writable = true;
  assert.equal(change("draft", null), true);
  assert.deepEqual(metadata, { draft: null });
  assert.deepEqual(changes, ["draft"]);
  // Only drawer fields go through the drawer.
  assert.equal(change("type", "essay"), false);
});

test("bug: toggling draft back during an in-flight save re-exports against the saved file", async () => {
  const metadata = {};
  const calls = [];
  let session;
  session = createEditorSession({
    documentId: "notes:save-flow", worktreeId: "w", revision: "rev-0", source: note, writerId: "writer",
    storage: memoryStorage(), autosaveIdleMs: 60_000,
    save: (request) => new Promise((resolve) => calls.push({ request, resolve })),
    // As mount.mjs does: once a save lands, export again against the file just saved.
    onAcknowledged: () => session.edit(exportFrom(session.snapshot().baseSource, metadata)),
  });
  metadata.draft = null;
  const draftOff = exportFrom(note, metadata);
  assert.equal(draftOff, note.replace("draft: true\n", ""));
  session.edit(draftOff);
  void session.flush();
  await drain();
  assert.equal(calls.length, 1);

  // Toggled back on before the save returns: the buffered export is the original file.
  metadata.draft = true;
  session.edit(exportFrom(note, metadata));
  assert.equal(session.snapshot().source, note);
  // That stale candidate is exactly what the server would refuse against the saved file.
  await assert.rejects(() => validate(draftOff, note), { status: 422 });

  calls[0].resolve({ revision: "rev-1", unchanged: false });
  await drain();
  const rebased = session.snapshot().source;
  assert.equal(rebased, draftOff.replace("toc: true\n", "toc: true\ndraft: true\n"));
  void session.flush();
  await drain();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].request.source, rebased);
  await validate(draftOff, rebased);
  session.dispose();
});

test("re-exporting after a save that matches the buffer leaves nothing to save", async () => {
  const calls = [];
  let rebases = 0;
  let session;
  session = createEditorSession({
    documentId: "notes:save-flow", worktreeId: "w", revision: "rev-0", source: note, writerId: "writer",
    storage: memoryStorage(), autosaveIdleMs: 60_000,
    save: (request) => new Promise((resolve) => calls.push({ request, resolve })),
    onAcknowledged: () => { rebases += 1; },
  });
  session.edit(note.replace("Body prose.", "Body prose, edited."));
  void session.flush();
  await drain();
  calls[0].resolve({ revision: "rev-1", unchanged: false });
  await drain();
  assert.equal(rebases, 0, "a clean save doesn't re-export");
  assert.equal(session.snapshot().dirty, false);
  session.dispose();
});

test("the server accepts the drawer's comment-keeping edits", async () => {
  const commented = note.replace("draft: true", "draft: true # until it's done")
    .replace("toc: true\n", "toc: true\ntopics:\n  - Design # first\n  # later\n  - Writing\n");
  const metadata = { draft: null, topics: ["Design", "Writing", "Agents"] };
  const next = exportFrom(commented, metadata);
  assert.match(next, /draft: false # until it's done/);
  assert.match(next, /  - Design # first\n  # later\n  - Writing\n  - "Agents"\n/);
  await validate(commented, next);
  const emptied = exportFrom(commented, { topics: [] });
  assert.match(emptied, /topics: \[\]\n  # later\n/);
  await validate(commented, emptied);
});

test("the server accepts a topic and a new draft line added together when topics end the YAML", async () => {
  const last = note.replace("draft: true\ntoc: true\n", "topics:\n  - Design\n");
  const next = exportFrom(last, { topics: ["Design", "New"], draft: true });
  assert.match(next, /  - Design\n  - "New"\ndraft: true\n---/);
  await validate(last, next);
});
