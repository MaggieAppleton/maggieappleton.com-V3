import { createSourceDocument } from "./document.mjs";

/** Unresolved writing markers found in authored MDX, in document order. */
export const MARKER_KINDS = ["visual", "note", "citation", "emptyLink", "todo"];

const BLOCKS = new Set(["paragraph", "heading", "tableCell"]);
// Nodes whose source is never marker prose, so brackets inside them are ignored.
const OPAQUE = new Set(["inlineCode", "footnoteReference", "image", "imageReference",
	"linkReference", "mdxTextExpression", "html"]);
const TODO_WORD = /\b(?:TODO|FIXME|TBD|TKTK)\b/u;
const SNIPPET_LENGTH = 140;

function plainText(node) {
	if (node.type === "text" || node.type === "inlineCode") return node.value;
	return (node.children ?? []).map(plainText).join("");
}

export function collapseMarkerText(text) {
	return collapse(text);
}

function collapse(text) {
	return text.replace(/\\([[\]])/gu, "$1").replace(/\s+/gu, " ").trim();
}

function snippetOf(text) {
	const flat = collapse(text);
	return flat.length > SNIPPET_LENGTH ? `${flat.slice(0, SNIPPET_LENGTH - 1).trimEnd()}…` : flat;
}

/** Literal prose at the start of a marker; this is what the rendered editor shows. */
function anchorOf(text) {
	const flat = collapse(text);
	const stop = flat.search(/[[\]*_`<{]|\]\(/u);
	return (stop === -1 ? flat : flat.slice(0, stop)).slice(0, 48).trim();
}

function lineIndex(source) {
	const starts = [0];
	for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) starts.push(index + 1);
	return starts;
}

function locate(starts, offset) {
	let low = 0;
	let high = starts.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if (starts[mid] <= offset) low = mid; else high = mid - 1;
	}
	return { line: low + 1, column: offset - starts[low] + 1 };
}

/** Replace markup that cannot hold a marker with spaces, keeping every offset intact. */
function maskedBlock(block, source) {
	const start = block.position.start.offset;
	const chars = source.slice(start, block.position.end.offset).split("");
	const emptyLinks = [];
	const mask = (from, to) => {
		for (let index = Math.max(from, start); index < to; index++) {
			if (chars[index - start] !== "\n") chars[index - start] = " ";
		}
	};
	function visit(node, isRoot) {
		if (!node.position) return;
		const { start: s, end: e } = node.position;
		if (!isRoot && node.type === "link") {
			if (node.url === "" && !node.title) emptyLinks.push(node);
			mask(s.offset, e.offset);
			return;
		}
		if (!isRoot && OPAQUE.has(node.type)) return mask(s.offset, e.offset);
		if (!isRoot && node.type === "mdxJsxTextElement") {
			const children = node.children ?? [];
			if (!children.length) return mask(s.offset, e.offset);
			mask(s.offset, children[0].position.start.offset);
			mask(children.at(-1).position.end.offset, e.offset);
		}
		for (const child of node.children ?? []) visit(child, false);
	}
	visit(block, true);
	return { text: chars.join(""), start, emptyLinks };
}

/** Finds each bracketed group, balancing nested brackets. Wiki links are skipped. */
function bracketGroups(text, raw) {
	const groups = [];
	let index = 0;
	while (index < text.length) {
		const escaped = text[index] === "\\" && text[index + 1] === "[";
		if (text[index] !== "[" && !escaped) { index += text[index] === "\\" ? 2 : 1; continue; }
		const open = index;
		const inner = index + (escaped ? 2 : 1);
		if (text.slice(inner, inner + 2) === "\\[" || text[inner] === "[") {
			const closing = text.indexOf("]]", inner);
			index = closing === -1 ? inner : closing + 2;
			continue;
		}
		let depth = 1;
		let cursor = inner;
		while (cursor < text.length && depth > 0) {
			if (text[cursor] === "\\") {
				if (text[cursor + 1] === "[") depth++;
				else if (text[cursor + 1] === "]") depth--;
				cursor += 2;
				continue;
			}
			if (text[cursor] === "[") depth++;
			else if (text[cursor] === "]") depth--;
			cursor++;
		}
		if (depth !== 0) { index = inner; continue; }
		const bodyEnd = text[cursor - 2] === "\\" ? cursor - 2 : cursor - 1;
		groups.push({ start: open, end: cursor, body: raw.slice(inner, bodyEnd), escaped });
		index = cursor;
	}
	return groups;
}

function classify(group) {
	const body = group.body.trim();
	if (/^visual\s*:/iu.test(body)) return { kind: "visual", text: body.replace(/^visual\s*:\s*/iu, "") };
	if (/^cit(?:ation|e)\s*:/iu.test(body)) return { kind: "citation", text: body.replace(/^cit(?:ation|e)\s*:\s*/iu, "") };
	// A plain [bracket] is editorial only when it reads as a note or question;
	// short tokens such as [sic] or [1] stay quiet.
	const proseLike = /\s/u.test(body) || body.endsWith("?");
	if (group.escaped ? body.length > 0 : proseLike && body.length > 0) return { kind: "note", text: body };
	return null;
}

/**
 * Scan a parsed source document for unresolved writing markers.
 * Items carry source offsets, a 1-based line/column, the nearest heading and a
 * snippet. `anchor` and `occurrence` let the client find the rendered text.
 */
export function scanWritingMarkers(document) {
	const { source, body } = document;
	const starts = lineIndex(source);
	const items = [];
	let heading = null;
	const add = (kind, start, end, text, extra = {}) => {
		const { line, column } = locate(starts, start);
		items.push({ kind, start, end, line, column, heading, snippet: snippetOf(text),
			text: collapse(text), anchor: anchorOf(text), ...extra });
	};

	function scanBlock(block) {
		const { text, start, emptyLinks } = maskedBlock(block, source);
		const covered = [];
		for (const group of bracketGroups(text, source.slice(start, start + text.length))) {
			const found = classify(group);
			if (!found) continue;
			covered.push([group.start, group.end]);
			// Links inside a note read as their label, not their markdown.
			const readable = found.text.replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1");
			add(found.kind, start + group.start, start + group.end, readable);
		}
		const outside = (offset) => !covered.some(([from, to]) => offset >= from && offset < to);
		for (const link of emptyLinks) {
			const label = plainText(link);
			add("emptyLink", link.position.start.offset, link.position.end.offset, label || "(no label)",
				{ anchor: collapse(label) });
		}
		for (const match of text.matchAll(new RegExp(TODO_WORD, "gu"))) {
			if (!outside(match.index)) continue;
			const lineStart = text.lastIndexOf("\n", match.index) + 1;
			const lineEnd = text.indexOf("\n", match.index);
			const around = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
			add("todo", start + match.index, start + match.index + match[0].length, around,
				{ anchor: anchorOf(text.slice(match.index, lineEnd === -1 ? undefined : lineEnd)), token: match[0] });
		}
		for (const match of text.matchAll(/\[\^[^\]\s]+\](?!:)/gu)) {
			add("todo", start + match.index, start + match.index + match[0].length,
				`Footnote ${match[0]} has no definition`, { anchor: match[0] });
		}
	}

	function visit(node) {
		if (node.type === "heading") heading = collapse(plainText(node)) || heading;
		if (BLOCKS.has(node.type) && node.position) scanBlock(node);
		else if ((node.type === "mdxFlowExpression" || node.type === "mdxTextExpression") && TODO_WORD.test(node.value ?? "")) {
			add("todo", node.position.start.offset, node.position.end.offset, node.value);
		} else if ((node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement")
			&& node.name === "Footnote" && !(node.children ?? []).length) {
			add("todo", node.position.start.offset, node.position.end.offset, "Empty footnote",
				{ anchor: "" });
		}
		if (!BLOCKS.has(node.type)) for (const child of node.children ?? []) visit(child);
	}
	visit(body);

	items.sort((a, b) => a.start - b.start || a.end - b.end);
	const seen = new Map();
	return items.map((item, index) => {
		const key = `${item.kind}\u0000${item.anchor}`;
		const occurrence = seen.get(key) ?? 0;
		seen.set(key, occurrence + 1);
		return { id: `${item.kind}:${item.start}:${index}`, ...item, occurrence };
	});
}

/** Scan raw MDX source. Returns null when the source does not currently parse. */
export function scanSourceMarkers(source) {
	try { return scanWritingMarkers(createSourceDocument(source)); }
	catch { return null; }
}

export function countMarkersByKind(items) {
	const counts = { all: items.length };
	for (const kind of MARKER_KINDS) counts[kind] = 0;
	for (const item of items) counts[item.kind]++;
	return counts;
}

// The rich-text engine renders an empty markdown link with a placeholder URL.
const EMPTY_LINK_URLS = new Set(["", "https://", "http://", "#"]);

/** True for `[text]()` and the placeholder URLs the editor gives such links. */
export function isEmptyLinkUrl(url) {
	return EMPTY_LINK_URLS.has(String(url ?? "").trim());
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** A pattern for where a marker starts in rendered text (what the reader sees, not the MDX). */
export function markerPattern(item) {
	const anchor = escapeRegExp(item.anchor).replace(/\s+/gu, "\\s+");
	if (item.kind === "visual") return new RegExp(`\\[\\s*visual\\s*:\\s*${anchor}`, "giu");
	if (item.kind === "citation") return new RegExp(`\\[\\s*cit(?:ation|e)\\s*:\\s*${anchor}`, "giu");
	if (item.kind === "note") return new RegExp(`\\[\\s*${anchor}`, "gu");
	return new RegExp(anchor, "gu");
}

/** The closing bracket that balances the one at `open`, or -1. */
function closingBracket(text, open) {
	let depth = 0;
	for (let index = open; index < text.length && index - open < 4000; index++) {
		if (text[index] === "\n" && text[index + 1] === "\n") return -1;
		if (text[index] === "[") depth++;
		else if (text[index] === "]" && --depth === 0) return index;
	}
	return -1;
}

/**
 * Where a scanned marker sits in rendered text. Returns `{ start, end }`, with
 * bracketed markers spanning `[` to `]` and TODOs covering the word alone (or
 * the line's opening words with `wholeTodo`), or null.
 */
export function markerSpanIn(text, item, { wholeTodo = false } = {}) {
	if (!item?.anchor || item.kind === "emptyLink") return null;
	const matches = [...text.matchAll(markerPattern(item))];
	const match = matches[item.occurrence] ?? matches[0];
	if (!match) return null;
	if (item.kind === "todo") {
		const token = wholeTodo || !item.token ? match[0] : item.token;
		return { start: match.index, end: match.index + token.length };
	}
	const close = closingBracket(text, match.index);
	return { start: match.index, end: close === -1 ? match.index + match[0].length : close + 1 };
}

/**
 * Widen a removal so the sentence still reads cleanly: one neighbouring space
 * goes with it, and a TODO takes its trailing colon or dash.
 */
export function tidyRemoval(text, start, end, { kind } = {}) {
	if (kind === "todo") {
		const trailing = /^\s*[:\u2013\u2014-]?[ \t]*/u.exec(text.slice(end))?.[0] ?? "";
		end += trailing.length;
	}
	const before = text[start - 1];
	const after = text[end];
	const blockStart = start === 0 || before === "\n";
	const blockEnd = end === text.length || after === "\n";
	if ((before === " " || before === "\t") && (blockEnd || /[\s.,;:!?)\]\u2026\u2014]/u.test(after))) start--;
	else if (blockStart && (after === " " || after === "\t")) end++;
	return { start, end };
}

const NOTE_PREFIX = /^\[\s*(?:(?:note|nb|n\.b\.)\s*:\s*)?/iu;

/** Split a bracketed note into the text a footnote should hold, with offsets inside the marker. */
export function noteFootnoteParts(markerText) {
	if (!markerText.startsWith("[") || !markerText.endsWith("]")) return null;
	const innerStart = NOTE_PREFIX.exec(markerText)[0].length;
	const body = markerText.slice(innerStart, -1);
	const innerEnd = innerStart + body.trimEnd().length;
	return { innerStart, innerEnd, text: markerText.slice(innerStart, innerEnd) };
}

/** Inline actions the TODO drawer offers for a marker, most useful first. */
export function markerActions(item) {
	if (item.kind === "emptyLink") return ["addUrl"];
	if (item.kind === "citation") return ["findSources", "resolve"];
	if (item.kind === "note") return ["toFootnote", "resolve"];
	if (item.kind === "visual") return ["resolve"];
	if (item.kind === "todo" && item.token) return ["resolve"];
	return [];
}

/**
 * The claim a `[citation: question]` marker asks about: the sentence's prose
 * around the marker. Offsets are within `sentence`.
 */
export function citationClaimFor(sentence, markerStart, markerEnd) {
	const pick = (from, to) => {
		const slice = sentence.slice(from, to);
		const lead = slice.length - slice.trimStart().length;
		const text = slice.trim().replace(/[\s.,;:!?\u2026]+$/u, "");
		return text.length >= 3 ? { start: from + lead, end: from + lead + text.length, text } : null;
	};
	return pick(0, markerStart) ?? pick(markerEnd, sentence.length);
}
