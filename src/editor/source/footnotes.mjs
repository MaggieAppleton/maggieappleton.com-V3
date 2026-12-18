/**
 * The one Footnote shape the editor writes. Authored footnotes keep whatever
 * shell they were written with; new ones always use `<Footnote idName={N}>`.
 *
 * Footnote numbers on the page come from a CSS counter, so `idName` only has
 * to be unique: it ties the margin toggle's <label> to its checkbox. The site
 * passes `Footnote` to every article through `mdxComponents`, so documents
 * need no import for it.
 */
export const FOOTNOTE = "Footnote";

const NEW_SHELL = /^<Footnote idName=\{([1-9]\d{0,5})\}>$/u;
const AUTHORED_ID = /<Footnote\b[^>]*?\b(?:idName|id)=\{?\s*["']?(\d{1,6})["']?\s*\}?/gu;

export function footnoteOpening(id) {
	if (!Number.isSafeInteger(id) || id < 1) throw new Error("Footnote number must be a positive integer");
	return `<Footnote idName={${id}}>`;
}

export const FOOTNOTE_CLOSING = "</Footnote>";

/** Whether an opening tag is exactly the shell the editor creates. */
export function isNewFootnoteOpening(opening) {
	return NEW_SHELL.test(opening);
}

export function footnoteAttributes(id) {
	footnoteOpening(id);
	return [{ type: "mdxJsxAttribute", name: "idName",
		value: { type: "mdxJsxAttributeValueExpression", value: String(id) } }];
}

/** The numeric idName/id of a Footnote's attribute list, or null. */
export function footnoteIdOf(attributes) {
	const attribute = (attributes ?? []).find((item) => item?.name === "idName")
		?? (attributes ?? []).find((item) => item?.name === "id");
	const raw = typeof attribute?.value === "string" ? attribute.value : attribute?.value?.value;
	const id = Number(String(raw ?? "").trim());
	return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Whether an mdast node is a Footnote the editor created this session. */
export function isNewFootnoteNode(node) {
	return node?.type === "mdxJsxTextElement" && node.name === FOOTNOTE
		&& node.attributes?.length === 1 && node.attributes[0].type === "mdxJsxAttribute"
		&& node.attributes[0].name === "idName"
		&& node.attributes[0].value?.type === "mdxJsxAttributeValueExpression"
		&& isNewFootnoteOpening(`<Footnote idName={${node.attributes[0].value.value}}>`);
}

/** Every Footnote number spelled in a source, including inside read-only regions. */
export function footnoteIdsInSource(source) {
	return [...String(source).matchAll(AUTHORED_ID)].map((match) => Number(match[1]));
}

/** One past the largest number in use, so a new footnote never collides. */
export function nextFootnoteId(ids) {
	let max = 0;
	for (const id of ids) if (Number.isSafeInteger(id) && id > max) max = id;
	return max + 1;
}
