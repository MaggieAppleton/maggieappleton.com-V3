import { linkDialogState$, readOnly$, realmPlugin, rootEditor$ } from "@mdxeditor/editor";
import { $isLinkNode } from "@lexical/link";
import { $isHeadingNode } from "@lexical/rich-text";
import {
	$createRangeSelection, $createTextNode, $getNodeByKey, $getRoot, $isElementNode, $isTextNode, $setSelection, UNDO_COMMAND,
} from "lexical";

import {
	collapseMarkerText, isEmptyLinkUrl, markerSpanIn, noteFootnoteParts, tidyRemoval,
} from "../../source/writing-markers.mjs";
import { $createFootnoteNode, $footnoteOf, $nextFootnoteId } from "./footnotes.mjs";

function $blockOf(node) {
	for (let current = node.getParent(); current; current = current.getParent()) {
		if ($isElementNode(current) && !current.isInline()) return current;
	}
	return null;
}

/**
 * Every text node in document order as one string, with a newline between
 * blocks so a marker never matches across paragraphs. Matches the rendered
 * text that `findMarkerRange` searches.
 */
export function $markerTextMap() {
	const pieces = [];
	let text = "";
	let lastBlock = null;
	for (const node of $getRoot().getAllTextNodes()) {
		const block = $blockOf(node)?.getKey() ?? null;
		if (pieces.length && block !== lastBlock) text += "\n";
		lastBlock = block;
		pieces.push({ key: node.getKey(), start: text.length, length: node.getTextContentSize() });
		text += node.getTextContent();
	}
	return { text, pieces };
}

/** A Lexical text point for an offset in the map. `end` prefers the earlier node at a boundary. */
function pointAt(map, offset, end = false) {
	for (const piece of map.pieces) {
		const pieceEnd = piece.start + piece.length;
		if (offset < piece.start) break;
		if (end ? offset > piece.start && offset <= pieceEnd : offset < pieceEnd) {
			return { key: piece.key, offset: offset - piece.start };
		}
		if (offset === pieceEnd && !end && piece === map.pieces.at(-1)) return { key: piece.key, offset: piece.length };
	}
	return null;
}

function $rangeSelection(map, start, end) {
	const from = pointAt(map, start);
	const to = pointAt(map, end, true);
	if (!from || !to) return null;
	const selection = $createRangeSelection();
	selection.anchor.set(from.key, from.offset, "text");
	selection.focus.set(to.key, to.offset, "text");
	return selection;
}

/** Find a scanned marker in the live editor. Returns `{ map, start, end }` or null. */
export function $locateMarker(item) {
	const map = $markerTextMap();
	const span = markerSpanIn(map.text, item);
	return span ? { map, ...span } : null;
}

/** The empty link a scanned `emptyLink` marker refers to, or null. */
export function $findEmptyLink(item) {
	const links = [];
	(function visit(node) {
		if ($isLinkNode(node) && isEmptyLinkUrl(node.getURL())
			&& collapseMarkerText(node.getTextContent()) === item.anchor) links.push(node);
		for (const child of node.getChildren?.() ?? []) visit(child);
	})($getRoot());
	return links[item.occurrence] ?? links[0] ?? null;
}

/**
 * Remove a bracketed marker or TODO word, tidying the space beside it.
 * Call inside editor.update(); returns true when something was removed.
 */
export function $resolveMarker(item) {
	const found = $locateMarker(item);
	if (!found) return false;
	const { start, end } = tidyRemoval(found.map.text, found.start, found.end, { kind: item.kind });
	const selection = $rangeSelection(found.map, start, end);
	if (!selection) return false;
	$setSelection(selection);
	selection.removeText();
	return true;
}

/** The node that begins at `offset`, splitting a text node there if needed. */
function $nodeStartingAt(map, offset) {
	const point = pointAt(map, offset);
	if (!point) return null;
	const node = $getRoot().getAllTextNodes().find((candidate) => candidate.getKey() === point.key);
	if (!node || point.offset === 0) return node ?? null;
	if (point.offset >= node.getTextContentSize()) return node.getNextSibling();
	return node.splitText(point.offset)[1];
}

/**
 * Turn `[note: …]` into `<Footnote idName={N}>…</Footnote>` where it stands,
 * keeping the note's links and formatting. Call inside editor.update(); returns
 * the footnote node, or throws with a reason the writer can read.
 */
export function $convertNoteToFootnote(item, { sourceText = "" } = {}) {
	const found = $locateMarker(item);
	if (!found) throw new Error("Not found on the page");
	const marker = found.map.text.slice(found.start, found.end);
	const parts = noteFootnoteParts(marker);
	if (!parts) throw new Error("This note has no closing bracket");
	const first = pointAt(found.map, found.start);
	const startNode = first && $getRoot().getAllTextNodes().find((node) => node.getKey() === first.key);
	if (!startNode) throw new Error("Not found on the page");
	if ($footnoteOf(startNode)) throw new Error("Footnotes cannot contain footnotes");
	if ($isHeadingNode(startNode.getTopLevelElement())) throw new Error("Headings cannot hold footnotes");
	// Split from the end backwards so earlier offsets stay valid.
	const offsets = [found.end, found.start + parts.innerEnd, found.start + parts.innerStart, found.start];
	const [, closer, innerFirst, opener] = offsets.map((offset) => $nodeStartingAt(found.map, offset));
	if (!$isTextNode(opener) || !$isTextNode(closer) || !opener.getParent()?.is(closer.getParent())) {
		throw new Error("This note spans formatting the editor can’t move");
	}
	const inner = [];
	for (let node = innerFirst; node && !node.is(closer); node = node.getNextSibling()) inner.push(node);
	if (innerFirst && !innerFirst.is(closer) && !inner.at(-1)?.getNextSibling()?.is(closer)) {
		throw new Error("This note spans formatting the editor can’t move");
	}
	// A footnote follows its claim directly, as the selection menu inserts it.
	const previous = opener.getPreviousSibling();
	if ($isTextNode(previous) && /\s$/u.test(previous.getTextContent())) {
		const trimmed = previous.getTextContent().trimEnd();
		if (trimmed) previous.setTextContent(trimmed);
		else previous.remove();
	}
	const footnote = $createFootnoteNode($nextFootnoteId(sourceText));
	opener.insertBefore(footnote);
	if (inner.length) footnote.append(...inner);
	else footnote.append($createTextNode(""));
	opener.remove();
	closer.remove();
	footnote.selectEnd();
	return footnote;
}

/** Put the caret at the end of an empty link's text. Returns the link, or null. */
export function $selectEmptyLink(item) {
	const link = $findEmptyLink(item);
	if (!link) return null;
	link.selectEnd();
	return link;
}

function scrollToKey(editor, key) {
	const element = key ? editor.getElementByKey(key) : null;
	if (!element) return;
	const { top, bottom } = element.getBoundingClientRect();
	const margin = window.innerHeight * 0.2;
	if (top < margin || bottom > window.innerHeight - margin) element.scrollIntoView({ block: "center", behavior: "auto" });
}

/**
 * Drawer actions on the live editor. Each runs as one undoable update, so
 * Cmd/Ctrl+Z (and History) restore the marker.
 */
export function createMarkerActionsPlugin({ sourceText = () => "" } = {}) {
	let realm;
	const plugin = realmPlugin({ postInit(current) { realm = current; } })();
	function writable() {
		const editor = realm?.getValue(rootEditor$);
		if (!editor) throw new Error("The editor is not ready");
		if (realm.getValue(readOnly$) || !editor.isEditable()) throw new Error("The article is read-only");
		return editor;
	}
	function run(editor, change, { keepFocus = false } = {}) {
		let result = null;
		let failure = null;
		editor.update(() => {
			try { result = change(); }
			catch (error) { failure = error; }
		// Drawer clicks leave focus in the drawer; only "Add URL" moves the caret on screen.
		}, { discrete: true, tag: keepFocus ? ["marker-action", "skip-dom-selection"] : "marker-action" });
		if (failure) throw failure;
		return result;
	}
	return {
		plugin,
		actions: {
			/** Remove the marker. Throws when it isn't on the page. */
			resolve(item) {
				const editor = writable();
				if (!run(editor, () => $resolveMarker(item), { keepFocus: true })) throw new Error("Not found on the page");
			},
			/** Convert a bracketed note to a numbered footnote and put the caret in it. */
			toFootnote(item) {
				const editor = writable();
				const key = run(editor, () => $convertNoteToFootnote(item, { sourceText: sourceText() }).getKey(),
					{ keepFocus: true });
				scrollToKey(editor, key);
				return key;
			},
			/** Put the caret in an empty link and open the link editor on its URL field. */
			addUrl(item) {
				const editor = writable();
				const key = run(editor, () => $selectEmptyLink(item)?.getKey() ?? null);
				if (!key) throw new Error("Not found on the page");
				scrollToKey(editor, key);
				// Open the form on this link by key, as MDXEditor's Cmd+K would on the caret.
				editor.focus(() => setTimeout(() => {
					const box = editor.getElementByKey(key)?.getBoundingClientRect();
					const link = editor.getEditorState().read(() => {
						const node = $getNodeByKey(key);
						return $isLinkNode(node) ? { title: node.getTitle() ?? "", text: node.getTextContent(),
							single: node.getChildrenSize() <= 1 } : null;
					});
					if (!box || !link) return;
					const withAnchorText = link.text.length > 0 && link.single;
					realm.pub(linkDialogState$, { type: "edit", initialUrl: "", url: "", title: link.title,
						text: withAnchorText ? link.text : "", withAnchorText, linkNodeKey: key,
						rectangle: { top: box.top, left: box.left, width: box.width, height: box.height } });
				}));
				return key;
			},
			/** Undo the last change, as Cmd/Ctrl+Z in the article would. */
			undo() {
				writable().dispatchCommand(UNDO_COMMAND, undefined);
			},
		},
	};
}
