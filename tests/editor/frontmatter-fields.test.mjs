import assert from "node:assert/strict";
import test from "node:test";

import { createSourceDocument } from "../../src/editor/source/document.mjs";
import { applyFrontmatterPatches, frontmatterPatches } from "../../src/editor/source/frontmatter.mjs";

const note = [
  "---",
  'title: "Fields" # keep me',
  'description: "A note"',
  "# A comment between fields stays put",
  'startDate: "2026-11-04"',
  'updated: "2026-11-04"',
  "type: note",
  'topics: ["Artificial Intelligence", Design]',
  'growthStage: "seedling"',
  "draft: true",
  "aliases: [\"Agent time\"]",
  "---",
  "",
  "Body prose.",
  "",
].join("\n");

function patch(source, metadataPatch) {
  const document = createSourceDocument(source);
  return applyFrontmatterPatches(source, frontmatterPatches(document.frontmatter, metadataPatch));
}

function only(before, after) {
  // Everything except the replaced lines is byte-identical.
  return note.replace(before, after);
}

test("booleans: turning draft off removes its line; turning toc on adds one before the fence", () => {
  assert.equal(patch(note, { draft: null }), only("draft: true\n", ""));
  assert.equal(patch(note, { draft: false }), only("draft: true", "draft: false"));
  assert.equal(patch(note, { toc: true }), only('aliases: ["Agent time"]\n', 'aliases: ["Agent time"]\ntoc: true\n'));
  // Removing an absent field and re-setting an equal one are no-ops.
  assert.equal(patch(note, { toc: null, draft: true }), note);
  assert.throws(() => patch(note, { draft: "yes" }), /true or false/);
  assert.throws(() => patch(note, { growthStage: null }), /cannot be removed/);
});

test("growth stage keeps the authored quoting and accepts only the three stages", () => {
  assert.equal(patch(note, { growthStage: "evergreen" }), only('growthStage: "seedling"', 'growthStage: "evergreen"'));
  const plain = note.replace('growthStage: "seedling"', "growthStage: seedling");
  assert.equal(patch(plain, { growthStage: "budding" }), plain.replace("growthStage: seedling", "growthStage: budding"));
  assert.throws(() => patch(note, { growthStage: "mature" }), /Growth stage/);
});

test("topics: flow lists keep unchanged items' quoting; block lists stay block lists", () => {
  assert.equal(patch(note, { topics: ["Design", "The Web"] }),
    only('topics: ["Artificial Intelligence", Design]', 'topics: [Design, "The Web"]'));
  assert.equal(patch(note, { topics: [] }), only('topics: ["Artificial Intelligence", Design]', "topics: []"));
  const block = note.replace('topics: ["Artificial Intelligence", Design]',
    'topics:\n  - "Artificial Intelligence" # first\n  - Design');
  assert.equal(patch(block, { topics: ["Design", "Writing"] }),
    note.replace('topics: ["Artificial Intelligence", Design]', 'topics:\n  - Design\n  - "Writing"'));
  assert.equal(patch(block, { topics: [] }), note.replace('topics: ["Artificial Intelligence", Design]', "topics: []"));
  const without = note.replace('topics: ["Artificial Intelligence", Design]\n', "");
  assert.equal(patch(without, { topics: ["Design"] }),
    without.replace('aliases: ["Agent time"]\n', 'aliases: ["Agent time"]\ntopics: ["Design"]\n'));
  assert.throws(() => patch(note, { topics: ["Design", "Design"] }), /repeat/);
  assert.throws(() => patch(note, { topics: [" "] }), /list of names/);
  assert.throws(() => patch(note, { topics: "Design" }), /list of names/);
});

test("dates write the site's quoted YYYY-MM-DD, keep a plain date plain, and reject impossible days", () => {
  assert.equal(patch(note, { updated: "2026-12-10" }), only('updated: "2026-11-04"', 'updated: "2026-12-10"'));
  assert.equal(patch(note, { startDate: "2026-10-01" }), only('startDate: "2026-11-04"', 'startDate: "2026-10-01"'));
  const plain = note.replace('updated: "2026-11-04"', "updated: 2026-11-04");
  assert.equal(patch(plain, { updated: "2026-12-10" }), plain.replace("updated: 2026-11-04", "updated: 2026-12-10"));
  // Same calendar day as an authored timestamp or YAML date is not an edit.
  assert.equal(patch(plain, { updated: "2026-11-04" }), plain);
  const stamped = note.replace('updated: "2026-11-04"', 'updated: "2026-11-04T09:30:00.000Z"');
  assert.equal(patch(stamped, { updated: "2026-11-04" }), stamped);
  assert.throws(() => patch(note, { updated: "2026-02-31" }), /calendar date/);
  assert.throws(() => patch(note, { updated: "10/12/2026" }), /calendar date/);
});

test("several fields at once leave comments, key order and untouched fields byte-identical", () => {
  const next = patch(note, { draft: null, growthStage: "budding", topics: ["Design"], updated: "2026-12-10", toc: true });
  assert.equal(next, [
    "---",
    'title: "Fields" # keep me',
    'description: "A note"',
    "# A comment between fields stays put",
    'startDate: "2026-11-04"',
    'updated: "2026-12-10"',
    "type: note",
    "topics: [Design]",
    'growthStage: "budding"',
    'aliases: ["Agent time"]',
    "toc: true",
    "---",
    "",
    "Body prose.",
    "",
  ].join("\n"));
  assert.deepEqual(createSourceDocument(next).metadata.topics, ["Design"]);
});

test("CRLF frontmatter keeps CRLF for removed and added lines", () => {
  const crlf = note.replaceAll("\n", "\r\n");
  assert.equal(patch(crlf, { draft: null, toc: true }),
    crlf.replace("draft: true\r\n", "").replace('aliases: ["Agent time"]\r\n', 'aliases: ["Agent time"]\r\ntoc: true\r\n'));
});

test("read-only and unknown fields still cannot be patched", () => {
  assert.throws(() => patch(note, { type: "essay" }), /Cannot patch metadata field type/);
  assert.throws(() => patch(note, { aliases: [] }), /Cannot patch metadata field aliases/);
});
