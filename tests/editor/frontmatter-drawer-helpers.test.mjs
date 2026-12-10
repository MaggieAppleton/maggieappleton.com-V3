import assert from "node:assert/strict";
import test from "node:test";

import { suggestTopics, todayISO } from "../../src/editor/client/frontmatter-fields.mjs";
import { readFrontmatterValues, withMetadataPatch } from "../../src/editor/source/frontmatter.mjs";

const known = [
  { name: "Artificial Intelligence", count: 40 },
  { name: "Design", count: 30 },
  { name: "Writing", count: 6 },
  { name: "Language Models", count: 20 },
  { name: "Agents", count: 4 },
  { name: "Web Development", count: 12 },
];

test("topic suggestions rank prefix matches, then word starts, then anywhere, by use", () => {
  assert.deepEqual(suggestTopics("wri", known).map(({ name }) => name), ["Writing"]);
  // "Mo-de-ls" matches inside a word, so it comes last.
  assert.deepEqual(suggestTopics("de", known).map(({ name }) => name), ["Design", "Web Development", "Language Models"]);
  assert.deepEqual(suggestTopics("mod", known).map(({ name }) => name), ["Language Models"]);
  assert.deepEqual(suggestTopics("gen", known).map(({ name }) => name), ["Artificial Intelligence", "Agents"]);
});

test("topic suggestions leave out chosen topics, case-insensitively, and cap the list", () => {
  assert.deepEqual(suggestTopics("de", known, ["design"]).map(({ name }) => name), ["Web Development", "Language Models"]);
  assert.equal(suggestTopics("", known).length, 6);
  assert.equal(suggestTopics("", known, ["Design"]).some(({ name }) => name === "Design"), false);
});

test("today is the writer's local calendar day", () => {
  assert.equal(todayISO(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("drawer values come from the frontmatter with pending patches on top", () => {
  const source = '---\ntitle: "A"\ndraft: true\ntopics: [A]\n---\n\nBody with --- in it.\n';
  const values = readFrontmatterValues(source);
  assert.deepEqual(values, { title: "A", draft: true, topics: ["A"] });
  assert.deepEqual(withMetadataPatch(values, { draft: null, toc: true }), { title: "A", topics: ["A"], toc: true });
  assert.deepEqual(readFrontmatterValues("No frontmatter"), {});
  assert.deepEqual(readFrontmatterValues("---\ntitle: [\n---\n"), {});
});
