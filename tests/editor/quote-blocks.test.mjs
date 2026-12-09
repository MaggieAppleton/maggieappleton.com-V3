import assert from "node:assert/strict";
import test from "node:test";
import { $createLinkNode, LinkNode } from "@lexical/link";
import { $createQuoteNode, $isQuoteNode, QuoteNode } from "@lexical/rich-text";
import {
	$createParagraphNode, $createRangeSelection, $createTextNode, $getRoot, $getSelection, $isTextNode,
	$setSelection, createEditor,
} from "lexical";

import {
	$unwrapAtQuoteStart, $unwrapQuotes, $wrapInQuote,
} from "../../src/editor/client/mdx-adapter/quote-blocks.mjs";
import { assertPermittedSourceChange } from "../../src/editor/server/validate-document.mjs";
import { createSourceDocument, serializeSourceDocument } from "../../src/editor/source/document.mjs";

// ---- Lexical transforms ----

function paragraph(...children) {
	const node = $createParagraphNode();
	node.append(...children.map((child) => typeof child === "string" ? $createTextNode(child) : child));
	return node;
}

function setup(build) {
	const editor = createEditor({ nodes: [QuoteNode, LinkNode], onError: (error) => { throw error; } });
	editor.update(() => $getRoot().append(...build()), { discrete: true });
	return editor;
}

function textNode(text) {
	const found = [];
	(function visit(node) {
		if ($isTextNode(node) && node.getTextContent() === text) found.push(node);
		for (const child of node.getChildren?.() ?? []) visit(child);
	})($getRoot());
	assert.equal(found.length, 1, `one text node reads ${text}`);
	return found[0];
}

function select(anchorText, anchorOffset, focusText = anchorText, focusOffset = anchorOffset) {
	const selection = $createRangeSelection();
	selection.anchor.set(textNode(anchorText).getKey(), anchorOffset, "text");
	selection.focus.set(textNode(focusText).getKey(), focusOffset, "text");
	$setSelection(selection);
	return selection;
}

function outline(editor) {
	return editor.getEditorState().read(() => $getRoot().getChildren().map((block) => $isQuoteNode(block)
		? { quote: block.getChildren().map((child) => child.getTextContent()) }
		: block.getTextContent()));
}

function run(editor, fn) {
	let result;
	editor.update(() => { result = fn(); }, { discrete: true });
	return result;
}

const sample = () => {
	const link = $createLinkNode("https://example.com");
	link.append($createTextNode("a link"));
	const italic = $createTextNode("italics");
	italic.toggleFormat("italic");
	const quote = $createQuoteNode();
	quote.append(paragraph("Quoted with ", link, " and ", italic, "."), paragraph("Second quoted."), paragraph("Third quoted."));
	return [paragraph("Before."), quote, paragraph("After.")];
};

test("a caret in a quote unwraps the whole quote, keeping links and italics", () => {
	const editor = setup(sample);
	run(editor, () => $unwrapQuotes(select("Second quoted.", 3)));
	assert.deepEqual(outline(editor), ["Before.", "Quoted with a link and italics.", "Second quoted.", "Third quoted.", "After."]);
	editor.getEditorState().read(() => {
		const first = $getRoot().getChildAtIndex(1);
		assert.equal(first.getChildAtIndex(1).getType(), "link");
		assert.equal(first.getChildAtIndex(1).getURL(), "https://example.com");
		assert.ok(textNode("italics").hasFormat("italic"));
	});
});

test("a selection inside a quote unwraps only the selected paragraphs", () => {
	const editor = setup(sample);
	run(editor, () => $unwrapQuotes(select("Second quoted.", 2, "Second quoted.", 8)));
	assert.deepEqual(outline(editor), ["Before.", { quote: ["Quoted with a link and italics."] }, "Second quoted.",
		{ quote: ["Third quoted."] }, "After."]);

	const leading = setup(sample);
	run(leading, () => $unwrapQuotes(select("Quoted with ", 0, "Second quoted.", 3)));
	assert.deepEqual(outline(leading), ["Before.", "Quoted with a link and italics.", "Second quoted.",
		{ quote: ["Third quoted."] }, "After."]);
});

test("wrapping quotes the selected paragraphs and merges a touched quote", () => {
	const single = setup(sample);
	run(single, () => $wrapInQuote(select("After.", 0, "After.", 5)));
	assert.deepEqual(outline(single).at(-1), { quote: ["After."] });

	const spanning = setup(sample);
	run(spanning, () => $wrapInQuote(select("Before.", 2, "Second quoted.", 4)));
	assert.deepEqual(outline(spanning), [{ quote: ["Before.", "Quoted with a link and italics.", "Second quoted.",
		"Third quoted."] }, "After."]);
});

test("unwrapping a shortcut quote with inline text yields a paragraph", () => {
	const editor = setup(() => {
		const quote = $createQuoteNode();
		quote.append($createTextNode("Typed after the shortcut."));
		return [quote];
	});
	run(editor, () => $unwrapQuotes(select("Typed after the shortcut.", 4)));
	assert.deepEqual(outline(editor), ["Typed after the shortcut."]);
	editor.getEditorState().read(() => assert.equal($getRoot().getFirstChild().getType(), "paragraph"));
});

test("Backspace unwraps only at the very start of a quote's first paragraph", () => {
	const editor = setup(sample);
	assert.equal(run(editor, () => $unwrapAtQuoteStart(select("Quoted with ", 3))), false);
	assert.equal(run(editor, () => $unwrapAtQuoteStart(select("Second quoted.", 0))), false);
	assert.equal(run(editor, () => $unwrapAtQuoteStart(select("Quoted with ", 0))), true);
	assert.deepEqual(outline(editor), ["Before.", "Quoted with a link and italics.",
		{ quote: ["Second quoted.", "Third quoted."] }, "After."]);
	editor.getEditorState().read(() => {
		const selection = $getSelection();
		assert.equal(selection.anchor.getNode().getTextContent(), "Quoted with ");
		assert.equal(selection.anchor.offset, 0);
	});
});

// ---- Saved MDX ----

const frontmatter = "---\ntitle: Quotes\ntype: note\nstartDate: 2026-12-08\nupdated: 2026-12-08\ngrowthStage: seedling\ndraft: true\n---\n\n";
const source = `${frontmatter}Before.\n\n> Quoted with [a link](https://example.com)\n> and *italics* across lines.\n>\n> Second quoted.\n>\n> Third quoted.\n\nAfter.\n`;

async function save(mutate) {
	const document = createSourceDocument(source);
	const body = structuredClone(document.body);
	mutate(body.children, body.children.findIndex((node) => node.type === "blockquote"));
	const candidate = serializeSourceDocument(document, { body });
	await assertPermittedSourceChange({ originalSource: source, candidateSource: candidate, record: { collection: "notes" } });
	return candidate.slice(frontmatter.length);
}

test("saving an unwrapped multi-paragraph quote leaves clean paragraphs", async () => {
	const saved = await save((children, index) => children.splice(index, 1, ...children[index].children));
	assert.equal(saved, "Before.\n\nQuoted with [a link](https://example.com)\nand *italics* across lines.\n\nSecond quoted.\n\nThird quoted.\n\nAfter.\n");
});

test("saving a partly unwrapped quote keeps the rest quoted", async () => {
	const first = await save((children, index) => children.splice(index, 0, children[index].children.shift()));
	assert.equal(first, "Before.\n\nQuoted with [a link](https://example.com)\nand *italics* across lines.\n\n> Second quoted.\n>\n> Third quoted.\n\nAfter.\n");
	const middle = await save((children, index) => {
		const [, second, third] = children[index].children;
		children[index].children.splice(1);
		children.splice(index + 1, 0, second, { type: "blockquote", children: [third] });
	});
	assert.equal(middle, "Before.\n\n> Quoted with [a link](https://example.com)\n> and *italics* across lines.\n\nSecond quoted.\n\n> Third quoted.\n\nAfter.\n");
});

test("saving wrapped paragraphs writes a fresh quote", async () => {
	const saved = await save((children) => children.splice(0, 1, { type: "blockquote", children: [children[0]] }));
	assert.ok(saved.startsWith("> Before.\n\n> Quoted with"));
	const roundTrip = createSourceDocument(frontmatter + saved).body.children;
	assert.deepEqual(roundTrip.map((node) => node.type), ["blockquote", "blockquote", "paragraph"]);
});
