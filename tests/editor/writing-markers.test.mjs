import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { countMarkersByKind, scanSourceMarkers } from "../../src/editor/source/writing-markers.mjs";

const doc = (body) => `---\ntitle: T\n---\n\n${body}\n`;
const kinds = (body) => scanSourceMarkers(doc(body)).map((item) => item.kind);

test("categorizes visual, citation, note, empty link and TODO markers", () => {
	const items = scanSourceMarkers(doc([
		"## First",
		"",
		"[visual: A scroll-driven chart.]",
		"",
		"Claim here [citation: find the study].",
		"",
		"\\[A research passage with [a link](https://example.com) inside.\\]",
		"",
		"What is [Don]() doing? TODO check this",
		"",
		"[Is this right?]",
	].join("\n")));
	assert.deepEqual(items.map((item) => item.kind), ["visual", "citation", "note", "emptyLink", "todo", "note"]);
	assert.equal(items[0].heading, "First");
	assert.equal(items[0].snippet, "A scroll-driven chart.");
	assert.equal(items[2].snippet, "A research passage with a link inside.");
	assert.equal(items[3].snippet, "Don");
	assert.equal(items[5].snippet, "Is this right?");
});

test("records source offsets, line and column", () => {
	const source = doc("Intro\n\nSee [citation: x] now.");
	const [item] = scanSourceMarkers(source);
	assert.equal(source.slice(item.start, item.end), "[citation: x]");
	assert.deepEqual([item.line, item.column], [7, 5]);
});

test("does not flag normal links, wiki links, footnotes, code or short tokens", () => {
	assert.deepEqual(kinds([
		"A [normal link](https://example.com) and [relative](lm-sketchbook).",
		"",
		"A [[wiki link]] and [[Some Note|alias]] and \\[[escaped wiki]].",
		"",
		"Quoted [sic] and [1] and `[inline code with spaces]`.",
		"",
		"A footnote[^1].",
		"",
		"[^1]: The definition.",
		"",
		"- [ ] task item",
	].join("\n")), []);
});

test("flags footnote references without a definition and TODO words", () => {
	assert.deepEqual(kinds("Missing[^9] here.\n\nFIXME: tighten."), ["todo", "todo"]);
	assert.deepEqual(kinds("Text.\n\n{/* TODO: cut */}"), ["todo"]);
});

test("does not double count a TODO inside a bracketed note", () => {
	assert.deepEqual(kinds("\\[TODO: find the source for this\\]"), ["note"]);
});

test("counts repeated markers by occurrence and reports counts", () => {
	const items = scanSourceMarkers(doc("[visual: same]\n\n[visual: same]"));
	assert.deepEqual(items.map((item) => item.occurrence), [0, 1]);
	assert.deepEqual(countMarkersByKind(items), { all: 2, visual: 2, note: 0, citation: 0, emptyLink: 0, todo: 0 });
});

test("returns null for source that does not parse", () => {
	assert.equal(scanSourceMarkers("no frontmatter"), null);
});

test("scans the real agent-time-human-time essay", () => {
	const source = readFileSync(new URL("../../src/content/notes/agent-time-human-time.mdx", import.meta.url), "utf8");
	const items = scanSourceMarkers(source);
	const counts = countMarkersByKind(items);
	assert.ok(counts.visual >= 6);
	assert.ok(counts.note >= 8);
	assert.ok(counts.emptyLink >= 5);
	assert.equal(counts.citation, 1);
	const factories = items.find((item) => item.snippet === "Software factories: companies?");
	assert.equal(factories.kind, "note");
	assert.equal(factories.heading, "A possible architecture");
	// Normal links inside research passages must not become their own items.
	assert.ok(!items.some((item) => item.snippet.includes("textile workers") && item.kind !== "note"));
	assert.ok(!items.some((item) => item.snippet.startsWith("orchestrator")));
	for (const item of items) assert.ok(item.end > item.start && item.line > 0);
});
