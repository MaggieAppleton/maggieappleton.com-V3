import { $applyNodeReplacement, $createTextNode, $getNodeByKey, $isTextNode, DecoratorNode } from "lexical";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext.js";
import React, { useEffect, useRef } from "react";
import tippy from "tippy.js";
import {
	academicReferenceFields,
	academicReferenceMdast,
	collapseWhitespace,
	httpUrl,
} from "../../source/academic-reference.mjs";
import { semanticFingerprint } from "../../source/source-ledger.mjs";

const h = React.createElement;

/** heroicons:academic-cap and heroicons:arrow-top-right-on-square, as the site's Icon renders them. */
export function AcademicCapIcon({ size = 20, weight: _weight, ...props }) {
	return h("svg", { xmlns: "http://www.w3.org/2000/svg", width: size, height: size, viewBox: "0 0 24 24",
		"aria-hidden": "true", focusable: "false", ...props },
	h("path", { fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", strokeWidth: 1.5,
		d: "M4.26 10.147a60 60 0 0 0-.491 6.347A48.6 48.6 0 0 1 12 20.904a48.6 48.6 0 0 1 8.232-4.41a61 61 0 0 0-.491-6.347m-15.482 0a51 51 0 0 0-2.658-.813A60 60 0 0 1 12 3.493a60 60 0 0 1 10.399 5.84q-1.345.372-2.658.814m-15.482 0A51 51 0 0 1 12 13.489a50.7 50.7 0 0 1 7.74-3.342M6.75 15a.75.75 0 1 0 0-1.5a.75.75 0 0 0 0 1.5m0 0v-3.675A55 55 0 0 1 12 8.443m-7.007 11.55A5.98 5.98 0 0 0 6.75 15.75v-1.5" }));
}

const EXTERNAL_PATH = "M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25";

function externalIcon(size) {
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("width", size);
	svg.setAttribute("height", size);
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
	for (const [name, value] of Object.entries({ fill: "none", stroke: "currentColor", "stroke-linecap": "round",
		"stroke-linejoin": "round", "stroke-width": "1.5", d: EXTERNAL_PATH })) path.setAttribute(name, value);
	svg.append(path);
	return svg;
}

/** The live site's hover card: title link, authors • year, and the abstract. */
export function academicPreviewContent(fields) {
	const content = document.createElement("div");
	content.className = "editor-academic-preview";
	const title = document.createElement("a");
	title.className = "editor-academic-preview-title";
	const href = httpUrl(fields.href);
	if (href) {
		title.href = href;
		title.target = "_blank";
		title.rel = "noreferrer";
	}
	const titleText = document.createElement("span");
	titleText.textContent = collapseWhitespace(fields.title);
	title.append(titleText, externalIcon(16));
	const byline = document.createElement("div");
	byline.className = "editor-academic-preview-byline";
	const dot = document.createElement("span");
	dot.className = "editor-academic-preview-dot";
	dot.textContent = "•";
	byline.append(collapseWhitespace(fields.authors), dot, collapseWhitespace(fields.year));
	content.append(title, byline);
	if (collapseWhitespace(fields.abstract)) {
		const container = document.createElement("div");
		container.className = "editor-academic-preview-abstract";
		const label = document.createElement("span");
		label.textContent = "Abstract";
		const abstract = document.createElement("div");
		abstract.className = "editor-academic-preview-abstract-text";
		abstract.textContent = collapseWhitespace(fields.abstract);
		container.append(label, abstract);
		content.append(container);
	}
	return content;
}

/** One inspector per editor: the chip asks it to open, the plugin renders it. */
const inspectors = new WeakMap();

export function academicInspectorFor(editor) {
	let store = inspectors.get(editor);
	if (!store) {
		let state = null;
		const listeners = new Set();
		store = {
			get: () => state,
			set(next) {
				state = next;
				for (const listener of listeners) listener(state);
			},
			subscribe(listener) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		};
		inspectors.set(editor, store);
	}
	return store;
}

function AcademicReferenceChip({ nodeKey, fields }) {
	const [editor] = useLexicalComposerContext();
	const anchor = useRef(null);
	const fieldsKey = JSON.stringify(fields);
	useEffect(() => {
		if (!anchor.current) return undefined;
		const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
		const store = academicInspectorFor(editor);
		const instance = tippy(anchor.current, {
			content: academicPreviewContent(fields),
			maxWidth: 440,
			duration: reducedMotion ? 0 : [240, 160],
			arrow: true,
			interactive: true,
			animation: reducedMotion ? false : "grow",
			appendTo: () => document.body,
			theme: "custom",
			touch: false,
			delay: [120, 0],
			// The inspector replaces the hover card while it is open.
			onShow: () => store.get()?.key !== nodeKey,
		});
		const hide = store.subscribe((state) => { if (state?.key === nodeKey) instance.hide(); });
		return () => { hide(); instance.destroy(); };
	}, [editor, nodeKey, fieldsKey]);
	const open = (event) => {
		event.preventDefault();
		event.stopPropagation();
		if (!editor.isEditable()) return;
		academicInspectorFor(editor).set({ mode: "edit", key: nodeKey });
	};
	return h("a", {
		ref: anchor,
		className: "editor-academic-ref",
		href: httpUrl(fields.href) ?? undefined,
		"data-testid": "academic-reference",
		"aria-label": `Citation: ${collapseWhitespace(fields.label)}. Edit citation`,
		onClick: open,
		onKeyDown: (event) => { if (event.key === "Enter" || event.key === " ") open(event); },
	}, h(AcademicCapIcon, { size: 20 }), h("span", null, collapseWhitespace(fields.label)));
}

/**
 * An authored or new <AcademicReference>. Its props and inline text live on
 * the node; untouched citations export their original mdast exactly.
 */
export class AcademicReferenceNode extends DecoratorNode {
	constructor(fields, original = null, sourceId = null, key) {
		super(key);
		this.__fields = { ...fields };
		this.__original = original;
		this.__sourceId = sourceId;
	}
	static getType() { return "academic-reference"; }
	static clone(node) {
		return new AcademicReferenceNode(node.__fields, node.__original, node.__sourceId, node.__key);
	}
	static importJSON(serialized) {
		return $applyNodeReplacement(new AcademicReferenceNode(serialized.fields, serialized.original ?? null,
			serialized.sourceId ?? null));
	}
	exportJSON() {
		return { ...super.exportJSON(), type: "academic-reference", version: 1,
			fields: this.__fields, original: this.__original, sourceId: this.__sourceId };
	}
	createDOM() {
		const element = document.createElement("span");
		element.className = "editor-academic-ref-node";
		return element;
	}
	updateDOM() { return false; }
	isInline() { return true; }
	isKeyboardSelectable() { return true; }
	getTextContent() { return collapseWhitespace(this.__fields.label); }
	getFields() { return { ...this.getLatest().__fields }; }
	getSourceId() { return this.getLatest().__sourceId; }
	setFields(fields) {
		const writable = this.getWritable();
		writable.__fields = { ...fields };
		return writable;
	}
	/** The mdast this node stands for; an untouched citation returns its authored element. */
	exportMdast() {
		const latest = this.getLatest();
		const node = academicReferenceMdast(latest.__fields, latest.__original);
		if (latest.__original && semanticFingerprint(node) === semanticFingerprint(latest.__original)) {
			return structuredClone(latest.__original);
		}
		return node;
	}
	decorate() {
		return h(AcademicReferenceChip, { nodeKey: this.getKey(), fields: this.__fields });
	}
}

export function $createAcademicReferenceNode(fields, original = null, sourceId = null) {
	return $applyNodeReplacement(new AcademicReferenceNode(fields, original, sourceId));
}

export function $academicReferenceFromMdast(mdastNode) {
	return $createAcademicReferenceNode(academicReferenceFields(mdastNode), sourceFree(mdastNode),
		mdastNode.data?.__editorId ?? null);
}

/** The element's meaning without parser positions or editor bookkeeping. */
function sourceFree(node) {
	if (Array.isArray(node)) return node.map(sourceFree);
	if (!node || typeof node !== "object") return node;
	const result = {};
	for (const [key, value] of Object.entries(node)) {
		if (key === "position" || key === "data") continue;
		result[key] = sourceFree(value);
	}
	return result;
}

export function $isAcademicReferenceNode(node) {
	return node instanceof AcademicReferenceNode;
}

/** Replace a citation with its inline text, e.g. "(Esterman and Rothlein, 2019)". */
export function $unwrapAcademicReference(key) {
	const node = $getNodeByKey(key);
	if (!$isAcademicReferenceNode(node)) return false;
	const text = $createTextNode(collapseWhitespace(node.getFields().label));
	node.replace(text);
	text.select(text.getTextContentSize(), text.getTextContentSize());
	return true;
}

/** Delete a citation, and the parentheses around it when they held nothing else. */
export function $deleteAcademicReference(key) {
	const node = $getNodeByKey(key);
	if (!$isAcademicReferenceNode(node)) return false;
	const previous = node.getPreviousSibling();
	const next = node.getNextSibling();
	// "(<cite>)" and "( <cite> )" both leave no empty parentheses behind.
	if ($isTextNode(previous) && $isTextNode(next) && /\(\s*$/u.test(previous.getTextContent())
		&& /^\s*\)/u.test(next.getTextContent())) {
		const before = previous.getTextContent().replace(/\s*\(\s*$/u, "");
		const after = next.getTextContent().replace(/^\s*\)/u, "");
		node.remove();
		if (after) next.setTextContent(after); else next.remove();
		if (before) {
			previous.setTextContent(before);
			previous.select(before.length, before.length);
		} else {
			previous.remove();
		}
		return true;
	}
	if ($isTextNode(previous)) {
		// "shown by <cite> in detail" should not leave a double space behind.
		if ($isTextNode(next) && /\s$/u.test(previous.getTextContent()) && /^[\s.,;:!?)]/u.test(next.getTextContent())) {
			previous.setTextContent(previous.getTextContent().replace(/\s+$/u, ""));
		}
		previous.select(previous.getTextContentSize(), previous.getTextContentSize());
	} else node.selectPrevious();
	node.remove();
	return true;
}

/**
 * Selected text becomes the citation itself. At a caret the citation goes in
 * parentheses, "… the task (Esterman and Rothlein, 2019).", unless they are already typed.
 */
export function $citationAtCaret(selection, node) {
	if (!selection.isCollapsed()) return [node];
	const anchor = selection.anchor.getNode();
	const text = $isTextNode(anchor) ? anchor.getTextContent() : "";
	const before = text.slice(0, selection.anchor.offset);
	const after = text.slice(selection.anchor.offset);
	const open = /\($/u.test(before) ? "" : !before || /\s$/u.test(before) ? "(" : " (";
	const close = /^\)/u.test(after) ? "" : ")";
	return [open && $createTextNode(open), node, close && $createTextNode(close)].filter(Boolean);
}
