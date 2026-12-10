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

/**
 * MDX source for a `[[Target]]` token whose visible text is `value`. Plain
 * titles are written as is, so the backlink index reads them too. A target that
 * would parse as something else (`A *B*`, `A {B}`, `www.example.com`) is
 * escaped, so the site still sees the exact text it matches on.
 */
export function wikiTokenSource(value, { escaped = false } = {}) {
	const target = WHOLE_TOKEN.exec(value)?.[1];
	if (!target) throw new Error("Invalid wiki-link target");
	if (!cache.has(target)) cache.set(target, innerSource(target));
	const inner = cache.get(target);
	if (inner === null) throw new Error(`[[${target}]] cannot be written as a wiki link`);
	return `${escaped ? "\\" : ""}[[${inner}]]`;
}

/** Whether a target can be written as a wiki link that parses back as itself. */
export function isWritableWikiTarget(target) {
	try { wikiTokenSource(`[[${target}]]`); return true; }
	catch { return false; }
}

export { decodeWikiSource as unescapeWikiSource } from "../../utils/wikiLinkSource.mjs";
