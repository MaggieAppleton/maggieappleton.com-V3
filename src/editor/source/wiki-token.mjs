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

/**
 * Whether `[[target]]` can be written as is: it parses back as that exact text,
 * and holds no punctuation that could pair with markup elsewhere in a paragraph.
 */
function parsesAsWritten(target) {
	if (/[*~`<{}&\\]/u.test(target) || /(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/u.test(target)) return false;
	const token = `[[${target}]]`;
	try {
		const [paragraph] = parser.parse(`x ${token} x`).children;
		return paragraph?.type === "paragraph" && paragraph.children.length === 1
			&& paragraph.children[0].type === "text" && paragraph.children[0].value === `x ${token} x`;
	} catch { return false; }
}

/**
 * MDX source for a `[[Target]]` token whose visible text is `value`. A target
 * that would parse as something else (`A *B*`, `A {B}`, `Q&amp;A`) is escaped
 * as mid-paragraph prose, so the site still sees the exact text it matches on.
 */
export function wikiTokenSource(value, { escaped = false } = {}) {
	const target = WHOLE_TOKEN.exec(value)?.[1];
	if (!target) throw new Error("Invalid wiki-link target");
	// Most titles need no escapes; written as is, the backlink index reads them too.
	if (!cache.has(target)) cache.set(target, parsesAsWritten(target));
	if (cache.get(target)) return `${escaped ? "\\" : ""}${value}`;
	// Guard letters stand in for the brackets, so only mid-text escapes apply.
	const guarded = toMarkdown({ type: "paragraph", children: [{ type: "text", value: `x${target}x` }] }, options)
		.replace(/\n$/u, "");
	const inner = guarded.replace(/^(?:x|&#(?:x0*78|0*120);)/iu, "").replace(/(?:x|&#(?:x0*78|0*120);)$/iu, "");
	return `${escaped ? "\\" : ""}[[${inner}]]`;
}

/** Undo backslash escapes in a raw token, for matching source against visible text. */
export function unescapeWikiSource(raw) {
	return raw.replace(/\\([!-/:-@[-`{-~])/gu, "$1");
}
