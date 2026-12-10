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
	return JSON.stringify(value);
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
		const [start, end] = lineBounds(text, pair.key.range[0], valueEnd);
		return { start: offset + start, end: offset + end, text: "" };
	}
	const kind = FIELDS[key].kind;
	if (kind === "list") {
		if (!YAML.isSeq(node) || !node.range) throw new Error(`${key} must be a YAML list`);
		if (!node.flow) {
			// A block list stays a block list at its authored indent.
			const lineStart = text.lastIndexOf("\n", node.range[0] - 1) + 1;
			const indent = text.slice(lineStart, node.range[0]);
			if (value.length === 0) {
				let end = node.range[1];
				while (end > node.range[0] && "\r\n".includes(text[end - 1])) end--;
				return { start: offset + pair.key.range[1], end: offset + end, text: ": []" };
			}
			const items = value.map((item) => `- ${listItemText(text, node, item)}`);
			let end = node.range[1];
			while (end > node.range[0] && "\r\n".includes(text[end - 1])) end--;
			const newline = text.includes("\r\n") ? "\r\n" : "\n";
			return { start: offset + node.range[0], end: offset + end, text: items.join(`${newline}${indent}`) };
		}
		return { start: offset + node.range[0], end: offset + node.range[1], text: renderValue(key, value, { text, node }) };
	}
	if (!YAML.isScalar(node) || !node.range) throw new Error(`${key} must be a YAML scalar`);
	return { start: offset + node.range[0], end: offset + node.range[1], text: renderValue(key, value, { text, node }) };
}

/**
 * Text patches that set the given fields in the YAML block. Each patch touches
 * only one value's own range (or adds/removes one whole line), so comments, key
 * order and every other field keep their authored bytes.
 */
export function frontmatterPatches(frontmatter, metadataPatch = {}, { allowBlank = false } = {}) {
	const keys = Object.keys(metadataPatch);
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
			missing.push(`${key}: ${renderValue(key, value)}`);
			continue;
		}
		patches.push(patchExisting(frontmatter, key, pair, value));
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
	return patches;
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
