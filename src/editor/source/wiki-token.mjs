import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkGfm from "remark-gfm";
import { toMarkdown } from "mdast-util-to-markdown";
import { mdxToMarkdown } from "mdast-util-mdx";
import { gfmToMarkdown } from "mdast-util-gfm";

const WHOLE_TOKEN = /^\[\[([^\[\]\n]+)\]\]$/u;
const options = { extensions: [mdxToMarkdown(), gfmToMarkdown()] };
const parser = unified().use(remarkParse).use(remarkMdx).use(remarkGfm);
const cache = new Map();

/** Whether `[[inner]]`, in prose, parses back as the plain text `[[target]]`. */
function roundTrips(target, inner) {
	try {
		const [paragraph] = parser.parse(`x [[${inner}]] x`).children;
		return paragraph?.type === "paragraph" && paragraph.children.length === 1
			&& paragraph.children[0].type === "text" && paragraph.children[0].value === `x [[${target}]] x`;
	} catch { return false; }
}

/** Mid-paragraph Markdown escapes for a target, without the guard letters. */
function markdownEscaped(target) {
	// Guard letters stand in for the brackets, so only mid-text escapes apply.
	const guarded = toMarkdown({ type: "paragraph", children: [{ type: "text", value: `x${target}x` }] }, options)
		.replace(/\n$/u, "");
	return guarded.replace(/^(?:x|&#(?:x0*78|0*120);)/iu, "").replace(/(?:x|&#(?:x0*78|0*120);)$/iu, "");
}

/** The first spelling of a target that parses back as itself, plainest first. */
function innerSource(target) {
	// Punctuation that could pair with markup elsewhere in the paragraph is never left bare.
	const risky = /[*~`<{}&\\]/u.test(target) || /(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/u.test(target);
	const escaped = markdownEscaped(target);
	const candidates = [
		...(risky ? [] : [target]),
		escaped,
		// GFM turns www., http:// and name@host into links; references for
		// `.`, `:` and `@` keep them plain text.
		escaped.replace(/[.:@]/gu, (character) => `&#${character.codePointAt(0)};`),
	];
	return candidates.find((inner) => roundTrips(target, inner)) ?? null;
}

/** The identifier Markdown matches a `[label]` against definitions with, as mdast stores it. */
export function referenceIdentifier(label) {
	return label.replace(/[\t\n\r ]+/gu, " ").replace(/^ | $/gu, "").toLowerCase().toUpperCase().toLowerCase();
}

/**
 * `[[inner]]` beside a `[inner]: url` definition parses as a bracketed
 * reference link. Spelling one letter or digit as a character reference keeps
 * the visible text but stops the label matching the definition.
 */
function unreferencedSource(target, inner, definitions) {
	for (const match of inner.matchAll(/&#x?[0-9a-f]+;|([\p{L}\p{N}])/giu)) {
		if (!match[1]) continue;
		const candidate = `${inner.slice(0, match.index)}&#${match[1].codePointAt(0)};${inner.slice(match.index + match[1].length)}`;
		if (!definitions.has(referenceIdentifier(candidate)) && roundTrips(target, candidate)) return candidate;
	}
	return null;
}

/**
 * MDX source for a `[[Target]]` token whose visible text is `value`. Plain
 * titles are written as is, so the backlink index reads them too. A target that
 * would parse as something else (`A *B*`, `A {B}`, `www.example.com`) is
 * escaped, so the site still sees the exact text it matches on. `definitions`
 * holds the document's reference definition identifiers, which a token must
 * not collide with.
 */
export function wikiTokenSource(value, { escaped = false, definitions = null } = {}) {
	const target = WHOLE_TOKEN.exec(value)?.[1];
	if (!target) throw new Error("Invalid wiki-link target");
	if (!cache.has(target)) cache.set(target, innerSource(target));
	let inner = cache.get(target);
	if (inner !== null && definitions?.has(referenceIdentifier(inner))) inner = unreferencedSource(target, inner, definitions);
	if (inner === null) throw new Error(`[[${target}]] cannot be written as a wiki link`);
	return `${escaped ? "\\" : ""}[[${inner}]]`;
}

/** Whether a target can be written as a wiki link that parses back as itself. */
export function isWritableWikiTarget(target) {
	try { wikiTokenSource(`[[${target}]]`); return true; }
	catch { return false; }
}

/** The identifiers of every reference definition in a parsed document. */
export function definitionIdentifiers(root) {
	const identifiers = new Set();
	(function visit(node) {
		if (node.type === "definition") identifiers.add(node.identifier);
		for (const child of node.children ?? []) visit(child);
	})(root);
	return identifiers;
}

const isText = (node) => node?.type === "text" && node.position;

/** The label of a shortcut reference written `[label]` between a bare `[` and `]`, or null. */
function bracketedReferenceLabel(before, reference, after, source) {
	if (reference.type !== "linkReference" || reference.referenceType !== "shortcut") return null;
	const [text, ...rest] = reference.children ?? [];
	if (text?.type !== "text" || rest.length || !/^[^\[\]\n]+$/u.test(text.value)) return null;
	if (!isText(before) || !isText(after) || !before.value.endsWith("[") || !after.value.startsWith("]")) return null;
	const start = reference.position.start.offset;
	const end = reference.position.end.offset;
	if (before.position.end.offset !== start || after.position.start.offset !== end) return null;
	if (source[start - 1] !== "[" || source[end] !== "]" || !/^\[[^\[\]\n]+\]$/u.test(source.slice(start, end))) return null;
	// An escaped opening bracket (`\[[Target]]`) is not a token either way.
	let backslashes = 0;
	for (let at = start - 2; at >= 0 && source[at] === "\\"; at--) backslashes++;
	return backslashes % 2 === 0 ? text.value : null;
}

/**
 * Micromark reads `[[Target]]` as `[`, a shortcut reference, `]` when the
 * document defines `[Target]: url`. Fold that shape back into the one text
 * node the editor treats as a wiki token. `source` is the text the positions
 * index into.
 */
export function restoreWikiReferences(root, source) {
	(function visit(node) {
		if (!node.children) return;
		const children = [];
		for (let index = 0; index < node.children.length; index++) {
			const child = node.children[index];
			const before = children.at(-1);
			const after = node.children[index + 1];
			const label = bracketedReferenceLabel(before, child, after, source);
			if (label === null) {
				visit(child);
				children.push(child);
				continue;
			}
			children[children.length - 1] = {
				type: "text",
				value: `${before.value}[${label}]${after.value}`,
				position: { start: before.position.start, end: after.position.end },
			};
			index++;
		}
		node.children = children;
	})(root);
	return root;
}

export { decodeWikiSource as unescapeWikiSource } from "../../utils/wikiLinkSource.mjs";
