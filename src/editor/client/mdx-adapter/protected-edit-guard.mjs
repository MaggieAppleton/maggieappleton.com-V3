import { useEffect } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext.js";
import {
	$getSelection, $isElementNode, $isNodeSelection, $isRangeSelection, $isTextNode,
	COMMAND_PRIORITY_CRITICAL, CONTROLLED_TEXT_INSERTION_COMMAND, CUT_COMMAND,
	DELETE_CHARACTER_COMMAND, DELETE_LINE_COMMAND, DELETE_WORD_COMMAND,
	DROP_COMMAND, FORMAT_TEXT_COMMAND, INSERT_LINE_BREAK_COMMAND, INSERT_PARAGRAPH_COMMAND,
	KEY_BACKSPACE_COMMAND, KEY_DELETE_COMMAND, KEY_ENTER_COMMAND, PASTE_COMMAND, REMOVE_TEXT_COMMAND,
} from "lexical";
import { isTalkSlide } from "../../source/writing-components.mjs";
import { $paragraphAtQuoteStart } from "./quote-blocks.mjs";

const isProtectedNode = (node) => node?.getType?.() === "protected-source";

function edgeLeaf(node, backward) {
	while ($isElementNode(node)) node = backward ? node.getLastChild() : node.getFirstChild();
	return node;
}

function adjacentLeaf(point, backward) {
	let node = point.getNode();
	if ($isTextNode(node)) {
		if (backward ? point.offset > 0 : point.offset < node.getTextContentSize()) return null;
	} else if ($isElementNode(node)) {
		const child = node.getChildAtIndex(point.offset + (backward ? -1 : 0));
		if (child) return edgeLeaf(child, backward);
	}
	while (node) {
		const sibling = backward ? node.getPreviousSibling() : node.getNextSibling();
		if (sibling) return edgeLeaf(sibling, backward);
		node = node.getParent();
	}
	return null;
}

function wouldTouchProtected(backward = false) {
	const selection = $getSelection();
	if ($isNodeSelection(selection)) return selection.getNodes().some(isProtectedNode);
	if (!$isRangeSelection(selection)) return false;
	if (!selection.isCollapsed()) return selection.getNodes().some(isProtectedNode);
	return isProtectedNode(adjacentLeaf(selection.anchor, backward));
}

const isTalkSlideNode = (node) => node?.getType?.() === "writing-jsx"
	&& isTalkSlide({ name: node.__name, attributes: node.__attributes });

function slideKeyOf(node) {
	for (let current = node; current; current = current.getParent()) {
		if (isTalkSlideNode(current)) return current.getKey();
	}
	return null;
}

/**
 * A range that reaches beyond one talk slide: from one slide into another, between
 * a slide and the prose around it, or around whole slides from outside them.
 */
function rangeSpansSlides(selection) {
	if (!$isRangeSelection(selection) || selection.isCollapsed()) return false;
	const slide = slideKeyOf(selection.anchor.getNode());
	return slideKeyOf(selection.focus.getNode()) !== slide
		|| selection.getNodes().some((node) => slideKeyOf(node) !== slide);
}

/**
 * Talk slides are fixed source blocks. Deleting at a slide's edge would merge its
 * writing into the next slide and leave an empty slide for Lexical to remove.
 */
function wouldCrossSlide(backward = false) {
	const selection = $getSelection();
	if (!$isRangeSelection(selection)) return false;
	if (!selection.isCollapsed()) return rangeSpansSlides(selection);
	const neighbour = adjacentLeaf(selection.anchor, backward);
	return neighbour !== null && slideKeyOf(neighbour) !== slideKeyOf(selection.anchor.getNode());
}

function wouldReplaceProtected() {
	const selection = $getSelection();
	if ($isNodeSelection(selection)) return selection.getNodes().some(isProtectedNode);
	return $isRangeSelection(selection) && !selection.isCollapsed()
		&& selection.getNodes().some(isProtectedNode);
}

// Shift+Arrow can leave the browser selection inside a component's DOM while Lexical still reports plain text.
function domSelectionInProtected() {
	const selection = globalThis.getSelection?.();
	if (!selection || selection.isCollapsed) return false;
	return [selection.anchorNode, selection.focusNode].some((node) =>
		(node?.nodeType === 1 ? node : node?.parentElement)?.closest?.(".editor-protected-node"));
}

const PROTECTED_MESSAGE = "This component is read-only. Move the caret outside it to keep writing.";
const SLIDE_MESSAGE = "Each slide keeps its own writing. Edit one slide at a time.";

function reportBlocked(detail = PROTECTED_MESSAGE) {
	window.dispatchEvent(new CustomEvent("local-editor-protected-edit", { detail }));
}

/** Formatting across a read-only component would wrap it in markup the source cannot hold. */
export function registerFormatGuard(editor, report = reportBlocked) {
	return editor.registerCommand(FORMAT_TEXT_COMMAND, () => {
		if (!wouldReplaceProtected() && !domSelectionInProtected()) return false;
		report();
		return true;
	}, COMMAND_PRIORITY_CRITICAL);
}

/**
 * Keep Lexical transactions from removing the live Astro DOM of protected MDX,
 * or from merging writing across talk slides.
 */
export function registerProtectedEditGuard(editor, report = reportBlocked) {
	const cleanups = [];
	function guard(command, direction) {
		cleanups.push(editor.registerCommand(command, (event) => {
			const backward = typeof direction === "function" ? direction(event) : direction;
			// Backspace there unwraps the quote (quote-blocks.mjs) and leaves the block before it alone.
			if (command === KEY_BACKSPACE_COMMAND && $paragraphAtQuoteStart($getSelection())) return false;
			const protectedEdit = wouldTouchProtected(backward);
			if (!protectedEdit && !wouldCrossSlide(backward)) return false;
			event?.preventDefault?.();
			report(protectedEdit ? PROTECTED_MESSAGE : SLIDE_MESSAGE);
			return true;
		}, COMMAND_PRIORITY_CRITICAL));
	}
	guard(KEY_BACKSPACE_COMMAND, true);
	guard(KEY_DELETE_COMMAND, false);
	guard(DELETE_CHARACTER_COMMAND, (backward) => backward);
	guard(DELETE_WORD_COMMAND, (backward) => backward);
	guard(DELETE_LINE_COMMAND, (backward) => backward);
	guard(REMOVE_TEXT_COMMAND, (event) => event?.inputType?.includes("Backward") ?? false);
	// Enter arrives as KEY_ENTER_COMMAND from keydown, or straight as an insert
	// command from beforeinput; either replaces the selection before splitting it.
	const splits = new Set([KEY_ENTER_COMMAND, INSERT_PARAGRAPH_COMMAND, INSERT_LINE_BREAK_COMMAND]);
	for (const command of [CUT_COMMAND, PASTE_COMMAND, CONTROLLED_TEXT_INSERTION_COMMAND, ...splits]) {
		cleanups.push(editor.registerCommand(command, (event) => {
			const protectedEdit = !splits.has(command) && wouldReplaceProtected();
			if (!protectedEdit && !rangeSpansSlides($getSelection())) return false;
			event?.preventDefault?.();
			report(protectedEdit ? PROTECTED_MESSAGE : SLIDE_MESSAGE);
			return true;
		}, COMMAND_PRIORITY_CRITICAL));
	}
	cleanups.push(registerFormatGuard(editor, report));
	cleanups.push(editor.registerCommand(DROP_COMMAND, (event) => {
		event.preventDefault();
		report(PROTECTED_MESSAGE);
		return true;
	}, COMMAND_PRIORITY_CRITICAL));
	return () => cleanups.forEach((cleanup) => cleanup());
}

export function ProtectedEditGuard() {
	const [editor] = useLexicalComposerContext();
	useEffect(() => registerProtectedEditGuard(editor), [editor]);
	return null;
}
