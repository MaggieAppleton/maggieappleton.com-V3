import { useEffect, useRef, useState } from "react";
import { scanSourceMarkers } from "../source/writing-markers.mjs";

const HIGHLIGHT = "editor-marker-jump";
const HIGHLIGHT_MS = 3200;
// Rescanning parses the whole document. Exports happen every couple of seconds
// while writing, so a longer delay than that runs the scan only once typing stops.
const SCAN_DELAY_MS = 3000;
// The rich-text engine renders an empty markdown link with a placeholder URL.
const EMPTY_HREFS = new Set(["", "https://"]);

/** Live marker list. Keeps the last good scan while the source is mid-edit and unparseable. */
export function useWritingMarkers(source) {
	const [items, setItems] = useState(() => scanSourceMarkers(source) ?? []);
	useEffect(() => {
		const timer = setTimeout(() => {
			const next = scanSourceMarkers(source);
			if (next) setItems(next);
		}, SCAN_DELAY_MS);
		return () => clearTimeout(timer);
	}, [source]);
	return items;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function textNodes(root) {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const nodes = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
	return nodes;
}

function rangeFor(nodes, from, to) {
	let offset = 0;
	const range = document.createRange();
	let startSet = false;
	for (const node of nodes) {
		const length = node.nodeValue.length;
		if (!startSet && from < offset + length) { range.setStart(node, from - offset); startSet = true; }
		if (startSet && to <= offset + length) { range.setEnd(node, to - offset); return range; }
		offset += length;
	}
	return null;
}

function patternFor(item) {
	const anchor = escapeRegExp(item.anchor).replace(/\s+/gu, "\\s+");
	if (item.kind === "visual") return new RegExp(`\\[\\s*visual\\s*:\\s*${anchor}`, "giu");
	if (item.kind === "citation") return new RegExp(`\\[\\s*cit(?:ation|e)\\s*:\\s*${anchor}`, "giu");
	if (item.kind === "note") return new RegExp(`\\[\\s*${anchor}`, "gu");
	return new RegExp(anchor, "gu");
}

/** Locate a marker in the rendered editor DOM. Returns a Range or null. */
export function findMarkerRange(root, item) {
	if (!root || !item.anchor) return null;
	if (item.kind === "emptyLink") {
		const links = [...root.querySelectorAll("a")].filter((link) => EMPTY_HREFS.has(link.getAttribute("href") ?? "")
			&& link.textContent.replace(/\s+/gu, " ").trim() === item.anchor);
		const link = links[item.occurrence] ?? links[0];
		if (!link) return null;
		const range = document.createRange();
		range.selectNodeContents(link);
		return range;
	}
	const nodes = textNodes(root);
	const flat = nodes.map((node) => node.nodeValue).join("");
	const matches = [...flat.matchAll(patternFor(item))];
	const match = matches[item.occurrence] ?? matches[0];
	if (!match) return null;
	let end = match.index + match[0].length;
	if (item.kind !== "todo") {
		const close = flat.indexOf("]", end);
		if (close !== -1 && close - end < 4000) end = close + 1;
	}
	return rangeFor(nodes, match.index, end);
}

let clearTimer;
function highlight(range) {
	if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") return;
	CSS.highlights.set(HIGHLIGHT, new Highlight(range));
	clearTimeout(clearTimer);
	clearTimer = setTimeout(() => CSS.highlights.delete(HIGHLIGHT), HIGHLIGHT_MS);
}

/** Scroll to and briefly highlight a marker. Returns false when it isn't on the page. */
export function jumpToMarker(item, root = document.querySelector(".editor-body")) {
	const range = findMarkerRange(root, item);
	if (!range) return false;
	const target = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
	const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
	target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
	highlight(range);
	// Images and embeds loading mid-scroll shift the page, so settle on the marker afterwards.
	for (const delay of [700, 1500]) {
		setTimeout(() => {
			if (!range.startContainer.isConnected) return;
			const { top, bottom } = range.getBoundingClientRect();
			const margin = window.innerHeight * 0.15;
			if (top < margin || top > window.innerHeight - margin || bottom < 0) {
				target.scrollIntoView({ behavior: "auto", block: "center" });
			}
		}, delay);
	}
	return true;
}

export function useJumpStatus() {
	const [missing, setMissing] = useState(null);
	const timer = useRef();
	useEffect(() => () => clearTimeout(timer.current), []);
	return [missing, (id) => {
		setMissing(id);
		clearTimeout(timer.current);
		if (id) timer.current = setTimeout(() => setMissing(null), 2500);
	}];
}
