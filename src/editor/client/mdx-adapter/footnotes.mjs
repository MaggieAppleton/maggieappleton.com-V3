import { addComposerChild$, readOnly$, realmPlugin, rootEditor$, useCellValues, viewMode$ } from "@mdxeditor/editor";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext.js";
import { $isHeadingNode } from "@lexical/rich-text";
import {
	$applyNodeReplacement, $createTextNode, $getNodeByKey, $getRoot, $getSelection, $isRangeSelection,
	$isTextNode, COMMAND_PRIORITY_HIGH, KEY_BACKSPACE_COMMAND, KEY_DOWN_COMMAND,
} from "lexical";
import { TrashIcon } from "@phosphor-icons/react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { FOOTNOTE, footnoteAttributes, footnoteIdOf, footnoteIdsInSource, nextFootnoteId } from "../../source/footnotes.mjs";
import { Button } from "./link-menu-controls.mjs";
import { WritingJsxNode } from "./writing-jsx-node.mjs";

const h = React.createElement;

export function $isFootnoteNode(node) {
	return node instanceof WritingJsxNode && node.__name === FOOTNOTE;
}

/** The Footnote containing a node, or null. */
export function $footnoteOf(node) {
	for (let current = node; current; current = current.getParent()) {
		if ($isFootnoteNode(current)) return current;
	}
	return null;
}

/** One past every Footnote number on screen and in the given source text. */
export function $nextFootnoteId(sourceText = "") {
	const ids = footnoteIdsInSource(sourceText);
	(function visit(node) {
		if ($isFootnoteNode(node)) ids.push(footnoteIdOf(node.__attributes));
		for (const child of node.getChildren?.() ?? []) visit(child);
	})($getRoot());
	return nextFootnoteId(ids);
}

export function $createFootnoteNode(id) {
	return $applyNodeReplacement(new WritingJsxNode(FOOTNOTE, "mdxJsxTextElement", footnoteAttributes(id)));
}

/** Why a footnote cannot go at the current selection, or null when it can. */
export function $footnoteBlocked(selection = $getSelection()) {
	if (!$isRangeSelection(selection)) return "Place the caret in the article first";
	const node = selection.focus.getNode();
	if ($footnoteOf(node)) return "Footnotes cannot contain footnotes";
	if (node.getTopLevelElement && $isHeadingNode(node.getTopLevelElement())) return "Headings cannot hold footnotes";
	for (let current = node; current; current = current.getParent()) {
		if (current.getType() === "protected-source" || current.getType() === "code") return "This block is read-only";
		if ($isTextNode(current) && current.hasFormat("code")) return "Inline code cannot hold footnotes";
	}
	return null;
}

/**
 * Insert `<Footnote idName={N}>` after the selection (or at the caret) and put
 * the caret inside it. `content` fills it, for commands such as "Convert to
 * footnote". Call inside editor.update(); returns the new node, or throws.
 */
export function $insertFootnote({ content = "", sourceText = "" } = {}) {
	const selection = $getSelection();
	const blocked = $footnoteBlocked(selection);
	if (blocked) throw new Error(blocked);
	const footnote = $createFootnoteNode($nextFootnoteId(sourceText));
	if (!selection.isCollapsed()) {
		// After a selected phrase, the way a footnote marker follows its claim.
		const { key, offset, type } = selection.isBackward() ? selection.anchor : selection.focus;
		selection.anchor.set(key, offset, type);
		selection.focus.set(key, offset, type);
	}
	selection.insertNodes([footnote]);
	// A text node, even an empty one, keeps typed characters inside the footnote.
	const text = $createTextNode(content);
	footnote.append(text);
	text.select(content.length, content.length);
	return footnote;
}

/** Remove a footnote and its prose, leaving the caret where it stood. */
export function $removeFootnote(footnote) {
	if (!$isFootnoteNode(footnote)) throw new Error("Not a footnote");
	const previous = footnote.getPreviousSibling();
	const next = footnote.getNextSibling();
	const parent = footnote.getParent();
	footnote.remove();
	if ($isTextNode(previous)) previous.selectEnd();
	else if ($isTextNode(next)) next.selectStart();
	else parent?.selectEnd();
}

/** Run a footnote insert in its own update and focus it. Returns the new node key. */
export function insertFootnote(editor, options = {}) {
	let key = null;
	let failure = null;
	editor.update(() => {
		try { key = $insertFootnote(options).getKey(); }
		catch (error) { failure = error; }
	}, { discrete: true });
	if (failure) throw failure;
	editor.focus();
	return key;
}

export function removeFootnote(editor, key) {
	editor.update(() => {
		const node = $getNodeByKey(key);
		if ($isFootnoteNode(node)) $removeFootnote(node);
	}, { discrete: true });
	editor.focus();
}

function hasProtectedContent(node) {
	return node.getChildren?.().some((child) => child.getType() === "protected-source" || hasProtectedContent(child));
}

export const isFootnoteShortcut = (event) => (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey
	&& (event.code === "KeyF" || event.key?.toLowerCase() === "f");

function FootnoteControls({ sourceText }) {
	const [editor] = useLexicalComposerContext();
	const [readOnly, viewMode] = useCellValues(readOnly$, viewMode$);
	const [active, setActive] = useState(null);
	const frame = useRef(null);

	const refresh = useCallback(() => {
		if (readOnly || viewMode !== "rich-text") { setActive(null); return; }
		const found = editor.getEditorState().read(() => {
			const selection = $getSelection();
			if (!$isRangeSelection(selection)) return null;
			const footnote = $footnoteOf(selection.anchor.getNode());
			if (!footnote || !footnote.is($footnoteOf(selection.focus.getNode()))) return null;
			return { key: footnote.getKey(), id: footnoteIdOf(footnote.__attributes),
				removable: !hasProtectedContent(footnote) };
		});
		const root = editor.getRootElement();
		if (!found || !root?.contains(document.activeElement)) { setActive(null); return; }
		const element = editor.getElementByKey(found.key);
		// The site fixes margin notes at 1rem tall, so measure the prose itself.
		const slot = element?.querySelector(":scope > .footnote") ?? element;
		const range = slot ? document.createRange() : null;
		range?.selectNodeContents(slot);
		const content = range?.getBoundingClientRect();
		const box = content && (content.width || content.height) ? content : slot?.getBoundingClientRect();
		if (!box || (!box.width && !box.height)) { setActive(null); return; }
		// The page numbers footnotes with a CSS counter, so name the number the writer sees.
		const shown = [...document.querySelectorAll("#local-writing-editor .footnote-container")].indexOf(element) + 1;
		const width = 118;
		setActive({ ...found, shown: shown || null, top: Math.min(box.bottom + 4, window.innerHeight - 40),
			left: Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8)) });
	}, [editor, readOnly, viewMode]);

	useEffect(() => {
		const schedule = () => {
			cancelAnimationFrame(frame.current);
			frame.current = requestAnimationFrame(refresh);
		};
		const unregister = editor.registerUpdateListener(schedule);
		document.addEventListener("selectionchange", schedule);
		window.addEventListener("scroll", schedule, true);
		window.addEventListener("resize", schedule);
		return () => {
			unregister();
			document.removeEventListener("selectionchange", schedule);
			window.removeEventListener("scroll", schedule, true);
			window.removeEventListener("resize", schedule);
			cancelAnimationFrame(frame.current);
		};
	}, [editor, refresh]);

	useEffect(() => {
		if (!active) return undefined;
		const element = editor.getElementByKey(active.key);
		element?.classList.add("editor-footnote-active");
		return () => element?.classList.remove("editor-footnote-active");
	}, [active?.key, editor]);

	useEffect(() => {
		const unregisterKey = editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
			if (!isFootnoteShortcut(event) || readOnly || !editor.isEditable()) return false;
			event.preventDefault();
			try { insertFootnote(editor, { sourceText: sourceText() }); }
			catch { /* The shortcut does nothing where a footnote cannot go. */ }
			return true;
		}, COMMAND_PRIORITY_HIGH);
		// Backspace in an empty footnote removes it rather than leaving empty tags.
		const unregisterBackspace = editor.registerCommand(KEY_BACKSPACE_COMMAND, (event) => {
			const selection = $getSelection();
			if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
			const footnote = $footnoteOf(selection.anchor.getNode());
			if (!footnote || footnote.getTextContent() !== "" || hasProtectedContent(footnote)) return false;
			event?.preventDefault();
			$removeFootnote(footnote);
			return true;
		}, COMMAND_PRIORITY_HIGH);
		return () => { unregisterKey(); unregisterBackspace(); };
	}, [editor, readOnly, sourceText]);

	if (!active) return null;
	const root = editor.getRootElement()?.closest(".mdxeditor");
	if (!root) return null;
	return createPortal(h("div", {
		className: "editor-footnote-controls", "data-testid": "footnote-controls",
		style: { top: active.top, left: active.left }, role: "toolbar", "aria-label": `Footnote ${active.shown ?? ""}`.trim(), "data-id-name": active.id ?? undefined,
	},
	h("span", { className: "editor-footnote-controls-label" }, active.shown ? `Footnote ${active.shown}` : "Footnote"),
	h(Button, {
		variant: "ghost", size: "icon", title: active.removable ? "Remove footnote" : "This footnote holds read-only content",
		"aria-label": "Remove footnote", disabled: !active.removable,
		onMouseDown: (event) => event.preventDefault(),
		onClick: () => removeFootnote(editor, active.key),
	}, h(TrashIcon, { size: 15, "aria-hidden": true }))), root);
}

/** Footnote shortcut (Cmd/Ctrl+Shift+F), empty-footnote Backspace, and the focused-footnote toolbar. */
export function createFootnotePlugin({ sourceText = () => "" } = {}) {
	let realm;
	const plugin = realmPlugin({
		init(current) {
			current.pub(addComposerChild$, () => h(FootnoteControls, { sourceText }));
		},
		postInit(current) { realm = current; },
	})();
	return {
		plugin,
		/**
		 * Insert a footnote at the live selection and return its node key.
		 * `content` fills it. Numbering always reads the adapter's own sources;
		 * a read-only or non-editable editor is never changed.
		 */
		insert({ content = "" } = {}) {
			const editor = realm?.getValue(rootEditor$);
			if (!editor) throw new Error("Article editor is not ready");
			if (realm.getValue(readOnly$) || !editor.isEditable()) throw new Error("The article is read-only");
			return insertFootnote(editor, { content: String(content), sourceText: sourceText() });
		},
	};
}
