import assert from "node:assert/strict";
import test from "node:test";

import { $createLinkNode, LinkNode } from "@lexical/link";
import { $createHeadingNode, HeadingNode } from "@lexical/rich-text";
import { $createParagraphNode, $createTextNode, $getRoot, createEditor } from "lexical";

import {
	$convertNoteToFootnote, $findEmptyLink, $resolveMarker, $selectEmptyLink,
} from "../../src/editor/client/mdx-adapter/marker-actions.mjs";
import { $isFootnoteNode } from "../../src/editor/client/mdx-adapter/footnotes.mjs";
import { WritingJsxNode } from "../../src/editor/client/mdx-adapter/writing-jsx-node.mjs";
import { footnoteIdOf } from "../../src/editor/source/footnotes.mjs";
import {
	citationClaimFor, isEmptyLinkUrl, markerActions, markerSpanIn, noteFootnoteParts, scanSourceMarkers, tidyRemoval,
} from "../../src/editor/source/writing-markers.mjs";

const doc = (body) => `---\ntitle: T\n---\n\n${body}\n`;
const scan = (body) => scanSourceMarkers(doc(body));

/** A headless editor whose paragraphs are built from strings and `{ link, url }` / `{ bold }` pieces. */
function editorWith(paragraphs) {
	const editor = createEditor({ namespace: "marker-actions-test", nodes: [LinkNode, HeadingNode, WritingJsxNode],
		onError: (error) => { throw error; } });
	editor.update(() => {
		const root = $getRoot().clear();
		for (const paragraph of paragraphs) {
			const pieces = Array.isArray(paragraph) ? paragraph : [paragraph];
			const block = pieces[0]?.heading ? $createHeadingNode("h2") : $createParagraphNode();
			for (const piece of pieces) {
				if (typeof piece === "string") block.append($createTextNode(piece));
				else if (piece.heading) block.append($createTextNode(piece.heading));
				else if (piece.link !== undefined) block.append($createLinkNode(piece.url ?? "").append($createTextNode(piece.link)));
				else if (piece.bold) block.append($createTextNode(piece.bold).toggleFormat("bold"));
			}
			root.append(block);
		}
	}, { discrete: true });
	return editor;
}

function apply(editor, change) {
	let result;
	editor.update(() => { result = change(); }, { discrete: true });
	return result;
}

const paragraphs = (editor) => editor.getEditorState().read(() =>
	$getRoot().getChildren().map((block) => block.getTextContent()));

test("markerActions offers the right one-click actions per kind", () => {
	const items = scan([
		"[visual: chart] and [note to self here] and [citation: is it?] and [software]() TODO tidy",
		"",
		"See [^missing] here.",
	].join("\n"));
	assert.deepEqual(items.map((item) => [item.kind, markerActions(item)]), [
		["visual", ["resolve"]],
		["note", ["toFootnote", "resolve"]],
		["citation", ["findSources", "resolve"]],
		["emptyLink", ["addUrl"]],
		["todo", ["resolve"]],
		["todo", []],
	]);
	assert.equal(items[4].token, "TODO");
});

test("markerSpanIn finds bracketed markers to their balanced bracket and TODOs by word", () => {
	const text = "A [visual: a [nested] chart] here.\nTODO: fix this.";
	const [visual, todo] = scan("A [visual: a [nested] chart] here.\n\nTODO: fix this.");
	assert.equal(text.slice(...Object.values(markerSpanIn(text, visual))), "[visual: a [nested] chart]");
	assert.equal(text.slice(...Object.values(markerSpanIn(text, todo))), "TODO");
	assert.equal(text.slice(...Object.values(markerSpanIn(text, todo, { wholeTodo: true }))), "TODO: fix this.");
	assert.equal(markerSpanIn("nothing here", visual), null);
});

test("tidyRemoval keeps one space and takes a TODO's colon", () => {
	const cut = (text, start, end, kind) => {
		const span = tidyRemoval(text, start, end, { kind });
		return text.slice(0, span.start) + text.slice(span.end);
	};
	assert.equal(cut("Claim [note: x] here.", 6, 15), "Claim here.");
	assert.equal(cut("Claim [note: x].", 6, 15), "Claim.");
	assert.equal(cut("[note: x] Starts here.", 0, 9), "Starts here.");
	assert.equal(cut("Do this. TODO: fix the intro", 9, 13, "todo"), "Do this. fix the intro");
	assert.equal(cut("TODO — rewrite", 0, 4, "todo"), "rewrite");
});

test("noteFootnoteParts strips a note: prefix and surrounding space", () => {
	assert.deepEqual(noteFootnoteParts("[note: check  ]"), { innerStart: 7, innerEnd: 12, text: "check" });
	assert.deepEqual(noteFootnoteParts("[Is this right?]"), { innerStart: 1, innerEnd: 15, text: "Is this right?" });
	assert.equal(noteFootnoteParts("[unclosed"), null);
});

test("citationClaimFor takes the prose before the marker, or after it when the marker leads", () => {
	const sentence = "Teams now run software factories [citation: are they doing that?].";
	const start = sentence.indexOf("[");
	const end = sentence.indexOf("]") + 1;
	assert.deepEqual(citationClaimFor(sentence, start, end),
		{ start: 0, end: start - 1, text: "Teams now run software factories" });
	const leading = "[citation: source?] Most teams ship weekly.";
	assert.deepEqual(citationClaimFor(leading, 0, 19), { start: 20, end: 42, text: "Most teams ship weekly" });
	assert.equal(citationClaimFor("[citation: x].", 0, 13), null);
});

test("isEmptyLinkUrl treats blank and placeholder URLs as empty", () => {
	for (const url of ["", "  ", "https://", "#", undefined]) assert.equal(isEmptyLinkUrl(url), true, String(url));
	assert.equal(isEmptyLinkUrl("https://example.com"), false);
	assert.equal(isEmptyLinkUrl("/notes/x"), false);
});

test("$resolveMarker removes the marker and one neighbouring space, across formatting", () => {
	const [note, citation, todo] = scan("Claim [is **this** right?] here. More [citation: who said?].\n\nTODO: tidy the intro");
	const editor = editorWith([
		["Claim [is ", { bold: "this" }, " right?] here. More [citation: who said?]."],
		"TODO: tidy the intro",
	]);
	assert.equal(apply(editor, () => $resolveMarker(note)), true);
	assert.equal(apply(editor, () => $resolveMarker(citation)), true);
	assert.equal(apply(editor, () => $resolveMarker(todo)), true);
	assert.deepEqual(paragraphs(editor), ["Claim here. More.", "tidy the intro"]);
	assert.equal(apply(editor, () => $resolveMarker(note)), false, "a resolved marker is gone");
});

test("$resolveMarker picks the right occurrence of a repeated marker", () => {
	const items = scan("One [visual: map]. Two [visual: map].");
	const editor = editorWith(["One [visual: map]. Two [visual: map]."]);
	apply(editor, () => $resolveMarker(items[1]));
	assert.deepEqual(paragraphs(editor), ["One [visual: map]. Two."]);
});

test("$convertNoteToFootnote moves the note into a numbered footnote after its claim", () => {
	const [note] = scan("A claim [note: see [the paper](https://example.com) first] and more.");
	const editor = editorWith([["A claim [note: see ", { link: "the paper", url: "https://example.com" }, " first] and more."]]);
	const footnote = apply(editor, () => {
		const node = $convertNoteToFootnote(note, { sourceText: "<Footnote idName={3}>old</Footnote>" });
		return { id: footnoteIdOf(node.__attributes), text: node.getTextContent(),
			children: node.getChildren().map((child) => child.getType()) };
	});
	assert.deepEqual(footnote, { id: 4, text: "see the paper first", children: ["text", "link", "text"] });
	editor.getEditorState().read(() => {
		const block = $getRoot().getFirstChild();
		const kinds = block.getChildren().map((child) => $isFootnoteNode(child) ? "footnote" : child.getTextContent());
		assert.deepEqual(kinds, ["A claim", "footnote", " and more."]);
	});
});

test("$convertNoteToFootnote refuses headings and plain bracket text it cannot find", () => {
	const [note] = scan("## Title [check this heading]");
	const editor = editorWith([[{ heading: "Title [check this heading]" }]]);
	assert.throws(() => apply(editor, () => $convertNoteToFootnote(note)), /Headings cannot hold footnotes/u);
	const [other] = scan("Gone [note: not here]");
	assert.throws(() => apply(editorWith(["Nothing"]), () => $convertNoteToFootnote(other)), /Not found/u);
});

test("$findEmptyLink matches empty links by label and occurrence, not filled ones", () => {
	const items = scan("[factories]() and [factories](https://x.test) and [factories]()");
	assert.deepEqual(items.map((item) => item.kind), ["emptyLink", "emptyLink"]);
	const editor = editorWith([[{ link: "factories", url: "" }, " and ", { link: "factories", url: "https://x.test" },
		" and ", { link: "factories", url: "https://" }]]);
	const keys = editor.getEditorState().read(() => $getRoot().getFirstChild().getChildren()
		.filter((child) => child.getType() === "link").map((child) => child.getKey()));
	assert.equal(editor.getEditorState().read(() => $findEmptyLink(items[0])?.getKey()), keys[0]);
	assert.equal(editor.getEditorState().read(() => $findEmptyLink(items[1])?.getKey()), keys[2]);
	const selected = apply(editor, () => $selectEmptyLink(items[1])?.getKey());
	assert.equal(selected, keys[2]);
});
