import assert from "node:assert/strict";
import test from "node:test";

import { countWords, readingMetrics, WORDS_PER_MINUTE } from "../../src/editor/source/reading-metrics.mjs";

const doc = (body) => `---\ntitle: "Not counted at all"\ntopics: ["Also", "Not"]\n---\n\n${body}`;

test("counts prose words and skips frontmatter", () => {
  assert.equal(countWords(doc("One two three.\n\nFour five.")), 5);
  assert.equal(countWords("No frontmatter here"), 3);
  assert.equal(countWords(doc("")), 0);
});

test("contractions, hyphenated words, numbers and curly apostrophes are single words", () => {
  assert.equal(countWords(doc("It’s a well-known fact that don't 3.5 agents can't 2026.")), 10);
});

test("skips imports, exports, code, comments, expressions and JSX tags but keeps component prose", () => {
  const body = [
    'import Example from "./Example.astro";',
    "export const meta = {",
    "  words: 'not these',",
    "};",
    "",
    "{/* a hidden comment */}",
    "<!-- html comment -->",
    "",
    "<IntroParagraph>Opening words here.</IntroParagraph>",
    "",
    '<Image src="/img.png" alt="alt text not read" width={400} />',
    "",
    "```js",
    "const notProse = true;",
    "```",
    "",
    "Counted {count + 1} prose with `inline code` beside it.",
    "",
    "Footnote <Footnote idName={1}>inside text</Footnote> too.",
  ].join("\n");
  // Opening words here (3) + Counted prose with beside it (5) + Footnote inside text too (4)
  assert.equal(countWords(doc(body)), 12);
});

test("links count their text, images and URLs don't, and wiki links count their label", () => {
  assert.equal(countWords(doc("Read [the paper](https://example.com/a-b) and ![diagram](x.png) at https://example.com today.")), 6);
  assert.equal(countWords(doc("See [[Agent Time]] and [[agent-time|human time]].")), 6);
});

test("bracketed writing markers and footnote references are not prose", () => {
  assert.equal(countWords(doc("Real words [TODO: write the ending] here.[^1]\n\n[visual: diagram of clocks]\n\n[^1]: Note text.")), 5);
});

test("reading time rounds to whole minutes with a one-minute floor", () => {
  assert.deepEqual(readingMetrics(doc("")), { words: 0, minutes: 0 });
  assert.deepEqual(readingMetrics(doc("Short.")), { words: 1, minutes: 1 });
  const words = Array.from({ length: WORDS_PER_MINUTE * 8 + 10 }, () => "word").join(" ");
  assert.deepEqual(readingMetrics(doc(words)), { words: WORDS_PER_MINUTE * 8 + 10, minutes: 8 });
});

test("counts a long document fast enough to run on every export", () => {
  const paragraph = "The quick brown fox jumps over the lazy dog, again and again. ".repeat(20);
  const source = doc(Array.from({ length: 400 }, () => paragraph).join("\n\n"));
  const start = performance.now();
  const { words } = readingMetrics(source);
  assert.equal(words, 400 * 20 * 12);
  assert.ok(performance.now() - start < 100, "a ~100k word document counts in under 100ms");
});

test("indented code fences are code, and reference links count their text but not their definitions", () => {
  const body = [
    "- A list item:",
    "",
    "  ```js",
    "  const hidden = 'not prose words here';",
    "  ```",
    "",
    "Read [the whole paper][paper] and [this one][].",
    "",
    "[paper]: https://example.com/paper \"Paper title\"",
  ].join("\n");
  // A list item (3) + Read the whole paper and this one (7)
  assert.equal(countWords(doc(body)), 10);
});
