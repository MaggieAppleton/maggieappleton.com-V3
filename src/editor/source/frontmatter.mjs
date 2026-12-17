import YAML from "yaml";
import { load } from "js-yaml";
import { hasValidCalendarDatePrefix } from "../../utils/calendarDate.mjs";

export const GROWTH_STAGES = ["seedling", "budding", "evergreen"];

/**
 * Frontmatter fields the editor may change. Every other key, comment and blank
 * line in the YAML block is left byte-for-byte as authored.
 * `deletable` fields are removed (patched to null) rather than written as false,
 * so a published post doesn't collect `draft: false` lines.
 */
const FIELDS = {
	title: { kind: "string" },
	description: { kind: "string" },
	draft: { kind: "boolean", deletable: true },
	toc: { kind: "boolean", deletable: true },
	growthStage: { kind: "growthStage" },
	topics: { kind: "list" },
	updated: { kind: "date" },
	startDate: { kind: "date" },
};
export const PATCHABLE_FIELDS = new Set(Object.keys(FIELDS));

function yamlRegion(source, node) {
	if (!node) throw new Error("MDX document needs YAML frontmatter");
	const start = node.position.start.offset;
	const end = node.position.end.offset;
	const firstLineEnd = source.indexOf("\n", start);
	if (firstLineEnd < 0 || firstLineEnd >= end) throw new Error("Invalid frontmatter fence");
	const innerStart = firstLineEnd + 1;
	const closingStart = source.lastIndexOf("---", end);
	if (closingStart < innerStart || closingStart >= end) throw new Error("Invalid frontmatter fence");
	return { innerStart, closingStart };
}

export function parseFrontmatter(source, yamlNode) {
	const region = yamlRegion(source, yamlNode);
	const text = source.slice(region.innerStart, region.closingStart);
	const document = YAML.parseDocument(text, { keepSourceTokens: true, uniqueKeys: true });
	// js-yaml matches the site's gray-matter data on the essay/note corpus and
	// accepts legacy tab-indented aliases that YAML's CST parser reports as errors.
	const metadata = load(text);
	if (!YAML.isMap(document.contents)) throw new Error("Frontmatter must be a YAML mapping");
	return { metadata, document, region, text, source };
}

/** A calendar date as the site writes it: YYYY-MM-DD. Unquoted YAML dates load as Date objects. */
export function calendarDay(value) {
	if (value instanceof Date && !Number.isNaN(value.valueOf())) return value.toISOString().slice(0, 10);
	if (typeof value === "string") return value.slice(0, 10);
	return value;
}

/** Compare a field's authored value with a proposed one, ignoring representation (Date vs string). */
export function sameFieldValue(key, a, b) {
	const kind = FIELDS[key]?.kind;
	if (kind === "date" && a != null && b != null) {
		// An untouched ISO timestamp equals its own calendar day; only a different day is an edit.
		return calendarDay(a) === calendarDay(b);
	}
	if (kind === "boolean" && FIELDS[key].deletable) return Boolean(a) === Boolean(b);
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function checkValue(key, value) {
	const { kind, deletable } = FIELDS[key];
	if (value === null || value === undefined) {
		if (deletable) return;
		throw new TypeError(`${key} cannot be removed`);
	}
	if (kind === "string" && typeof value !== "string") throw new TypeError("Metadata patch values must be strings");
	if (kind === "boolean" && typeof value !== "boolean") throw new TypeError(`${key} must be true or false`);
	if (kind === "growthStage" && !GROWTH_STAGES.includes(value)) {
		throw new TypeError(`Growth stage must be one of ${GROWTH_STAGES.join(", ")}`);
	}
	if (kind === "list") {
		if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
			throw new TypeError("Topics must be a list of names");
		}
		if (new Set(value).size !== value.length) throw new TypeError("Topics must not repeat");
	}
	if (kind === "date" && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)
		|| !hasValidCalendarDatePrefix(value))) {
		throw new TypeError(`${key} must be a calendar date (YYYY-MM-DD)`);
	}
}

/** The authored text for one list item: an unchanged item keeps its original quoting. */
function listItemText(text, original, value) {
	const node = original?.items?.find((item) => YAML.isScalar(item) && item.value === value && item.range);
	return node ? text.slice(node.range[0], node.range[1]) : JSON.stringify(value);
}

function renderValue(key, value, { text, node } = {}) {
	const { kind } = FIELDS[key];
	if (kind === "boolean") return String(value);
	if (kind === "list") {
		const items = value.map((item) => listItemText(text ?? "", node, item));
		return `[${items.join(", ")}]`;
	}
	// Keep a plain authored date or stage plain; the site's own convention is a quoted string.
	if ((kind === "date" || kind === "growthStage") && YAML.isScalar(node) && node.type === "PLAIN") return value;
	// A single-quoted value stays single-quoted ('' is YAML's escaped quote).
	if (YAML.isScalar(node) && node.type === "QUOTE_SINGLE" && !/[\r\n]/u.test(value)) {
		return `'${value.replaceAll("'", "''")}'`;
	}
	return JSON.stringify(value);
}

const newlineOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");

/** True when a comment follows the value at `valueEnd` on its own line. */
function lineHasComment(text, valueEnd) {
	const newline = text.indexOf("\n", valueEnd);
	return text.slice(valueEnd, newline < 0 ? text.length : newline).trim().startsWith("#");
}

/**
 * The drawer only removes topics and appends new ones. Returns which authored
 * items stay and which names are new, or null when the list was reordered.
 */
function listPlan(node, value) {
	const items = node.items.filter((item) => YAML.isScalar(item) && item.range);
	if (items.length !== node.items.length) return null;
	const kept = value.filter((name) => items.some((item) => item.value === name));
	const order = items.filter((item) => kept.includes(item.value)).map((item) => item.value);
	if (JSON.stringify(order) !== JSON.stringify(kept)
		|| value.slice(0, kept.length).join("\u0000") !== kept.join("\u0000")) return null;
	return { items, kept, added: value.slice(kept.length) };
}

/**
 * Where a block list item begins: its dash, which may sit on a line above the
 * value, alone or with a comment (`- # note`), with blank or comment lines between.
 */
function blockItemStart(text, item) {
	let lineStart = text.lastIndexOf("\n", item.range[0] - 1) + 1;
	const before = text.slice(lineStart, item.range[0]);
	const inline = /-\s+$/u.exec(before);
	if (inline) return lineStart + inline.index;
	if (before.trim()) return item.range[0];
	while (lineStart > 0) {
		const previousStart = text.lastIndexOf("\n", lineStart - 2) + 1;
		const line = text.slice(previousStart, lineStart - 1).replace(/\r$/u, "");
		const dash = /^(\s*)-(?:\s+#.*)?\s*$/u.exec(line);
		if (dash) return previousStart + dash[1].length;
		// Blank lines and comment lines may sit between a lone dash and its value.
		if (line.trim() && !line.trim().startsWith("#")) break;
		lineStart = previousStart;
	}
	return item.range[0];
}

/**
 * Edit a block list item by item, so retained items keep their own lines,
 * inline comments and the comment lines between them.
 */
function patchBlockList(text, offset, pair, node, value) {
	const plan = listPlan(node, value);
	if (!plan) return null;
	const { items, kept, added } = plan;
	const newline = newlineOf(text);
	const patches = [];
	for (const item of items) {
		if (kept.includes(item.value)) continue;
		// From the dash's line through the value's line, so a split `-` never dangles.
		const [start, end] = lineBounds(text, blockItemStart(text, item), item.range[1]);
		patches.push({ start: offset + start, end: offset + end, text: "" });
	}
	if (kept.length === 0 && added.length === 0) {
		// `topics: []` keeps any comment on the key's own line.
		const colon = text.indexOf(":", pair.key.range[1]);
		patches.push({ start: offset + colon + 1, end: offset + colon + 1, text: " []" });
		return patches;
	}
	if (added.length) {
		const dash = blockItemStart(text, items[0]);
		const lineStart = text.lastIndexOf("\n", dash - 1) + 1;
		const prefix = text[dash] === "-" ? `${text.slice(lineStart, dash)}- ` : text.slice(lineStart, items[0].range[0]);
		const last = items.at(-1);
		const [, lineEnd] = lineBounds(text, last.range[0], last.range[1]);
		const lines = added.map((name) => `${prefix}${JSON.stringify(name)}`);
		const needsNewline = !text.slice(0, lineEnd).endsWith("\n");
		patches.push({ start: offset + lineEnd, end: offset + lineEnd,
			text: `${needsNewline ? newline : ""}${lines.join(newline)}${needsNewline ? "" : newline}` });
	}
	return patches;
}

/**
 * A flow list written one item per line (`[` and `]` on their own lines or
 * beside the first and last items) is edited line by line too, so comments on
 * retained items and between them survive. Returns null for one-line lists,
 * which are simply rewritten.
 */
function patchMultilineFlowList(text, offset, node, value) {
	if (!text.slice(node.range[0], node.range[1]).includes("\n")) return null;
	const plan = listPlan(node, value);
	if (!plan || plan.items.length === 0) return null;
	const { items, kept, added } = plan;
	const open = node.range[0];
	const close = node.range[1] - 1;
	if (text[open] !== "[" || text[close] !== "]") return null;
	// Each item must have its line to itself: only a comma or a comment beside it,
	// or the list's own `[` before the first item and `]` after the last.
	const layout = items.map((item, index) => {
		const lineStart = text.lastIndexOf("\n", item.range[0] - 1) + 1;
		const newlineAt = text.indexOf("\n", item.range[1]);
		const lineEnd = newlineAt < 0 ? text.length : newlineAt;
		const after = text.slice(item.range[1], lineEnd);
		const ownStart = !text.slice(lineStart, item.range[0]).trim();
		const afterOpen = index === 0 && open >= lineStart && !text.slice(open + 1, item.range[0]).trim();
		const ownEnd = /^\s*,?\s*(?:#.*)?$/u.test(after);
		const beforeClose = index === items.length - 1 && close < lineEnd
			&& /^\s*,?\s*$/u.test(text.slice(item.range[1], close));
		return { item, lineStart, lineEnd, ownStart, afterOpen, ownEnd, beforeClose,
			ok: (ownStart || afterOpen) && (ownEnd || beforeClose) && !(afterOpen && beforeClose) };
	});
	if (!layout.every((entry) => entry.ok)) return null;
	const newline = newlineOf(text);
	const indented = layout.find((entry) => entry.ownStart);
	const indent = indented ? text.slice(indented.lineStart, indented.item.range[0]) : "  ";
	const patches = [];
	for (const entry of layout) {
		const { item } = entry;
		if (kept.includes(item.value)) continue;
		if (entry.beforeClose) {
			// Keep the `]` (and whatever follows it) on this line.
			patches.push({ start: offset + item.range[0], end: offset + close, text: "" });
		} else if (entry.afterOpen) {
			// Keep the `[` and the key before it; drop the item, its comma and its comment.
			const lineEnd = text[entry.lineEnd - 1] === "\r" ? entry.lineEnd - 1 : entry.lineEnd;
			patches.push({ start: offset + item.range[0], end: offset + lineEnd, text: "" });
		} else {
			const [start, end] = lineBounds(text, item.range[0], item.range[1]);
			patches.push({ start: offset + start, end: offset + end, text: "" });
		}
	}
	if (added.length) {
		// New items follow the last item that stays; with none left, rewrite the list.
		const last = layout.filter((entry) => kept.includes(entry.item.value)).at(-1);
		if (!last) return null;
		const quoted = added.map((name) => JSON.stringify(name));
		if (last.beforeClose) {
			// `Beta]` becomes `Beta,` + new lines, with the `]` after the last new item.
			const at = offset + last.item.range[1];
			patches.push({ start: at, end: at, text: quoted.map((name) => `,${newline}${indent}${name}`).join("") });
		} else {
			// The last authored item needs a comma before new items follow it (a trailing comma is valid YAML).
			if (!/^\s*,/u.test(text.slice(last.item.range[1]))) {
				patches.push({ start: offset + last.item.range[1], end: offset + last.item.range[1], text: "," });
			}
			const [, lineEnd] = lineBounds(text, last.item.range[0], last.item.range[1]);
			patches.push({ start: offset + lineEnd, end: offset + lineEnd,
				text: `${quoted.map((name) => `${indent}${name},`).join(newline)}${newline}` });
		}
	}
	return patches;
}

function lineBounds(text, start, end) {
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	let lineEnd = end;
	if (text[lineEnd - 1] !== "\n") {
		const newline = text.indexOf("\n", lineEnd);
		lineEnd = newline < 0 ? text.length : newline + 1;
	}
	return [lineStart, lineEnd];
}

function patchExisting(frontmatter, key, pair, value) {
	const { text } = frontmatter;
	const offset = frontmatter.region.innerStart;
	const node = pair.value;
	if (value === null || value === undefined) {
		const valueEnd = node?.range?.[1] ?? pair.key.range[1];
		// A commented line keeps its comment: write false rather than delete it.
		if (YAML.isScalar(node) && node.range && lineHasComment(text, valueEnd)) {
			return [{ start: offset + node.range[0], end: offset + node.range[1], text: "false" }];
		}
		const [start, end] = lineBounds(text, pair.key.range[0], valueEnd);
		return [{ start: offset + start, end: offset + end, text: "" }];
	}
	const kind = FIELDS[key].kind;
	if (kind === "list") {
		if (!YAML.isSeq(node) || !node.range) throw new Error(`${key} must be a YAML list`);
		if (!node.flow) {
			const itemwise = patchBlockList(text, offset, pair, node, value);
			if (itemwise) return itemwise;
			// Reordered: rewrite the items at their authored indent.
			const lineStart = text.lastIndexOf("\n", node.range[0] - 1) + 1;
			const indent = text.slice(lineStart, node.range[0]);
			const items = value.map((item) => `- ${listItemText(text, node, item)}`);
			let end = node.range[1];
			while (end > node.range[0] && "\r\n".includes(text[end - 1])) end--;
			return [{ start: offset + node.range[0], end: offset + end, text: items.join(`${newlineOf(text)}${indent}`) }];
		}
		const linewise = patchMultilineFlowList(text, offset, node, value);
		if (linewise) return linewise;
		return [{ start: offset + node.range[0], end: offset + node.range[1], text: renderValue(key, value, { text, node }) }];
	}
	if (!YAML.isScalar(node) || !node.range) throw new Error(`${key} must be a YAML scalar`);
	return [{ start: offset + node.range[0], end: offset + node.range[1], text: renderValue(key, value, { text, node }) }];
}

/**
 * Text patches that set the given fields in the YAML block. Each patch touches
 * only one value's own range (or adds/removes one whole line), so comments, key
 * order and every other field keep their authored bytes.
 */
export function frontmatterPatches(frontmatter, metadataPatch = {}, { allowBlank = false } = {}) {
	// Removing a field the file doesn't have is no change, whatever the field.
	const keys = Object.keys(metadataPatch).filter((key) => !((metadataPatch[key] === null || metadataPatch[key] === undefined)
		&& frontmatter.metadata[key] === undefined && !frontmatter.document.contents.items.some((item) => item.key?.value === key)));
	for (const key of keys) {
		if (!PATCHABLE_FIELDS.has(key)) throw new Error(`Cannot patch metadata field ${key}`);
		checkValue(key, metadataPatch[key]);
	}
	if (keys.length === 0) return [];
	const proposed = { ...frontmatter.metadata, ...metadataPatch };
	// Recovery copies must retain incomplete writing; file saves stay strict.
	if (!allowBlank && !proposed.title?.trim()) throw new Error("Title cannot be blank");
	if (!allowBlank && proposed.type === "essay" && !proposed.description?.trim()) {
		throw new Error("Essay description cannot be blank");
	}
	const patches = [];
	const missing = [];
	for (const key of keys) {
		const value = metadataPatch[key];
		if (sameFieldValue(key, value, frontmatter.metadata[key])
			&& (value === null || value === undefined || frontmatter.metadata[key] !== undefined)) continue;
		const pair = frontmatter.document.contents.items.find((item) => item.key?.value === key);
		if (!pair) {
			if (key === "title") throw new Error("Title field is missing");
			if (value === null || value === undefined) continue;
			// An empty Description field is not a description. Adding `description: ""`
			// would change a file the writer never touched.
			if (FIELDS[key].kind === "string" && !value.trim()) continue;
			missing.push(`${key}: ${renderValue(key, value)}`);
			continue;
		}
		patches.push(...patchExisting(frontmatter, key, pair, value));
	}
	if (missing.length) {
		const newline = frontmatter.text.includes("\r\n") ? "\r\n" : "\n";
		const insert = frontmatter.region.closingStart;
		const needsNewline = insert > 0 && !"\n\r".includes(frontmatter.source?.[insert - 1] ?? frontmatter.text.at(-1));
		patches.push({
			start: insert,
			end: insert,
			text: `${needsNewline ? newline : ""}${missing.join(newline)}${newline}`,
		});
	}
	return coalesceInsertions(patches);
}

/**
 * Patch appliers work from the end backwards, so two patches starting at one
 * offset would land in either order. Join them in the order made, so any applier
 * gets the same result: a topic appended to a list that ends the block comes
 * before new fields added at the fence, and a topic appended just above a line
 * removed in the same save (`draft: true`) is inserted, not swallowed.
 */
function coalesceInsertions(patches) {
	const merged = [];
	for (const patch of patches) {
		const same = merged.find((other) => other.start === patch.start
			&& (other.start === other.end || patch.start === patch.end));
		if (!same) {
			merged.push({ ...patch });
		} else if (patch.start === patch.end) {
			// An insertion lands before a removal or replacement starting at the same offset.
			if (same.start === same.end) same.text += patch.text;
			else same.text = patch.text + same.text;
		} else {
			same.end = patch.end;
			same.text += patch.text;
		}
	}
	return merged;
}

/** Apply patches from frontmatterPatches to the source they were made for. */
export function applyFrontmatterPatches(source, patches) {
	let next = source;
	for (const patch of [...patches].sort((a, b) => b.start - a.start)) {
		next = next.slice(0, patch.start) + patch.text + next.slice(patch.end);
	}
	return next;
}

/** The YAML data of a source's leading frontmatter, without parsing its MDX body. */
export function readFrontmatterValues(source) {
	const match = /^﻿?---\r?\n([\s\S]*?)\r?\n?---(?:\r?\n|$)/u.exec(source ?? "");
	if (!match) return {};
	try {
		const data = load(match[1]);
		return data && typeof data === "object" ? data : {};
	} catch { return {}; }
}

/** Authored values with the editor's pending patches on top; a null patch removes its field. */
export function withMetadataPatch(values, metadataPatch = {}) {
	const next = { ...values };
	for (const [key, value] of Object.entries(metadataPatch)) {
		if (value === null || value === undefined) delete next[key];
		else next[key] = value;
	}
	return next;
}
