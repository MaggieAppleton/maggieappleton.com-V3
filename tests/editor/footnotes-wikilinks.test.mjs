import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { createSourceDocument, serializeSourceDocument } from "../../src/editor/source/document.mjs";
import {
  footnoteAttributes, footnoteIdOf, footnoteIdsInSource, isNewFootnoteNode, nextFootnoteId,
} from "../../src/editor/source/footnotes.mjs";
import { assertPermittedSourceChange } from "../../src/editor/server/validate-document.mjs";
import { createDocumentIndex } from "../../src/editor/server/document-index.mjs";
import { buildWikiEntries, siteLookupText } from "../../src/editor/server/wiki-entries.mjs";
import { isWritableWikiTarget, wikiTokenSource } from "../../src/editor/source/wiki-token.mjs";
import { decodeWikiSource } from "../../src/utils/wikiLinkSource.mjs";
import { resolveWikiTarget, searchWikiEntries } from "../../src/editor/client/mdx-adapter/wiki-search.mjs";

const frontmatter = (type = "note") => [
  "---",
  'title: "Footnote contract"',
  'description: "A description"',
  `type: ${type}`,
  'startDate: "2026-09-24"',
  'updated: "2026-09-24"',
  "growthStage: seedling",
  "---",
  "",
].join("\n");

const note = `${frontmatter()}First paragraph with a claim.<Footnote idName={1}>An *authored* note.</Footnote> And more.

Second paragraph without notes.
`;

function find(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}

const paragraphWith = (body, text) => find(body, (node) => node.type === "paragraph"
  && node.children.some((child) => child.type === "text" && child.value.includes(text)));

const newFootnote = (id, children) => ({ type: "mdxJsxTextElement", name: "Footnote",
  attributes: footnoteAttributes(id), children });

async function validate(originalSource, candidateSource, collection = "notes") {
  await assertPermittedSourceChange({ originalSource, candidateSource, record: { collection } });
}

test("numbers a new footnote one past every number in the source, including id={N}", () => {
  const source = '<Footnote idName={2}>a</Footnote> <Footnote isClosed idName={7}>b</Footnote> <Footnote id={4}>c</Footnote>';
  assert.deepEqual(footnoteIdsInSource(source), [2, 7, 4]);
  assert.equal(nextFootnoteId(footnoteIdsInSource(source)), 8);
  assert.equal(nextFootnoteId([]), 1);
  assert.equal(footnoteIdOf(footnoteAttributes(3)), 3);
  assert.equal(footnoteIdOf([{ type: "mdxJsxAttribute", name: "id", value: { value: "5" } }]), 5);
  assert.ok(isNewFootnoteNode(newFootnote(9, [])));
  assert.ok(!isNewFootnoteNode({ ...newFootnote(9, []), name: "IntroParagraph" }));
});

test("writes a new footnote with formatted prose inside an existing paragraph", async () => {
  const document = createSourceDocument(note);
  const body = structuredClone(document.body);
  const paragraph = paragraphWith(body, "Second paragraph");
  paragraph.children[0].value = "Second paragraph";
  paragraph.children.push(newFootnote(2, [
    { type: "text", value: "See " },
    { type: "emphasis", children: [{ type: "text", value: "this" }] },
    { type: "text", value: " and " },
    { type: "strong", children: [{ type: "text", value: "that" }] },
    { type: "text", value: " at " },
    { type: "link", url: "https://example.com", children: [{ type: "text", value: "a link" }] },
    { type: "text", value: "." },
  ]), { type: "text", value: " without notes." });
  const saved = serializeSourceDocument(document, { body });
  assert.equal(saved, note.replace("Second paragraph without notes.",
    "Second paragraph<Footnote idName={2}>See *this* and **that** at [a link](https://example.com).</Footnote> without notes."));
  await validate(note, saved);
});

test("writes an empty new footnote and one typed into after it was inserted", async () => {
  const document = createSourceDocument(note);
  const body = structuredClone(document.body);
  paragraphWith(body, "Second paragraph").children.push(newFootnote(2, []));
  const empty = serializeSourceDocument(document, { body });
  assert.ok(empty.includes("Second paragraph without notes.<Footnote idName={2}></Footnote>\n"));
  await validate(note, empty);
});

test("removes an authored footnote without leaving its tags behind", async () => {
  const document = createSourceDocument(note);
  const body = structuredClone(document.body);
  const paragraph = paragraphWith(body, "First paragraph");
  // Lexical merges the text either side of a removed footnote into one node.
  const [before, , after] = paragraph.children;
  before.value += after.value;
  paragraph.children = [before];
  const saved = serializeSourceDocument(document, { body });
  assert.equal(saved, note.replace("<Footnote idName={1}>An *authored* note.</Footnote>", ""));
  assert.ok(!saved.includes("<Footnote") && !saved.includes("</Footnote>"));
  await validate(note, saved);
});

test("validation accepts editor footnotes but rejects other footnote wrappers", async () => {
  const added = note.replace("without notes.", "without notes.<Footnote idName={2}>New.</Footnote>");
  await validate(note, added);
  await validate(added, note); // removing it again
  // A new footnote may not reuse an authored number or add attributes.
  await assert.rejects(validate(note, note.replace("without notes.", "without notes.<Footnote idName={1}>Dup.</Footnote>")));
  await assert.rejects(validate(note, note.replace("without notes.", "without notes.<Footnote isClosed idName={2}>X.</Footnote>")));
  await assert.rejects(validate(note, note.replace("idName={1}", "idName={1} isClosed")));
  // Other writing components remain read-only.
  const intro = `${frontmatter()}<IntroParagraph>Intro.</IntroParagraph>\n`;
  await assert.rejects(validate(intro, intro.replace("<IntroParagraph>Intro.</IntroParagraph>", "Intro.")));
});

test("new wiki links serialize as exact [[Title]] without escaping", () => {
  const document = createSourceDocument(note);
  const body = structuredClone(document.body);
  const paragraph = paragraphWith(body, "Second paragraph");
  paragraph.children[0].value = "Second paragraph about ";
  paragraph.children.push({ type: "editorWikiLink", value: "[[Bidirectional Links]]" },
    { type: "text", value: " and [brackets] *stars*." });
  const saved = serializeSourceDocument(document, { body });
  assert.ok(saved.includes("Second paragraph about [[Bidirectional Links]] and \\[brackets] \\*stars\\*.\n"), saved);
  const reparsed = createSourceDocument(saved);
  const text = find(reparsed.body, (node) => node.type === "text" && node.value.includes("[[Bidirectional Links]]"));
  assert.equal(text.value, "Second paragraph about [[Bidirectional Links]] and [brackets] *stars*.");
  // Retargeting an existing token rewrites only its brackets' contents.
  const linked = `${frontmatter()}See [[Old Target]] here.\n`;
  const linkedDocument = createSourceDocument(linked);
  const linkedBody = structuredClone(linkedDocument.body);
  find(linkedBody, (node) => node.type === "text").value = "See [[New Target]] here.";
  assert.equal(serializeSourceDocument(linkedDocument, { body: linkedBody }), linked.replace("Old Target", "New Target"));
  // Unlinking leaves the plain words.
  find(linkedBody, (node) => node.type === "text").value = "See Old Target here.";
  assert.equal(serializeSourceDocument(linkedDocument, { body: linkedBody }), linked.replace("[[Old Target]]", "Old Target"));
});

test("wiki entries list the latest version once with picker fields", () => {
  const entries = buildWikiEntries([
    { collection: "notes", id: "cozy-web", data: { title: "The Cozy Web", growthStage: "budding", aliases: ["cozy web", "bad[alias]"] } },
    { collection: "essays", id: "thinking/v1", data: { title: "Thinking v1", description: "old", growthStage: "seedling", version: 1 } },
    { collection: "essays", id: "thinking/v2", data: { title: "Thinking v2", description: "new", growthStage: "evergreen", version: 2 } },
    { collection: "patterns", id: "command-bar", data: { title: "Command Bar", description: "Pattern", growthStage: "budding", aliases: ["Command Palette"] } },
    { collection: "talks", id: "a-talk", data: { title: "A Talk", description: "Talk", growthStage: "evergreen", draft: true } },
    { collection: "smidgeons", id: "x", data: { title: "Not linkable" } },
  ]);
  assert.deepEqual(entries.map((entry) => entry.title), ["A Talk", "Command Bar", "The Cozy Web", "Thinking v2"]);
  assert.deepEqual(entries[1], { title: "Command Bar", slug: "command-bar", collection: "patterns",
    growthStage: "budding", description: "Pattern", aliases: ["Command Palette"], draft: false,
    linkText: "Command Bar", linkNames: ["Command Bar", "Command Palette"] });
  assert.equal(entries[3].slug, "thinking");
  assert.deepEqual(entries[2].aliases, ["cozy web"]);
  assert.equal(entries[0].draft, true);
});

test("fuzzy search ranks prefixes, word starts, aliases and subsequences", () => {
  const entries = buildWikiEntries([
    { collection: "notes", id: "a", data: { title: "Bidirectional Links", growthStage: "budding" } },
    { collection: "notes", id: "b", data: { title: "Building a Second Brain", growthStage: "budding" } },
    { collection: "patterns", id: "c", data: { title: "Command Bar", growthStage: "budding", aliases: ["Command Palette"] } },
    { collection: "essays", id: "d", data: { title: "A Brief History of the Digital Garden", growthStage: "evergreen", aliases: ["garden history"] } },
  ]);
  assert.equal(searchWikiEntries(entries, "bidi")[0].entry.title, "Bidirectional Links");
  assert.equal(searchWikiEntries(entries, "palette")[0].entry.title, "Command Bar");
  assert.equal(searchWikiEntries(entries, "palette")[0].matched, "Command Palette");
  assert.equal(searchWikiEntries(entries, "dg garden")[0].entry.title, "A Brief History of the Digital Garden");
  assert.equal(searchWikiEntries(entries, "bsb")[0].entry.title, "Building a Second Brain");
  assert.deepEqual(searchWikiEntries(entries, "zzzz"), []);
  assert.equal(searchWikiEntries(entries, "").length, 4);
  assert.equal(resolveWikiTarget(entries, "garden HISTORY").title, "A Brief History of the Digital Garden");
  assert.equal(resolveWikiTarget(entries, "Command Bar").collection, "patterns");
  assert.equal(resolveWikiTarget(entries, "Nothing"), null);
});

test("the document index opens pattern entries", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-editor-patterns-"));
  try {
    const path = join(root, "src/content/patterns/command-bar.mdx");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${frontmatter("pattern")}Pattern prose.\n`);
    const index = createDocumentIndex({ projectRoot: root });
    await index.refresh();
    const record = await index.resolve("patterns:command-bar");
    assert.equal(record.collection, "patterns");
    assert.equal(record.previewUrl, "/command-bar");
    const source = await readFile(path, "utf8");
    await validate(source, source.replace("Pattern prose.", "Edited pattern prose."), "patterns");
    await assert.rejects(validate(source, source.replace('description: "A description"', 'description: ""'), "patterns"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("articles get Footnote from the shared component map, so no import is needed", async () => {
  const map = await readFile(new URL("../../src/components/mdx/component-map.mjs", import.meta.url), "utf8");
  assert.match(map, /import Footnote from "\.\/Footnote\.astro";/u);
  assert.match(map, /^\tFootnote,$/mu);
  const route = await readFile(new URL("../../src/pages/[...slug].astro", import.meta.url), "utf8");
  assert.match(route, /<Content components=\{mdxComponents\} \/>/u);
  const editor = await readFile(new URL("../../src/editor/routes/editor.astro", import.meta.url), "utf8");
  assert.match(editor, /<Content components=\{mdxComponents\} \/>/u);
});

const pageFrontmatter = `${frontmatter()}`;

test("titles with Markdown and MDX punctuation save as wiki links that parse back exactly", async () => {
  const titles = ["A *B*", "A {B}", "A &amp; B", "A & B", "A <B>", "Tick `code`", "100% ~sure~",
    "*start", "end*", "_lead", "snake_case_name", "a\\b", "Plain Title"];
  for (const title of titles) {
    const document = createSourceDocument(note);
    const body = structuredClone(document.body);
    const paragraph = paragraphWith(body, "Second paragraph");
    paragraph.children[0].value = "Second paragraph *see* ";
    paragraph.children.push({ type: "editorWikiLink", value: `[[${title}]]` }, { type: "text", value: " and *more*." });
    const saved = serializeSourceDocument(document, { body });
    const reparsed = createSourceDocument(saved);
    const texts = [];
    (function collect(node) {
      if (node.type === "text") texts.push(node.value);
      for (const child of node.children ?? []) collect(child);
    })(paragraphWith(reparsed.body, "Second paragraph"));
    assert.ok(texts.some((value) => value.includes(`[[${title}]]`)), `${title}: ${saved}`);
    await validate(note, saved);
  }
  // Plain titles stay unescaped, so the site's backlink index reads them as written.
  assert.equal(wikiTokenSource("[[snake_case_name]]"), "[[snake_case_name]]");
  assert.equal(wikiTokenSource("[[A *B*]]"), "[[A \\*B\\*]]");
  assert.equal(wikiTokenSource("[[A {B}]]"), "[[A \\{B}]]");
  assert.equal(wikiTokenSource("[[same]]", { escaped: true }), "\\[[same]]");
});

test("pages that share a title link by a name only they own, or not at all", () => {
  const page = (collection, id, data) => ({ collection, id, data: { growthStage: "budding", description: "d", ...data } });
  const entries = buildWikiEntries([
    // Pathnames sort /shared-essay before /shared-talk, so the essay owns the title.
    page("essays", "shared-essay", { title: "Shared Title", aliases: ["shared"] }),
    page("talks", "shared-talk", { title: "Shared Title", aliases: ["Shared Title (talk)"] }),
    page("talks", "shared-talk-2", { title: "Shared Title" }),
    // A static page's name beats any garden page.
    page("notes", "about-me", { title: "About Maggie Appleton", aliases: ["Me"] }),
    // A draft is checked as if published, without displacing a published page.
    page("notes", "a-draft", { title: "Shared Title", draft: true }),
  ], { staticPages: { "/about": { title: "About Maggie Appleton", description: "About" } } });
  const by = (slug) => entries.find((entry) => entry.slug === slug);
  assert.equal(by("shared-essay").linkText, "Shared Title");
  assert.deepEqual(by("shared-talk").linkNames, ["Shared Title (talk)"]);
  assert.equal(by("shared-talk").linkText, "Shared Title (talk)");
  assert.equal(by("shared-talk-2").linkText, null);
  assert.equal(by("about-me").linkText, "Me");
  // A draft never takes a name a published page already answers to.
  assert.equal(by("a-draft").linkText, null);

  const titles = searchWikiEntries(entries, "shared title").map(({ entry }) => entry.slug);
  assert.ok(!titles.includes("shared-talk-2"), "a page no name reaches is not offered");
  assert.ok(titles.includes("shared-talk"));
  assert.equal(resolveWikiTarget(entries, "shared title").slug, "shared-essay");
  assert.equal(resolveWikiTarget(entries, "Shared Title (talk)").slug, "shared-talk");
  assert.equal(resolveWikiTarget(entries, "About Maggie Appleton"), null);
});

test("validation rejects repeated new footnote numbers, nested footnotes and footnotes in headings", async () => {
  const twice = note.replace("without notes.", "without notes.<Footnote idName={2}>A.</Footnote> <Footnote idName={2}>B.</Footnote>");
  await assert.rejects(validate(note, twice), /changed/u);
  await validate(note, note.replace("without notes.", "without notes.<Footnote idName={2}>A.</Footnote> <Footnote idName={3}>B.</Footnote>"));
  const nested = note.replace("An *authored* note.", "An *authored* note.<Footnote idName={2}>Inner.</Footnote>");
  await assert.rejects(validate(note, nested), /heading or another footnote/u);
  const heading = `${pageFrontmatter}## A heading\n\nProse.\n`;
  await assert.rejects(validate(heading, heading.replace("## A heading", "## A heading<Footnote idName={1}>No.</Footnote>")),
    /heading or another footnote/u);
});

test("only names that survive the site's smartypants and quote folding are offered", () => {
  assert.equal(siteLookupText("Gas Town's Agent"), "Gas Town's Agent");
  assert.equal(siteLookupText("Wait..."), "Wait…");
  assert.equal(siteLookupText("A -- B"), "A — B");
  const page = (collection, id, data) => ({ collection, id, data: { growthStage: "budding", description: "d", ...data } });
  const entries = buildWikiEntries([
    // The index keeps the curly apostrophe, but the plugin straightens the link text.
    page("notes", "gastown", { title: "Gas Town’s Agent Patterns" }),
    page("notes", "gastown-alias", { title: "Gas Town’s Other Note", aliases: ["Gas Town's Other Note"] }),
    page("notes", "spread", { title: "JavaScript's ...spread Operator" }),
    page("notes", "quoted", { title: "Designing an “I Think You're Wrong” Button" }),
    page("notes", "plain", { title: "Plain Note's Title" }),
    page("notes", "draft-new", { title: "Fresh Draft Title", draft: true }),
    page("notes", "web", { title: "A Web Note", aliases: ["www.example.com", "http://example.com", "abc@example.com"] }),
  ], { staticPages: {} });
  const by = (slug) => entries.find((entry) => entry.slug === slug);
  assert.equal(by("gastown").linkText, null);
  // Its curly title works too: the site straightens it, then finds the straight alias.
  assert.deepEqual(by("gastown-alias").linkNames, ["Gas Town’s Other Note", "Gas Town's Other Note"]);
  assert.equal(by("spread").linkText, null);
  assert.equal(by("quoted").linkText, null);
  assert.equal(by("plain").linkText, "Plain Note's Title");
  assert.equal(by("draft-new").linkText, "Fresh Draft Title");
  assert.deepEqual(by("web").linkNames, ["A Web Note"]);
  assert.ok(!searchWikiEntries(entries, "gas town").some(({ entry }) => entry.slug === "gastown"));
});

test("URL-like targets are not wiki links, and escaped tokens decode for backlinks", () => {
  for (const target of ["www.example.com", "http://example.com", "abc@example.com"]) {
    assert.equal(isWritableWikiTarget(target), false, target);
    assert.throws(() => wikiTokenSource(`[[${target}]]`), /cannot be written/u);
  }
  assert.equal(isWritableWikiTarget("example dot com"), true);
  // generate-links.js reads tokens through the same decoder.
  assert.equal(decodeWikiSource("A \\*B\\* \\{C}"), "A *B* {C}");
  assert.equal(decodeWikiSource("x&#46;y &#x40; a\\b"), "x.y @ a\\b");
  assert.equal(decodeWikiSource("\\&#46;"), "&#46;");
});

test("validation rejects moving an authored footnote into a heading or a new footnote", async () => {
  const doc = `${frontmatter()}## A heading\n\nProse with a note.<Footnote idName={1}>Authored.</Footnote> More.\n`;
  await assert.rejects(validate(doc, doc
    .replace("## A heading", "## A heading<Footnote idName={1}>Authored.</Footnote>")
    .replace("<Footnote idName={1}>Authored.</Footnote> More.", " More.")), /heading or another footnote/u);
  await assert.rejects(validate(doc, doc.replace("<Footnote idName={1}>Authored.</Footnote>",
    "<Footnote idName={2}>New<Footnote idName={1}>Authored.</Footnote></Footnote>")), /heading or another footnote/u);
  // A footnote already written in a heading can stay there while other prose is edited.
  const legacy = `${frontmatter()}## Heading<Footnote idName={1}>Old.</Footnote>\n\nProse.\n`;
  await validate(legacy, legacy.replace("Prose.", "Edited prose."));
});

test("validation keeps a footnote written in a heading to that same heading", async () => {
  const legacy = `${frontmatter()}## First<Footnote idName={1}>Old.</Footnote>\n\nProse.\n\n## Second\n\nMore.\n`;
  // Staying put while its own text or the prose changes is fine.
  await validate(legacy, legacy.replace("Old.", "Edited note."));
  await validate(legacy, legacy.replace("More.", "More prose."));
  // Moving it into a different heading is not, nor across into another heading of the same text.
  await assert.rejects(validate(legacy, legacy
    .replace("## First<Footnote idName={1}>Old.</Footnote>", "## First")
    .replace("## Second", "## Second<Footnote idName={1}>Old.</Footnote>")), /heading or another footnote/u);
  const twins = `${frontmatter()}## Same<Footnote idName={1}>Old.</Footnote>\n\nA.\n\n## Same\n\nB.\n`;
  await assert.rejects(validate(twins, twins
    .replace("## Same<Footnote idName={1}>Old.</Footnote>", "## Same")
    .replace("## Same\n\nB.", "## Same<Footnote idName={1}>Old.</Footnote>\n\nB.")), /heading or another footnote/u);
});

test("a heading footnote's heading is known by where it sits, not by its text", async () => {
  // Review 5c312604: heading text was the identity, so renaming the heading
  // rejected a legitimate save and swapping two titles hid a moved footnote.
  const legacy = `${frontmatter()}Intro.\n\n## First<Footnote idName={1}>Old.</Footnote>\n\nAlpha prose.\n\n## Second\n\nBeta prose.\n`;
  // Renaming the heading that holds it is a normal edit.
  await validate(legacy, legacy.replace("## First<", "## A better first<"));
  await validate(legacy, legacy.replace("## First<", "## First, renamed<").replace("Alpha prose.", "Alpha prose, edited."));
  // So are headings added or removed elsewhere, and edits to the other heading.
  await validate(legacy, legacy.replace("Intro.", "Intro.\n\n## New opening"));
  await validate(legacy, legacy.replace("Beta prose.", "Beta prose.\n\n## Coda\n\nEnd."));
  await validate(legacy, legacy.replace("## Second\n\n", ""));
  await validate(legacy, legacy.replace("## Second", "## Second, renamed"));
  // Swapping the titles while moving the footnote to the other section is still a move.
  await assert.rejects(validate(legacy, legacy
    .replace("## First<Footnote idName={1}>Old.</Footnote>", "## Second")
    .replace("## Second\n\nBeta", "## First<Footnote idName={1}>Old.</Footnote>\n\nBeta")), /heading or another footnote/u);
  // As is moving it with a rename, or to a new heading in another section.
  await assert.rejects(validate(legacy, legacy
    .replace("## First<Footnote idName={1}>Old.</Footnote>", "## First")
    .replace("## Second", "## Second, renamed<Footnote idName={1}>Old.</Footnote>")), /heading or another footnote/u);
  await assert.rejects(validate(legacy, legacy
    .replace("## First<Footnote idName={1}>Old.</Footnote>", "## First")
    .replace("Beta prose.", "Beta prose.\n\n## Coda<Footnote idName={1}>Old.</Footnote>")), /heading or another footnote/u);
});

test("wiki links survive a reference definition with the same label", async () => {
  const colliding = `${frontmatter()}See [[Target]] and [[Other]] here.\n\n[Target]: https://example.com\n`;
  const document = createSourceDocument(colliding);
  const paragraph = paragraphWith(document.body, "See");
  // One text node, as without the definition, so the editor shows a wiki token.
  assert.deepEqual(paragraph.children.map((node) => [node.type, node.value]),
    [["text", "See [[Target]] and [[Other]] here."]]);
  assert.equal(find(document.body, (node) => node.type === "definition")?.url, "https://example.com");
  assert.equal(serializeSourceDocument(document, { body: structuredClone(document.body) }), colliding);
  // Editing around the authored token keeps it and the definition as written.
  const edited = structuredClone(document.body);
  paragraphWith(edited, "See").children[0].value = "Now see [[Target]] and [[Other]] here.";
  const editedSource = serializeSourceDocument(document, { body: edited });
  assert.equal(editedSource, colliding.replace("See", "Now see"));
  await validate(colliding, editedSource);
  // A new token is spelled so the label no longer matches the definition, and parses back as text.
  const added = structuredClone(document.body);
  const addedParagraph = paragraphWith(added, "See");
  addedParagraph.children = [{ type: "text", value: "Link " },
    { type: "editorWikiLink", value: "[[Target]]" }, { type: "text", value: " again." }];
  const saved = serializeSourceDocument(document, { body: added });
  assert.ok(saved.includes("Link [[&#84;arget]] again.\n\n[Target]: https://example.com\n"), saved);
  const reparsed = createSourceDocument(saved);
  assert.equal(paragraphWith(reparsed.body, "Link").children.length, 1);
  assert.equal(paragraphWith(reparsed.body, "Link").children[0].value, "Link [[Target]] again.");
  await validate(colliding, saved);
  assert.equal(wikiTokenSource("[[target]]", { definitions: new Set(["target"]) }), "[[&#116;arget]]");
  assert.equal(wikiTokenSource("[[Target]]", { definitions: new Set(["other"]) }), "[[Target]]");
  // An escaped bracket or a real reference link stays as authored.
  for (const source of [`${frontmatter()}See \\[[Target]] here.\n\n[Target]: https://example.com\n`,
    `${frontmatter()}See [Target] here.\n\n[Target]: https://example.com\n`]) {
    assert.ok(find(createSourceDocument(source).body, (node) => node.type === "linkReference"), source);
  }
});
