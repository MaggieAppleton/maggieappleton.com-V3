import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { defaultHandlers, toMarkdown } from "mdast-util-to-markdown";
import { mdxToMarkdown } from "mdast-util-mdx";
import { gfmToMarkdown } from "mdast-util-gfm";
import { parseFrontmatter, frontmatterPatches } from "./frontmatter.mjs";
import { openingTagEnd } from "./jsx-shell.mjs";
import { FOOTNOTE_CLOSING, isNewFootnoteNode } from "./footnotes.mjs";
import { definitionIdentifiers, restoreWikiReferences, wikiTokenSource } from "./wiki-token.mjs";
import { preserveLiteralBlankLines, spliceDecodedText } from "./text-source.mjs";
import {
	isEditableAcademicReference,
	serializeAcademicReference,
	withAcademicImport,
	withoutAcademicImport,
} from "./academic-reference.mjs";
import {
	assertProtectedRegions,
	createSourceLedger,
	identityOf,
	isProtected,
	sameSemantic,
	semanticNode,
	semanticFingerprint,
	sameSupportedStructure,
	reconcileIdentities,
	markInsertedSubtree,
} from "./source-ledger.mjs";

export { markInsertedSubtree };

const parser = unified()
	.use(remarkParse)
	.use(remarkMdx)
	.use(remarkFrontmatter, ["yaml"])
	.use(remarkGfm);

const wikiOptions = new WeakMap();

/** Wiki tokens must not spell a label the document defines as a reference link. */
function wikiOptionsFor(ledger) {
	if (!ledger) return {};
	if (!wikiOptions.has(ledger)) {
		wikiOptions.set(ledger, { definitions: definitionIdentifiers(ledger.nodes.get(ledger.rootId).snapshot) });
	}
	return wikiOptions.get(ledger);
}

function markdownOptions(ledger) {
	const wiki = wikiOptionsFor(ledger);
	return { bullet: "-", extensions: [mdxToMarkdown(), gfmToMarkdown()],
		handlers: {
			text: (...args) => preserveLiteralBlankLines(defaultHandlers.text(...args)),
			editorWikiLink: (node) => wikiTokenSource(node.value, wiki),
			editorEscapedWiki: (node) => wikiTokenSource(node.value, { ...wiki, escaped: true }),
		} };
}

function restoreBomOffsets(root) {
	// Micromark discards a leading BOM before counting offsets. The source ledger
	// uses JavaScript string indices, so restore that one omitted code unit.
	function visit(node, isRoot = false) {
		if (node.position) {
			if (!isRoot) node.position.start.offset += 1;
			node.position.end.offset += 1;
		}
		for (const child of node.children ?? []) visit(child);
	}
	visit(root, true);
}

function parseSource(source) {
	if (typeof source !== "string") throw new TypeError("Source must be a string");
	const root = parser.parse(source);
	if (source.startsWith("\uFEFF")) restoreBomOffsets(root);
	restoreWikiReferences(root, source);
	const yamlNodes = root.children.filter((node) => node.type === "yaml");
	if (yamlNodes.length !== 1 || root.children[0] !== yamlNodes[0]) {
		throw new Error("MDX document needs one leading YAML frontmatter block");
	}
	const frontmatter = parseFrontmatter(source, yamlNodes[0]);
	root.children = root.children.filter((node) => node !== yamlNodes[0]);
	return { root, frontmatter };
}

/** Parse authored MDX and retain exact source spans for later targeted patches. */
export function createSourceDocument(source) {
	const { root, frontmatter } = parseSource(source);
	const ledger = createSourceLedger(root, source);
	return { source, body: root, metadata: frontmatter.metadata, ledger, frontmatter };
}

const PHRASING_TYPES = new Set(["text", "emphasis", "strong", "delete", "inlineCode", "link", "break"]);

/** Protected nodes that already exist in the source keep their authored text, not a re-serialization. */
function withVerbatimProtected(node, ledger) {
	const entry = ledger.nodes.get(identityOf(node));
	if (isEditableAcademicReference(node)) {
		// mdast's own JSX serializer would respell untouched citations.
		return { type: "html", value: entry && sameSemantic(node, entry.snapshot)
			? ledger.source.slice(entry.start, entry.end) : serializeAcademicReference(node) };
	}
	if (entry?.protected && sameSemantic(node, entry.snapshot)) {
		return { type: "html", value: ledger.source.slice(entry.start, entry.end) };
	}
	if (!node.children) return node;
	let changed = false;
	const children = node.children.map((child) => {
		const next = withVerbatimProtected(child, ledger);
		if (next !== child) changed = true;
		return next;
	});
	return changed ? { ...node, children } : node;
}

function markdownFragment(original, { first = true, last = true } = {}, ledger) {
	const node = ledger ? withVerbatimProtected(original, ledger) : original;
	if (!PHRASING_TYPES.has(node.type)) {
		const result = toMarkdown(node, markdownOptions(ledger));
		return result.endsWith("\n") ? result.slice(0, -1) : result;
	}
	// MDX and GFM escapes such as \{, \< and \~ apply only inside a paragraph.
	// Plain guard letters stand in for neighbouring siblings, so a fragment in
	// mid-paragraph does not gain the escapes a paragraph edge needs.
	const guard = () => ({ type: "text", value: "x" });
	const children = [...(first ? [] : [guard()]), node, ...(last ? [] : [guard()])];
	let result = toMarkdown({ type: "paragraph", children }, markdownOptions(ledger)).replace(/\n$/u, "");
	// A guard beside punctuation in emphasis may serialize as a character
	// reference. Remove the complete spelling rather than a single character.
	if (!first) result = result.replace(/^(?:x|&#(?:x0*78|0*120);)/iu, "");
	if (!last) result = result.replace(/(?:x|&#(?:x0*78|0*120);)$/iu, "");
	return result;
}

/** A paragraph that opens with import/export would be read as MDX ESM. */
function guardParagraphStart(source) {
	return source.replace(/^(?:import|export)\b/u, (word) => `&#${word.codePointAt(0)};${word.slice(1)}`);
}

function changedTextSource(node, entry, ledger) {
	let parentId = entry.parentId;
	let jsxWhitespace = false;
	while (parentId) {
		const parent = ledger.nodes.get(parentId);
		if ((parent.type === "mdxJsxFlowElement" || parent.type === "mdxJsxTextElement")
			&& ["IntroParagraph", "Footnote", "AssumedAudience"].includes(parent.snapshot.name)) {
			jsxWhitespace = true;
			break;
		}
		parentId = parent.parentId;
	}
	return spliceDecodedText(ledger.source.slice(entry.start, entry.end),
		entry.snapshot.value, node.value, { jsxWhitespace });
}

function withoutChildren(node) {
	const plain = semanticNode(node);
	delete plain.children;
	return plain;
}

function hasProtectedDescendant(node, ledger) {
	for (const child of node.children ?? []) {
		if (ledger.nodes.get(identityOf(child))?.protected || hasProtectedDescendant(child, ledger)) return true;
	}
	return false;
}

function defaultSeparator(parent, entry, ledger) {
	if (["root", "blockquote", "listItem", "mdxJsxFlowElement"].includes(parent.type)) return "\n\n";
	if (parent.type === "list") {
		const lineStart = ledger.source.lastIndexOf("\n", entry.start - 1) + 1;
		const indent = ledger.source.slice(lineStart, entry.start);
		return `\n${indent}`;
	}
	return "";
}

function insertIntoEmptyComponent(node, entry, ledger, renderNode) {
	const source = ledger.source.slice(entry.start, entry.end);
	const openEnd = openingTagEnd(source);
	if (source.slice(0, openEnd).trimEnd().endsWith("/")) {
		throw new Error(`Cannot add prose to self-closing ${node.name}`);
	}
	const closeStart = source.lastIndexOf(`</${node.name}`);
	if (closeStart <= openEnd) throw new Error(`Cannot find ${node.name} closing tag`);
	const interior = source.slice(openEnd + 1, closeStart);
	const lineBreak = source.includes("\r\n") ? "\r\n" : "\n";
	const spacing = interior;
	return source.slice(0, openEnd + 1)
		+ spacing
		+ node.children.map(renderNode).join(node.type === "mdxJsxFlowElement" ? lineBreak + lineBreak : "")
		+ spacing
		+ source.slice(closeStart);
}

function listMarkerEnd(source) {
	if ("-+*".includes(source[0])) return 1;
	let index = 0;
	while (index < source.length && source[index] >= "0" && source[index] <= "9") index++;
	if (index && (source[index] === "." || source[index] === ")")) return index + 1;
	throw new Error("Cannot locate moved list item marker");
}

function destinationListMarker(list, index, ledger) {
	const originalList = ledger.nodes.get(identityOf(list));
	const firstItem = ledger.nodes.get(originalList?.childIds[0]);
	const firstSource = firstItem ? ledger.source.slice(firstItem.start, firstItem.end) : null;
	const authoredMarker = firstSource?.slice(0, listMarkerEnd(firstSource));
	if (list.ordered) {
		const punctuation = authoredMarker?.at(-1) === ")" ? ")" : ".";
		return `${(list.start ?? 1) + index}${punctuation}`;
	}
	return authoredMarker && "-+*".includes(authoredMarker) ? authoredMarker : "-";
}

function contextualListItem(source, child, list, index, ledger) {
	const oldEntry = ledger.nodes.get(identityOf(child));
	const sameParent = oldEntry?.parentId === identityOf(list);
	const originalIndex = ledger.nodes.get(identityOf(list))?.childIds.indexOf(identityOf(child));
	if (sameParent && (!list.ordered || originalIndex === index)) return source;
	const marker = destinationListMarker(list, index, ledger);
	const markerEnd = listMarkerEnd(source);
	return marker + source.slice(markerEnd);
}

function preserveUnderscoreEmphasis(text, child, next, ledger) {
	if (child.type !== "text" || next?.type !== "emphasis") return text;
	const nextEntry = ledger.nodes.get(identityOf(next));
	if (!nextEntry || ledger.source[nextEntry.start] !== "_") return text;
	const original = ledger.nodes.get(identityOf(child));
	if (original && text === ledger.source.slice(original.start, original.end)) return text;
	const last = Array.from(text).at(-1);
	if (!last || !/[\p{L}\p{N}]/u.test(last)) return text;
	// An underscore cannot open emphasis after a word character. Encoding that
	// character keeps the visible text and the untouched underscore source.
	return text.slice(0, -last.length) + `&#${last.codePointAt(0)};`;
}

function renderChildren(node, entry, ledger, renderNode) {
	const oldChildren = entry.childIds.map((id) => ledger.nodes.get(id));
	const children = node.children ?? [];
	if (oldChildren.length === 0) {
		if (children.length === 0) return ledger.source.slice(entry.start, entry.end);
		if (node.type === "mdxJsxTextElement" || node.type === "mdxJsxFlowElement") {
			return insertIntoEmptyComponent(node, entry, ledger, renderNode);
		}
		if (node.type === "root") {
			return ledger.source + children.map(renderNode).join(defaultSeparator(node, entry, ledger));
		}
		throw new Error(`Cannot insert content into an empty ${node.type} without changing its source wrapper`);
	}
	const oldIds = entry.childIds;
	const newIds = children.map(identityOf);
	const sameOrder = oldIds.length === newIds.length && oldIds.every((id, index) => id === newIds[index]);
	let text = ledger.source.slice(entry.start, oldChildren[0].start);
	for (let index = 0; index < children.length; index++) {
		const child = children[index];
		if (index > 0) {
			const previousId = newIds[index - 1];
			const currentId = newIds[index];
			const previousOldIndex = oldIds.indexOf(previousId);
			const currentOldIndex = oldIds.indexOf(currentId);
			const adjacent = previousOldIndex >= 0 && currentOldIndex === previousOldIndex + 1;
			text += adjacent
				? ledger.source.slice(oldChildren[previousOldIndex].end, oldChildren[currentOldIndex].start)
				: defaultSeparator(node, entry, ledger);
		} else if (sameOrder) {
			// The original prefix already contains the exact leading whitespace.
		}
		let childSource = preserveUnderscoreEmphasis(renderNode(child,
			{ first: index === 0, last: index === children.length - 1 }), child, children[index + 1], ledger);
		if ((node.type === "emphasis" || node.type === "strong") && child.type === "text") {
			// A typed space must not turn *words * into literal asterisks. Keep
			// the authored markers and encode whitespace at their inner edges.
			const encode = (value) => Array.from(value, (character) => `&#${character.codePointAt(0)};`).join("");
			if (index === 0) childSource = childSource.replace(/^\s+/u, encode);
			if (index === children.length - 1) childSource = childSource.replace(/\s+$/u, encode);
		}
		if (node.type === "paragraph" && index === children.length - 1 && child.type === "text"
			&& child.value.endsWith(" ")) {
			// Markdown discards literal spaces at a paragraph end. Character references
			// retain the spaces the editor still shows without creating a hard break.
			childSource = childSource.replace(/ +$/u, (spaces) => "&#32;".repeat(spaces.length));
		}
		text += node.type === "list"
			? contextualListItem(childSource, child, node, index, ledger)
			: childSource;
	}
	text += ledger.source.slice(oldChildren.at(-1).end, entry.end);
	return text;
}

function blockquoteDepth(id, ledger) {
	let depth = 0;
	for (let entry = ledger.nodes.get(id); entry; entry = ledger.nodes.get(entry.parentId)) {
		if (entry.type === "blockquote") depth++;
	}
	return depth;
}

function renderBody(document, body) {
	const { ledger } = document;
	reconcileIdentities(body, ledger);
	assertProtectedRegions(body, ledger);
	const stack = [];
	function renderNode(node, position) {
		const parent = stack.at(-1);
		stack.push(node);
		let source;
		try { source = renderNodeSource(node, position); } finally { stack.pop(); }
		const entry = ledger.nodes.get(identityOf(node));
		if (entry && parent && entry.parentId !== identityOf(parent)) {
			// Authored source of a node moved out of a blockquote keeps its "> "
			// continuation markers; drop one per quote level it left.
			const levels = blockquoteDepth(entry.parentId, ledger)
				- stack.filter((ancestor) => ancestor.type === "blockquote").length;
			for (let level = 0; level < levels; level++) source = source.replace(/\n([ \t]*)>[ \t]?/gu, "\n$1");
		}
		return node.type === "paragraph" ? guardParagraphStart(source) : source;
	}
	function renderNodeSource(node, position) {
		const entry = ledger.nodes.get(identityOf(node));
		if (!entry) {
			if (node.type === "editorWikiLink" || node.type === "editorEscapedWiki") {
				return wikiTokenSource(node.value, { ...wikiOptionsFor(ledger), escaped: node.type === "editorEscapedWiki" });
			}
			if (isNewFootnoteNode(node)) {
				// The editor's own footnote shell; its prose renders like any new phrasing.
				const children = node.children ?? [];
				return `<Footnote idName={${node.attributes[0].value.value}}>`
					+ children.map((child, index) => renderNode(child,
						{ first: index === 0, last: index === children.length - 1 })).join("")
					+ FOOTNOTE_CLOSING;
			}
			if (isEditableAcademicReference(node)) return serializeAcademicReference(node);
			if (isProtected(node) || node.type.startsWith("mdxJsx")) {
				throw new Error(`Cannot insert unsupported ${node.type} content`);
			}
			return markdownFragment(node, position, ledger);
		}
		if (sameSemantic(node, entry.snapshot)) return ledger.source.slice(entry.start, entry.end);
		if (entry.protected) throw new Error(`Protected ${entry.type} source cannot be edited`);
		if (entry.type === "text" && node.type === "text") return changedTextSource(node, entry, ledger);
		if (isEditableAcademicReference(node) && entry.type === "mdxJsxTextElement") {
			return serializeAcademicReference(node);
		}
		const wrapperChanged = node.type !== entry.type
			|| !sameSemantic(withoutChildren(node), withoutChildren(entry.snapshot));
		if (entry.type === "mdxJsxFlowElement" || entry.type === "mdxJsxTextElement") {
			if (wrapperChanged) throw new Error(`Component ${entry.snapshot.name} wrapper and attributes are read-only`);
		}
		if (wrapperChanged) {
			if (hasProtectedDescendant(node, ledger)) {
				throw new Error(`Cannot rewrite ${entry.type} around protected content`);
			}
			return markdownFragment(node, position, ledger);
		}
		if (node.children) return renderChildren(node, entry, ledger, renderNode);
		return markdownFragment(node, position, ledger);
	}
	return renderNode(body);
}

function applyPatches(source, patches) {
	let result = source;
	for (const patch of [...patches].sort((a, b) => b.start - a.start)) {
		result = result.slice(0, patch.start) + patch.text + result.slice(patch.end);
	}
	return result;
}

const originalProjections = new WeakMap();

function protectedProjection(document) {
	const cached = originalProjections.get(document);
	if (cached) return cached;
	const regions = [];
	function visit(node) {
		if (isProtected(node)) regions.push(semanticFingerprint(node));
		for (const child of node.children ?? []) visit(child);
	}
	visit(document.body);
	regions.sort();
	originalProjections.set(document, regions);
	return regions;
}

/** The parsed body as it was before this serializer added a component import. */
function withoutAddedImport(root, specifier) {
	const children = [];
	for (const child of root.children) {
		if (child.type !== "mdxjsEsm") {
			children.push(child);
			continue;
		}
		const value = withoutAcademicImport(child.value, specifier);
		if (value.trim()) children.push(value === child.value ? child : { ...child, value });
	}
	return { ...root, children };
}

/** Return a validated candidate source; callers decide whether a disk write is needed. */
export function serializeSourceDocument(document, options) {
	return serializeSourceDocumentWithParse(document, options).source;
}

/** Like serializeSourceDocument, also returning the parse of the candidate so callers need not repeat it. */
export function serializeSourceDocumentWithParse(document, { body = document.body, metadataPatch = {},
	academicImportSpecifier = null } = {}) {
	if (!document?.ledger || !body || body.type !== "root") throw new TypeError("Invalid source document");
	const nextBodySource = renderBody(document, body);
	const patches = frontmatterPatches(document.frontmatter, metadataPatch);
	let candidate = applyPatches(nextBodySource, patches);
	if (candidate === document.source) return { source: candidate, parsed: document };
	let reparsed = createSourceDocument(candidate);
	const imported = withAcademicImport(candidate, reparsed,
		{ original: document.body, specifier: academicImportSpecifier });
	if (imported.statement) {
		candidate = imported.source;
		reparsed = createSourceDocument(candidate);
	}
	const originalProtected = protectedProjection(document);
	const newProtected = imported.statement
		? protectedProjection({ body: withoutAddedImport(reparsed.body, imported.specifier) }) : protectedProjection(reparsed);
	if (JSON.stringify(originalProtected) !== JSON.stringify(newProtected)) {
		throw Object.assign(new Error("Edited source changed protected MDX content"),
			{ code: "MDX_PROTECTED_CONTENT_CHANGED" });
	}
	if (!sameSupportedStructure(body, imported.statement ? withoutAddedImport(reparsed.body, imported.specifier) : reparsed.body)) {
		throw Object.assign(new Error("Edited source changed the requested MDX structure"),
			{ code: "MDX_STRUCTURE_MISMATCH" });
	}
	return { source: candidate, parsed: reparsed };
}
