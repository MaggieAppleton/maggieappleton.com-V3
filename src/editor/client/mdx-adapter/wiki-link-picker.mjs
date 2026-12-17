import { addComposerChild$, readOnly$, realmPlugin, useCellValues, viewMode$ } from "@mdxeditor/editor";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext.js";
import {
	$applyNodeReplacement, $createTextNode, $getNearestNodeFromDOMNode, $getNodeByKey, $getSelection,
	$isRangeSelection, $isTextNode, COMMAND_PRIORITY_CRITICAL, KEY_ARROW_DOWN_COMMAND, KEY_ARROW_UP_COMMAND,
	KEY_ENTER_COMMAND, KEY_ESCAPE_COMMAND, KEY_TAB_COMMAND,
} from "lexical";
import { ArrowSquareOut, LinkBreak, MagnifyingGlass } from "@phosphor-icons/react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "./link-menu-controls.mjs";
import { LiteralWikiTextNode, WikiLinkTextNode } from "./wiki-link-node.mjs";
import { loadWikiEntries, resolveWikiTarget, searchWikiEntries } from "./wiki-search.mjs";

const h = React.createElement;
const OPENER = /\[\[([^\[\]\n]{0,80})$/u;
const EDGE = 12;
const PICKER_WIDTH = 340;
const PICKER_HEIGHT = 300;
const COLLECTION_LABELS = { notes: "Note", essays: "Essay", patterns: "Pattern", talks: "Talk" };

function useWikiEntries(wanted) {
	const [state, setState] = useState({ entries: null, error: null });
	useEffect(() => {
		if (!wanted || state.entries) return undefined;
		let live = true;
		loadWikiEntries().then((entries) => { if (live) setState({ entries, error: null }); },
			(error) => { if (live) setState({ entries: null, error: error.message }); });
		return () => { live = false; };
	}, [wanted, state.entries]);
	return state;
}

/** A link's place, kept clear of the viewport edges. */
function placeBelow(rect, width, height) {
	const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE));
	const below = rect.bottom + 6;
	const top = below + height <= window.innerHeight - EDGE || rect.top - height - 6 < EDGE
		? below : rect.top - height - 6;
	return { left, top: Math.max(EDGE, top) };
}

function caretRect() {
	const native = window.getSelection();
	const range = native?.rangeCount ? native.getRangeAt(0) : null;
	const rect = range?.getClientRects()[0] ?? range?.getBoundingClientRect();
	return rect && (rect.height || rect.width) ? rect : null;
}

function Meta({ entry }) {
	return h("span", { className: "editor-wiki-meta" },
		COLLECTION_LABELS[entry.collection] ?? entry.collection,
		entry.growthStage ? h("span", { "data-stage": entry.growthStage }, ` · ${entry.growthStage}`) : null,
		entry.draft ? " · draft" : null);
}

function EntryList({ id, results, active, onPick, onHover }) {
	const listRef = useRef(null);
	useEffect(() => {
		listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
	}, [active]);
	return h("ul", { ref: listRef, id, role: "listbox", className: "editor-wiki-list" },
		results.map(({ entry, matched }, index) => h("li", {
			key: `${entry.collection}:${entry.slug}`, id: `${id}-${index}`, role: "option",
			"aria-selected": index === active, className: "editor-wiki-option",
			onMouseDown: (event) => event.preventDefault(),
			onMouseMove: () => onHover(index),
			onClick: () => onPick(entry),
		},
		h("span", { className: "editor-wiki-option-title" }, entry.title),
		h("span", { className: "editor-wiki-option-detail" },
			h(Meta, { entry }),
			entry.linkText !== entry.title
				? h("span", { className: "editor-wiki-alias" }, ` · links as “${entry.linkText}”`)
				: matched !== entry.title ? h("span", { className: "editor-wiki-alias" }, ` · “${matched}”`) : null),
		entry.description ? h("span", { className: "editor-wiki-option-description" }, entry.description) : null)));
}

function Status({ children }) {
	return h("p", { className: "editor-wiki-status", role: "status" }, children);
}

function listBody({ entries, error, query, results, active, setActive, pick, id }) {
	if (error) return h(Status, null, "Garden entries are unavailable. Keep typing to write a plain [[link]].");
	if (!entries) return h(Status, null, "Loading the garden…");
	if (!results.length) return h(Status, null, `Nothing in the garden matches “${query}”.`);
	return h(EntryList, { id, results, active, onPick: pick, onHover: setActive });
}

/** Read the `[[query` before a collapsed caret in plain text, or null. */
function $openerAtCaret() {
	const selection = $getSelection();
	if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null;
	const node = selection.anchor.getNode();
	if (!$isTextNode(node) || node instanceof WikiLinkTextNode || node instanceof LiteralWikiTextNode
		|| node.hasFormat("code")) return null;
	for (let parent = node.getParent(); parent; parent = parent.getParent()) {
		if (parent.getType() === "protected-source") return null;
	}
	const offset = selection.anchor.offset;
	const match = OPENER.exec(node.getTextContent().slice(0, offset));
	if (!match) return null;
	return { key: node.getKey(), start: match.index, end: offset, query: match[1],
		signature: `${node.getKey()}:${match.index}` };
}

/** Replace `[[query` (and a typed `]]`) with a wiki token and put the caret after it. */
export function $insertWikiLink(opener, title) {
	const node = $getNodeByKey(opener.key);
	if (!$isTextNode(node)) return null;
	const text = node.getTextContent();
	const end = text.slice(opener.end, opener.end + 2) === "]]" ? opener.end + 2 : opener.end;
	const parts = node.splitText(opener.start, end);
	const target = parts[opener.start > 0 ? 1 : 0];
	const wiki = $applyNodeReplacement(new WikiLinkTextNode(`[[${title}]]`));
	wiki.setFormat(target.getFormat()).setStyle(target.getStyle());
	target.replace(wiki);
	// Leave the caret after the space that follows the link, adding one before a
	// word, as autocompletes do. A caret on the token's edge lets Chrome type
	// into the token itself, which garbles fast typing.
	const next = wiki.getNextSibling();
	const following = $isTextNode(next) ? next.getTextContent() : "";
	if (/^\s/u.test(following)) next.select(1, 1);
	else if (/^[\p{L}\p{N}]/u.test(following)) {
		next.setTextContent(` ${following}`);
		next.select(1, 1);
	} else wiki.selectEnd();
	return wiki;
}

function WikiPicker() {
	const [editor] = useLexicalComposerContext();
	const [readOnly, viewMode] = useCellValues(readOnly$, viewMode$);
	const [opener, setOpener] = useState(null);
	const [active, setActive] = useState(0);
	const dismissed = useRef(null);
	const frame = useRef(null);
	const { entries, error } = useWikiEntries(Boolean(opener));
	const results = useMemo(() => opener && entries ? searchWikiEntries(entries, opener.query) : [],
		[entries, opener?.query]);
	const state = useRef({});
	state.current = { opener, results, active };

	const refresh = useCallback(() => {
		if (readOnly || viewMode !== "rich-text" || !editor.getRootElement()?.contains(document.activeElement)) {
			setOpener(null);
			return;
		}
		const found = editor.getEditorState().read($openerAtCaret);
		if (!found) { dismissed.current = null; setOpener(null); return; }
		if (dismissed.current === found.signature) { setOpener(null); return; }
		dismissed.current = null;
		const rect = caretRect();
		if (!rect) { setOpener(null); return; }
		setOpener((previous) => {
			if (previous?.query !== found.query) setActive(0);
			return { ...found, ...placeBelow(rect, PICKER_WIDTH, PICKER_HEIGHT) };
		});
	}, [editor, readOnly, viewMode]);

	useEffect(() => {
		const schedule = () => {
			cancelAnimationFrame(frame.current);
			frame.current = requestAnimationFrame(refresh);
		};
		const unregister = editor.registerUpdateListener(({ editorState }) => {
			// Forget an Esc dismissal as soon as its `[[` is gone, before the frame
			// refresh: deleting and retyping `[[` in one frame must reopen the picker.
			if (dismissed.current && editorState.read($openerAtCaret)?.signature !== dismissed.current) {
				dismissed.current = null;
			}
			schedule();
		});
		document.addEventListener("selectionchange", schedule);
		window.addEventListener("resize", schedule);
		window.addEventListener("scroll", schedule, true);
		return () => {
			unregister();
			document.removeEventListener("selectionchange", schedule);
			window.removeEventListener("resize", schedule);
			window.removeEventListener("scroll", schedule, true);
			cancelAnimationFrame(frame.current);
		};
	}, [editor, refresh]);

	const pick = useCallback((entry) => {
		const current = state.current.opener;
		if (!current) return;
		// The name that the site resolves to this page, which may be an alias.
		// The picker's opener refreshes on the next frame, so a key typed just
		// before Enter may not be in it yet. Read the `[[query` at the caret now,
		// or that last letter would be left behind after the link.
		editor.update(() => {
			const live = $openerAtCaret();
			$insertWikiLink(live?.signature === current.signature ? live : current, entry.linkText);
		}, { discrete: true });
		setOpener(null);
		editor.focus();
	}, [editor]);

	useEffect(() => {
		const when = (handler) => (event) => {
			if (!state.current.opener) return false;
			return handler(event);
		};
		const stop = (event) => { event?.preventDefault(); event?.stopPropagation(); return true; };
		const move = (step) => when((event) => {
			const count = state.current.results.length;
			if (!count) return false;
			setActive((index) => (index + step + count) % count);
			return stop(event);
		});
		const choose = when((event) => {
			const entry = state.current.results[state.current.active]?.entry;
			if (!entry) return false;
			pick(entry);
			return stop(event);
		});
		const unregister = [
			editor.registerCommand(KEY_ARROW_DOWN_COMMAND, move(1), COMMAND_PRIORITY_CRITICAL),
			editor.registerCommand(KEY_ARROW_UP_COMMAND, move(-1), COMMAND_PRIORITY_CRITICAL),
			editor.registerCommand(KEY_ENTER_COMMAND, choose, COMMAND_PRIORITY_CRITICAL),
			editor.registerCommand(KEY_TAB_COMMAND, choose, COMMAND_PRIORITY_CRITICAL),
			editor.registerCommand(KEY_ESCAPE_COMMAND, when((event) => {
				dismissed.current = state.current.opener.signature;
				setOpener(null);
				return stop(event);
			}), COMMAND_PRIORITY_CRITICAL),
		];
		return () => unregister.forEach((fn) => fn());
	}, [editor, pick]);

	if (!opener) return null;
	const root = editor.getRootElement()?.closest(".mdxeditor");
	if (!root) return null;
	return createPortal(h("div", {
		className: "editor-wiki-popover editor-wiki-picker", "data-testid": "wiki-link-picker",
		style: { left: opener.left, top: opener.top }, role: "dialog", "aria-label": "Link to a garden page",
	},
	h("div", { className: "editor-wiki-picker-head" },
		h(MagnifyingGlass, { size: 14, "aria-hidden": true }),
		h("span", null, opener.query ? `[[${opener.query}` : "Link to a note, essay, pattern or talk"),
		h("kbd", null, "↵")),
	listBody({ entries, error, query: opener.query, results, active, setActive, pick, id: "editor-wiki-picker-list" })),
	root);
}

function WikiLinkCard() {
	const [editor] = useLexicalComposerContext();
	const [readOnly, viewMode] = useCellValues(readOnly$, viewMode$);
	const [card, setCard] = useState(null);
	const [search, setSearch] = useState(null);
	const [active, setActive] = useState(0);
	const cardRef = useRef(null);
	const { entries, error } = useWikiEntries(Boolean(card));
	const target = card?.target ?? "";
	const resolved = entries ? resolveWikiTarget(entries, target) : null;
	const results = useMemo(() => search !== null && entries ? searchWikiEntries(entries, search) : [],
		[entries, search]);

	const close = useCallback(() => { setCard(null); setSearch(null); }, []);

	useEffect(() => {
		const root = editor.getRootElement();
		if (!root) return undefined;
		function click(event) {
			if (readOnly || viewMode !== "rich-text" || event.button !== 0 || event.shiftKey) return;
			const element = event.target instanceof Element ? event.target.closest(".editor-wiki-link") : null;
			if (!element || !root.contains(element)) return;
			const found = editor.getEditorState().read(() => {
				const node = $getNearestNodeFromDOMNode(element);
				return node instanceof WikiLinkTextNode
					? { key: node.getKey(), target: node.getTextContent().slice(2, -2) } : null;
			}, { editor });
			if (!found) return;
			setSearch(null);
			setActive(0);
			setCard({ ...found, ...placeBelow(element.getBoundingClientRect(), 320, 240) });
		}
		root.addEventListener("click", click);
		return () => root.removeEventListener("click", click);
	}, [editor, readOnly, viewMode]);

	useEffect(() => {
		if (!card) return undefined;
		function pointerdown(event) {
			if (cardRef.current?.contains(event.target)) return;
			if (event.target instanceof Element && event.target.closest(".editor-wiki-link")) return;
			close();
		}
		function keydown(event) {
			if (cardRef.current?.contains(event.target)) return;
			if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); editor.focus(); return; }
			// Writing or moving the caret puts the card away.
			if (!["Shift", "Meta", "Control", "Alt"].includes(event.key)) close();
		}
		const unregister = editor.registerUpdateListener(({ dirtyLeaves }) => {
			if (dirtyLeaves.has(card.key)) editor.getEditorState().read(() => {
				const node = $getNodeByKey(card.key);
				if (!(node instanceof WikiLinkTextNode)) close();
			});
		});
		document.addEventListener("pointerdown", pointerdown, true);
		document.addEventListener("keydown", keydown, true);
		return () => {
			unregister();
			document.removeEventListener("pointerdown", pointerdown, true);
			document.removeEventListener("keydown", keydown, true);
		};
	}, [card, close, editor]);

	if (!card) return null;
	const root = editor.getRootElement()?.closest(".mdxeditor");
	if (!root) return null;

	function setText(text) {
		editor.update(() => {
			const node = $getNodeByKey(card.key);
			if (node instanceof WikiLinkTextNode) node.setTextContent(`[[${text}]]`);
		}, { discrete: true });
		setCard({ ...card, target: text });
		setSearch(null);
	}
	function unlink() {
		editor.update(() => {
			const node = $getNodeByKey(card.key);
			if (!(node instanceof WikiLinkTextNode)) return;
			const plain = $createTextNode(node.getTextContent().slice(2, -2));
			plain.setFormat(node.getFormat()).setStyle(node.getStyle());
			node.replace(plain);
			plain.selectEnd();
		}, { discrete: true });
		close();
		editor.focus();
	}
	function searchKeys(event) {
		if (event.key === "Escape") { event.preventDefault(); setSearch(null); return; }
		if (!results.length) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const step = event.key === "ArrowDown" ? 1 : -1;
			setActive((index) => (index + step + results.length) % results.length);
		} else if (event.key === "Enter" || event.key === "Tab") {
			event.preventDefault();
			setText(results[active].entry.linkText);
		}
	}
	// Only names the site resolves to this page; a title another page shares is left out.
	const names = resolved?.linkNames ?? [];
	return createPortal(h("div", {
		ref: cardRef, className: "editor-wiki-popover editor-wiki-card", "data-testid": "wiki-link-card",
		style: { left: card.left, top: card.top }, role: "dialog", "aria-label": `Wiki link to ${target}`,
	},
	resolved
		? h("div", { className: "editor-wiki-card-entry" },
			h("a", { className: "editor-wiki-card-title", href: `/${resolved.slug}`, target: "_blank", rel: "noreferrer",
				title: `Open /${resolved.slug} in a new tab` },
			resolved.title, h(ArrowSquareOut, { size: 13, "aria-hidden": true })),
			h(Meta, { entry: resolved }),
			resolved.description ? h("p", { className: "editor-wiki-card-description" }, resolved.description) : null)
		: h(Status, null, error ? "Garden entries are unavailable."
			: entries ? `No garden page is called “${target}”. It shows as plain text on the site.` : "Loading the garden…"),
	names.length > 1 && search === null ? h("div", { className: "editor-wiki-card-names", role: "group", "aria-label": "Link text" },
		h("span", { className: "editor-wiki-card-label" }, "Link text"),
		names.map((name) => h("button", {
			key: name, type: "button", className: "editor-wiki-chip",
			"aria-pressed": name.toLocaleLowerCase("en-GB") === target.toLocaleLowerCase("en-GB"),
			onClick: () => setText(name),
		}, name))) : null,
	search !== null ? h("div", { className: "editor-wiki-card-search" },
		h("input", { "aria-label": "Search the garden", placeholder: "Search the garden", value: search, autoFocus: true,
			role: "combobox", "aria-expanded": true, "aria-controls": "editor-wiki-card-list",
			"aria-activedescendant": results.length ? `editor-wiki-card-list-${active}` : undefined,
			onChange: (event) => { setSearch(event.target.value); setActive(0); }, onKeyDown: searchKeys }),
		listBody({ entries, error, query: search, results, active, setActive,
			pick: (entry) => setText(entry.linkText), id: "editor-wiki-card-list" })) : null,
	h("div", { className: "editor-wiki-card-actions" },
		search === null ? h(Button, { variant: "ghost", size: "sm", onClick: () => { setSearch(""); setActive(0); } },
			h(MagnifyingGlass, { size: 14, "aria-hidden": true }), "Change target") : null,
		h(Button, { variant: "ghost", size: "sm", onClick: unlink, title: "Keep the words, remove the link" },
			h(LinkBreak, { size: 14, "aria-hidden": true }), "Unlink"))), root);
}

/** `[[` autocomplete and the edit card for existing wiki links. */
export function createWikiLinkPickerPlugin() {
	return realmPlugin({
		init(realm) {
			realm.pub(addComposerChild$, () => h(React.Fragment, null, h(WikiPicker), h(WikiLinkCard)));
		},
	})();
}
