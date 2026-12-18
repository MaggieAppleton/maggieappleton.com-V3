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

test("removing a field the file doesn't have is a no-op, even for fields that can't be removed", () => {
  // A restored browser copy restates every drawer field; absent ones arrive as null.
  const without = note.replace('topics: ["Artificial Intelligence", Design]\n', "");
  assert.equal(patch(without, { topics: null, growthStage: "seedling", startDate: "2026-11-04", toc: null }), without);
  assert.throws(() => patch(note, { topics: null }), /topics cannot be removed/);
});

test("block list edits keep comments on retained items and between items", () => {
  const block = note.replace('topics: ["Artificial Intelligence", Design]', [
    "topics: # what this is about",
    '  - "Artificial Intelligence" # the big one',
    "  # design came later",
    "  - Design # keep",
  ].join("\n"));
  assert.equal(patch(block, { topics: ["Artificial Intelligence", "Design", "Writing"] }),
    block.replace("  - Design # keep", '  - Design # keep\n  - "Writing"'));
  assert.equal(patch(block, { topics: ["Design"] }),
    block.replace('  - "Artificial Intelligence" # the big one\n', ""));
  // Emptying the list keeps the key's own comment and the comment line.
  assert.equal(patch(block, { topics: [] }), note.replace('topics: ["Artificial Intelligence", Design]',
    "topics: [] # what this is about\n  # design came later"));
  assert.deepEqual(createSourceDocument(patch(block, { topics: [] })).metadata.topics, []);
});

test("turning off a commented draft or toc keeps the comment and writes false", () => {
  const commented = note.replace("draft: true", "draft: true # until the ending is done");
  assert.equal(patch(commented, { draft: null }), commented.replace("draft: true #", "draft: false #"));
  const toc = note.replace('aliases: ["Agent time"]', 'aliases: ["Agent time"]\ntoc: true # long one');
  assert.equal(patch(toc, { toc: null }), toc.replace("toc: true #", "toc: false #"));
});

test("a blank description is never added to a note that has none", () => {
  const without = note.replace('description: "A note"\n', "");
  assert.equal(patch(without, { description: "" }), without);
  assert.equal(patch(without, { description: "  " }), without);
  assert.equal(patch(without, { description: "Added" }),
    without.replace('aliases: ["Agent time"]\n', 'aliases: ["Agent time"]\ndescription: "Added"\n'));
});

test("single-quoted values stay single-quoted", () => {
  const single = note.replace('title: "Fields"', "title: 'Fields'").replace('updated: "2026-11-04"', "updated: '2026-11-04'");
  assert.equal(patch(single, { title: "Maggie's fields", updated: "2026-12-10" }),
    single.replace("title: 'Fields'", "title: 'Maggie''s fields'").replace("updated: '2026-11-04'", "updated: '2026-12-10'"));
  assert.equal(createSourceDocument(patch(single, { title: "Maggie's fields" })).metadata.title, "Maggie's fields");
});

test("a topic added to a block list that ends the YAML comes before fields added in the same save", () => {
  // Topics are the last field, so the new topic and the new draft line both land at the closing fence.
  const last = [
    "---",
    'title: "Fields"',
    "type: note",
    "topics:",
    "  - Design",
    "---",
    "",
    "Body.",
    "",
  ].join("\n");
  const next = patch(last, { topics: ["Design", "New"], draft: true, toc: true });
  assert.equal(next, last.replace("  - Design\n", '  - Design\n  - "New"\ndraft: true\ntoc: true\n'));
  assert.deepEqual(createSourceDocument(next).metadata, {
    title: "Fields", type: "note", topics: ["Design", "New"], draft: true, toc: true,
  });
});

test("multiline flow lists keep their comments when topics are added or removed", () => {
  const flow = note.replace('topics: ["Artificial Intelligence", Design]', [
    "topics: [",
    '  "Artificial Intelligence", # the big one',
    "  # design came later",
    "  Design # no comma yet",
    "]",
  ].join("\n"));
  const added = patch(flow, { topics: ["Artificial Intelligence", "Design", "Writing"] });
  assert.equal(added, flow.replace("  Design # no comma yet\n", '  Design, # no comma yet\n  "Writing",\n'));
  assert.deepEqual(createSourceDocument(added).metadata.topics, ["Artificial Intelligence", "Design", "Writing"]);

  const removed = patch(flow, { topics: ["Design"] });
  assert.equal(removed, flow.replace('  "Artificial Intelligence", # the big one\n', ""));
  assert.deepEqual(createSourceDocument(removed).metadata.topics, ["Design"]);

  // Removing the last item while adding one: the new item follows the last one kept.
  const swapped = patch(flow, { topics: ["Artificial Intelligence", "Writing"] });
  assert.equal(swapped, flow.replace('  "Artificial Intelligence", # the big one\n',
    '  "Artificial Intelligence", # the big one\n  "Writing",\n').replace("  Design # no comma yet\n", ""));
  assert.deepEqual(createSourceDocument(swapped).metadata.topics, ["Artificial Intelligence", "Writing"]);

  const emptied = patch(flow, { topics: [] });
  assert.deepEqual(createSourceDocument(emptied).metadata.topics, []);
  assert.match(emptied, /# design came later/);
});

test("block list items with the dash on its own line are removed whole and copied for new items", () => {
  const split = note.replace('topics: ["Artificial Intelligence", Design]', [
    "topics:",
    "  -",
    "    Design",
    "  -",
    "    Writing",
  ].join("\n"));
  const lastRemoved = patch(split, { topics: ["Design"] });
  assert.equal(lastRemoved, split.replace("  -\n    Writing\n", ""));
  assert.deepEqual(createSourceDocument(lastRemoved).metadata.topics, ["Design"]);
  const allRemoved = patch(split, { topics: [] });
  assert.deepEqual(createSourceDocument(allRemoved).metadata.topics, []);
  assert.doesNotMatch(allRemoved, /^\s*-\s*$/m);
  const added = patch(split, { topics: ["Design", "Writing", "New"] });
  assert.deepEqual(createSourceDocument(added).metadata.topics, ["Design", "Writing", "New"]);
});

test("a topic appended just above draft: true survives turning draft off in the same save", () => {
  const source = ["---", 'title: "T"', "topics:", "  - Alpha", "draft: true", "---", "", "Body.", ""].join("\n");
  const expected = ["---", 'title: "T"', "topics:", "  - Alpha", '  - "New"', "---", "", "Body.", ""].join("\n");
  // Either key order, and whichever way an applier sorts patches that start at one offset.
  assert.equal(patch(source, { topics: ["Alpha", "New"], draft: null }), expected);
  assert.equal(patch(source, { draft: null, topics: ["Alpha", "New"] }), expected);
  const flow = ["---", 'title: "T"', "topics: [Alpha, # keep", "  Beta # b", "]", "draft: true", "---", ""].join("\n");
  assert.equal(patch(flow, { topics: ["Alpha", "Beta", "G"], draft: null }),
    ["---", 'title: "T"', "topics: [Alpha, # keep", "  Beta, # b", '  "G",', "]", "---", ""].join("\n"));
  const document = createSourceDocument(source);
  const patches = frontmatterPatches(document.frontmatter, { topics: ["Alpha", "New"], draft: null });
  const starts = patches.map((each) => each.start);
  assert.equal(new Set(starts).size, starts.length, "no two patches share a start offset");
});

test("a block item whose dash carries a comment is removed whole and copied with its dash", () => {
  const source = ["---", 'title: "T"', "topics:", "  - # why this topic", "    Alpha", "  - Beta", "---", ""].join("\n");
  assert.equal(patch(source, { topics: ["Beta"] }), ["---", 'title: "T"', "topics:", "  - Beta", "---", ""].join("\n"));
  const first = ["---", 'title: "T"', "topics:", "  - # why this topic", "    Alpha", "---", ""].join("\n");
  assert.equal(patch(first, { topics: ["Alpha", "New"] }),
    ["---", 'title: "T"', "topics:", "  - # why this topic", "    Alpha", '  - "New"', "---", ""].join("\n"));
  const between = ["---", 'title: "T"', "topics:", "  -", "    # note", "    Alpha", "  - Beta", "---", ""].join("\n");
  assert.equal(patch(between, { topics: ["Beta"] }), ["---", 'title: "T"', "topics:", "  - Beta", "---", ""].join("\n"));
});

test("a multiline flow list with [ and ] beside its items keeps retained items' comments", () => {
  const source = ["---", 'title: "T"', "topics: [Alpha, # keep me", "  Beta]", "---", ""].join("\n");
  assert.equal(patch(source, { topics: ["Alpha", "Beta", "Gamma"] }),
    ["---", 'title: "T"', "topics: [Alpha, # keep me", "  Beta,", '  "Gamma"]', "---", ""].join("\n"));
  assert.equal(patch(source, { topics: ["Alpha", "Gamma"] }),
    ["---", 'title: "T"', "topics: [Alpha, # keep me", '  "Gamma",', "  ]", "---", ""].join("\n"));
  assert.equal(patch(source, { topics: ["Beta"] }), ["---", 'title: "T"', "topics: [", "  Beta]", "---", ""].join("\n"));
  assert.deepEqual(createSourceDocument(patch(source, { topics: ["Alpha", "Gamma"] })).frontmatter.metadata.topics,
    ["Alpha", "Gamma"]);
});

test("a multiline flow list with two items on one line keeps its inline comment when a topic is added", () => {
  // Review 5c312604: appending Delta rewrote the list and dropped `# keep Beta`.
  const source = ["---", 'title: "T"', "topics: [Alpha, Beta, # keep Beta", "  Gamma]", "draft: true", "---", ""].join("\n");
  assert.equal(patch(source, { topics: ["Alpha", "Beta", "Gamma", "Delta"] }),
    ["---", 'title: "T"', "topics: [Alpha, Beta, # keep Beta", "  Gamma,", '  "Delta"]', "draft: true", "---", ""].join("\n"));
  assert.equal(patch(source, { topics: ["Alpha", "Gamma"] }),
    ["---", 'title: "T"', "topics: [Alpha,", "  Gamma]", "draft: true", "---", ""].join("\n"));
  assert.equal(patch(source, { topics: ["Beta", "Gamma", "Delta"], draft: null }),
    ["---", 'title: "T"', "topics: [Beta, # keep Beta", "  Gamma,", '  "Delta"]', "---", ""].join("\n"));
});

test("multiline flow list edits stay valid YAML and keep kept items' comments in every layout", () => {
  const layouts = [
    "[Alpha, Beta, # keep Beta\n  Gamma]",
    "[Alpha, # keep Alpha\n  Beta]",
    "[\n  Alpha,\n  # a comment line\n  Beta, # keep Beta\n  Gamma\n]",
    "[Alpha, Beta,\n  Gamma # keep Gamma\n]",
  ];
  const changes = [["Alpha", "Beta", "Gamma", "Delta"], ["Alpha", "Gamma"], ["Beta", "Gamma"], ["Alpha"], ["Gamma", "Delta"],
    ["Alpha", "Delta"], ["Beta"], []];
  for (const newline of ["\n", "\r\n"]) {
    for (const layout of layouts) {
      for (const change of changes) {
        const source = `---\ntitle: "T"\ntopics: ${layout}\ndraft: true\n---\n\nBody.\n`.replaceAll("\n", newline);
        const authored = createSourceDocument(source).frontmatter.metadata.topics;
        const topics = change.filter((name) => authored.includes(name) || name === "Delta");
        const next = patch(source, { topics, draft: null });
        const label = `${JSON.stringify(layout)} -> ${JSON.stringify(topics)} (${JSON.stringify(newline)})`;
        assert.deepEqual(createSourceDocument(next).frontmatter.metadata.topics, topics, label);
        if (newline === "\r\n") assert.doesNotMatch(next, /[^\r]\n/u, label);
        for (const name of topics) {
          const comment = new RegExp(`# keep ${name}`, "u");
          if (comment.test(layout)) assert.match(next, comment, label);
        }
        if (layout.includes("# a comment line")) assert.match(next, /# a comment line/u, label);
      }
    }
  }
});
