import { addComposerChild$, realmPlugin } from "@mdxeditor/editor";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext.js";
import { $createQuoteNode, $isQuoteNode } from "@lexical/rich-text";
import {
	$createParagraphNode, $getSelection, $isElementNode, $isRangeSelection, $isRootNode,
	COMMAND_PRIORITY_HIGH, KEY_BACKSPACE_COMMAND,
} from "lexical";
import React, { useEffect } from "react";

export function $quoteOf(node) {
	for (let current = node; current && !$isRootNode(current); current = current.getParent()) {
		if ($isQuoteNode(current)) return current;
	}
	return null;
}

function $childOf(node, parent) {
	let current = node;
	while (current && !current.getParent()?.is(parent)) current = current.getParent();
	return current;
}

// The Markdown shortcut "> " puts text straight into a quote. Give each run of
// inline content its own paragraph so unwrapping always yields paragraphs.
function $normalizeQuote(quote) {
	let paragraph = null;
	for (const child of quote.getChildren()) {
		if ($isElementNode(child) && !child.isInline()) {
			paragraph = null;
			continue;
		}
		if (!paragraph) {
			paragraph = $createParagraphNode();
			child.insertBefore(paragraph);
		}
		paragraph.append(child);
	}
}

function selectionNodes(selection) {
	return [selection.anchor.getNode(), selection.focus.getNode(), ...selection.getNodes()];
}

/** Quotes the selection touches, in document order. */
export function $selectedQuotes(selection) {
	const quotes = [];
	for (const node of selectionNodes(selection)) {
		const quote = $quoteOf(node);
		if (quote && !quotes.some((known) => known.is(quote))) quotes.push(quote);
	}
	return quotes.sort((a, b) => a.isBefore(b) ? -1 : 1);
}

/**
 * Move the selected paragraphs of each touched quote out to the top level.
 * A collapsed caret unwraps its whole quote. Unselected paragraphs stay quoted.
 */
export function $unwrapQuotes(selection) {
	const collapsed = selection.isCollapsed();
	for (const quote of $selectedQuotes(selection)) {
		$normalizeQuote(quote);
		const children = quote.getChildren();
		const nodes = selectionNodes(selection);
		const touched = children.map((child) => collapsed
			|| nodes.some((node) => child.is(node) || child.isParentOf(node)));
		const first = touched.indexOf(true);
		const last = touched.lastIndexOf(true);
		if (first === -1) continue;
		const moving = children.slice(first, last + 1);
		const after = children.slice(last + 1);
		if (first === 0) {
			// The original quote keeps what follows, so its authored source survives.
			for (const child of moving) quote.insertBefore(child);
		} else {
			let reference = quote;
			for (const child of moving) {
				reference.insertAfter(child);
				reference = child;
			}
			if (after.length) {
				const rest = $createQuoteNode();
				reference.insertAfter(rest);
				rest.append(...after);
			}
		}
		if (quote.getChildrenSize() === 0) quote.remove();
	}
}

/** Wrap the top-level blocks from the first to the last selected one in a single quote. */
export function $wrapInQuote(selection) {
	const blocks = selectionNodes(selection).map((node) => $isRootNode(node) ? null : node.getTopLevelElement())
		.filter(Boolean).sort((a, b) => a.isBefore(b) ? -1 : 1);
	if (!blocks.length) return;
	const [first, last] = [blocks[0], blocks.at(-1)];
	const range = [first];
	for (let node = first; !node.is(last);) {
		node = node.getNextSibling();
		if (!node) break;
		range.push(node);
	}
	const quote = $createQuoteNode();
	first.insertBefore(quote);
	for (const block of range) {
		if ($isQuoteNode(block)) {
			$normalizeQuote(block);
			quote.append(...block.getChildren());
			block.remove();
		} else quote.append(block);
	}
}

/** The first paragraph of the caret's quote, when a collapsed caret sits at its very start. */
export function $paragraphAtQuoteStart(selection) {
	if (!$isRangeSelection(selection) || !selection.isCollapsed() || selection.anchor.offset !== 0) return null;
	const node = selection.anchor.getNode();
	const quote = $quoteOf(node);
	if (!quote) return null;
	const block = $childOf(node, quote);
	if (!block || !block.is(quote.getFirstChild())) return null;
	for (let current = node; !current.is(block); current = current.getParent()) {
		if (current.getPreviousSibling()) return null;
	}
	return { quote, block };
}

/** Backspace at the start of a quote's first paragraph moves that paragraph out of the quote. */
export function $unwrapAtQuoteStart(selection) {
	const start = $paragraphAtQuoteStart(selection);
	if (!start) return false;
	const { quote } = start;
	$normalizeQuote(quote);
	const block = quote.getFirstChild();
	quote.insertBefore(block);
	if (quote.getChildrenSize() === 0) quote.remove();
	if ($isElementNode(block)) block.selectStart();
	return true;
}

function QuoteBackspace() {
	const [editor] = useLexicalComposerContext();
	useEffect(() => editor.registerCommand(KEY_BACKSPACE_COMMAND, (event) => {
		if (!$unwrapAtQuoteStart($getSelection())) return false;
		event?.preventDefault?.();
		return true;
	}, COMMAND_PRIORITY_HIGH), [editor]);
	return null;
}

export function createQuoteBackspacePlugin() {
	return realmPlugin({
		init(realm) { realm.pub(addComposerChild$, () => React.createElement(QuoteBackspace)); },
	})();
}
