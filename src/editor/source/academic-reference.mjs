import { toMarkdown } from "mdast-util-to-markdown";
import { mdxToMarkdown } from "mdast-util-mdx";

export const ACADEMIC_REFERENCE = "AcademicReference";
/** Maggie's authored attribute order. */
export const ACADEMIC_FIELDS = ["title", "href", "year", "authors", "abstract"];
export const REQUIRED_ACADEMIC_FIELDS = ["title", "href", "year", "authors"];
const FIELD_SET = new Set(ACADEMIC_FIELDS);

/**
 * A citation the editor can rewrite: string attributes it knows, and a plain
 * text label. Expression attributes, unknown props or formatted labels keep
 * the citation a protected, read-only region.
 */
export function isEditableAcademicReference(node) {
	if (node?.type !== "mdxJsxTextElement" || node.name !== ACADEMIC_REFERENCE) return false;
	const attributes = node.attributes ?? [];
	const seen = new Set();
	for (const attribute of attributes) {
		if (attribute?.type !== "mdxJsxAttribute" || !FIELD_SET.has(attribute.name)
			|| typeof attribute.value !== "string" || seen.has(attribute.name)) return false;
		seen.add(attribute.name);
	}
	if (!REQUIRED_ACADEMIC_FIELDS.every((name) => seen.has(name))) return false;
	const children = node.children ?? [];
	return children.length > 0 && children.every((child) => child.type === "text")
		&& children.map((child) => child.value).join("").trim().length > 0;
}

/** Raw authored values, including any line breaks in the label. */
export function academicReferenceFields(node) {
	const fields = { label: (node.children ?? []).map((child) => child.value ?? "").join("") };
	for (const name of ACADEMIC_FIELDS) {
		const value = node.attributes?.find((attribute) => attribute.name === name)?.value;
		fields[name] = typeof value === "string" ? value : "";
	}
	return fields;
}

export const collapseWhitespace = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();

/** Fields as the inspector shows them. */
export function displayFields(fields) {
	return Object.fromEntries(["label", ...ACADEMIC_FIELDS].map((name) => [name, collapseWhitespace(fields[name])]));
}

/**
 * Apply submitted form values. A value the writer left as displayed keeps its
 * raw authored spelling, so untouched fields stay byte-for-byte.
 */
export function mergeAcademicEdit(current, submitted) {
	const next = {};
	for (const name of ["label", ...ACADEMIC_FIELDS]) {
		const raw = current?.[name] ?? "";
		const value = collapseWhitespace(submitted?.[name]);
		next[name] = value === collapseWhitespace(raw) ? raw : value;
	}
	return next;
}

export function validateAcademicFields(fields) {
	const errors = {};
	if (!collapseWhitespace(fields.label)) errors.label = "Add the inline citation text";
	if (!collapseWhitespace(fields.title)) errors.title = "Add the paper title";
	if (!collapseWhitespace(fields.authors)) errors.authors = "Add the authors";
	if (!collapseWhitespace(fields.year)) errors.year = "Add the year";
	const href = collapseWhitespace(fields.href);
	if (!href) errors.href = "Add a link to the paper";
	else if (!httpUrl(href)) errors.href = "Use a full http(s) link";
	return errors;
}

export function httpUrl(value) {
	try {
		const url = new URL(collapseWhitespace(value));
		return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
	} catch { return null; }
}

/** The mdast element for these fields, keeping a previous element's attribute order. */
export function academicReferenceMdast(fields, previous = null) {
	const order = [...(previous?.attributes ?? []).map((attribute) => attribute.name)
		.filter((name) => FIELD_SET.has(name))];
	for (const name of ACADEMIC_FIELDS) if (!order.includes(name)) order.push(name);
	const attributes = [];
	for (const name of order) {
		const value = fields[name] ?? "";
		if (!REQUIRED_ACADEMIC_FIELDS.includes(name) && !collapseWhitespace(value)) continue;
		attributes.push({ type: "mdxJsxAttribute", name, value });
	}
	return {
		type: "mdxJsxTextElement",
		name: ACADEMIC_REFERENCE,
		attributes,
		children: [{ type: "text", value: fields.label ?? "" }],
	};
}

/** A JSX string attribute. MDX decodes character references, so encode only what would be misread. */
export function attributeSource(name, value) {
	let text = String(value).replace(/\r\n?/gu, "\n");
	text = text.replace(/&(?=#?[0-9A-Za-z]+;)/gu, "&amp;");
	const quote = text.includes('"') && !text.includes("'") ? "'" : '"';
	if (quote === '"') text = text.replaceAll('"', "&quot;");
	return `${name}=${quote}${text}${quote}`;
}

const labelMarkdown = { extensions: [mdxToMarkdown()] };

/** Inline citation text, escaped so Markdown and MDX read it back as plain text. */
export function labelSource(label) {
	const guard = "x";
	const result = toMarkdown({ type: "paragraph", children: [{ type: "text", value: `${guard}${label}${guard}` }] },
		labelMarkdown).replace(/\n$/u, "");
	return result.replace(/^(?:x|&#(?:x0*78|0*120);)/iu, "").replace(/(?:x|&#(?:x0*78|0*120);)$/iu, "");
}

export function serializeAcademicReference(node) {
	if (!isEditableAcademicReference(node)) throw new Error("Academic reference needs a title, link, year, authors and label");
	const attributes = node.attributes.map((attribute) => attributeSource(attribute.name, attribute.value));
	const label = (node.children ?? []).map((child) => child.value).join("");
	return `<${ACADEMIC_REFERENCE} ${attributes.join(" ")}>${labelSource(label)}</${ACADEMIC_REFERENCE}>`;
}

/** Display names, "Michael Esterman and David Rothlein" or "Stephen Tong, Anupinder Kaur, et al." */
export function formatAuthorList(list) {
	const names = (list ?? []).map(collapseWhitespace).filter(Boolean);
	if (names.length <= 1) return names[0] ?? "";
	if (names.length === 2) return `${names[0]} and ${names[1]}`;
	if (names.length <= 4) return names.join(", ");
	return `${names.slice(0, 2).join(", ")}, et al.`;
}

function surname(name) {
	const cleaned = collapseWhitespace(name).replace(/,?\s*et al\.?$/iu, "");
	if (cleaned.includes(",")) return cleaned.split(",")[0].trim();
	const parts = cleaned.split(" ").filter(Boolean);
	// "S M Flaxman", "Michael Esterman", "Van Dongen": the last word unless it is an initial.
	const words = parts.filter((part) => !/^[A-Z]\.?$/u.test(part));
	if (!words.length) return parts.at(-1) ?? "";
	const particles = new Set(["van", "von", "de", "der", "den", "del", "da", "di", "le", "la", "du"]);
	let start = parts.lastIndexOf(words.at(-1));
	while (start > 0 && particles.has(parts[start - 1].toLowerCase())) start--;
	const result = parts.slice(start).join(" ");
	return result.charAt(0).toUpperCase() + result.slice(1);
}

function splitAuthors(authors) {
	if (Array.isArray(authors)) return authors;
	const text = collapseWhitespace(authors);
	if (!text) return [];
	const etAl = /,?\s*et al\.?$/iu.test(text);
	const names = text.replace(/,?\s*et al\.?$/iu, "")
		.split(/\s*(?:,|;|\band\b|&)\s*/u).filter(Boolean);
	return etAl ? [...names, "et al."] : names;
}

/** Inline text in Maggie's newer style: "Esterman and Rothlein, 2019", "Van Dongen et al., 2003". */
export function suggestAcademicLabel({ authors, authorList, year } = {}) {
	const names = splitAuthors(authorList?.length ? authorList : authors);
	const etAl = names.at(-1) === "et al.";
	const people = names.filter((name) => name !== "et al.");
	const yearText = String(year ?? "").match(/\d{4}/u)?.[0] ?? collapseWhitespace(year);
	let who = "";
	if (people.length === 1 && !etAl) who = surname(people[0]);
	else if (people.length === 2 && !etAl) who = `${surname(people[0])} and ${surname(people[1])}`;
	else if (people.length) who = `${surname(people[0])} et al.`;
	return [who, yearText].filter(Boolean).join(", ");
}

/** Bare DOIs and doi: prefixes become their doi.org link. */
export function normalizeAcademicInput(value) {
	const text = collapseWhitespace(value);
	const doi = text.match(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/iu)?.[1];
	if (doi) return `https://doi.org/${doi}`;
	return httpUrl(text);
}

const COMPONENT_PATH = `components/mdx/${ACADEMIC_REFERENCE}.astro`;
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** The content-relative path ("essays/foo/bar.mdx") of a file under src/content. */
export function contentPathOf(filePath) {
	const normalized = String(filePath ?? "").replaceAll("\\", "/");
	const marker = "/src/content/";
	const at = normalized.lastIndexOf(marker);
	return at < 0 ? null : normalized.slice(at + marker.length);
}

/**
 * The exact import specifier from a document at src/content/<contentPath> to
 * src/components/mdx/AcademicReference.astro, e.g. "../../../components/…" for
 * essays/foo/bar.mdx.
 */
export function academicImportSpecifier(contentPath) {
	const segments = String(contentPath ?? "").replaceAll("\\", "/").split("/");
	if (segments.length < 2 || segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
	// From src/content/<dirs…>/file.mdx: one ".." per directory, plus one out of src/content.
	return `${"../".repeat(segments.length)}${COMPONENT_PATH}`;
}

export function academicImportStatement(specifier) {
	return `import ${ACADEMIC_REFERENCE} from "${specifier}";`;
}

function importLinePattern(specifier, flags = "mu") {
	const target = specifier ? escapeRegExp(specifier) : `[^"'\\n]*${escapeRegExp(`${ACADEMIC_REFERENCE}.astro`)}`;
	return new RegExp(`^[ \\t]*import\\s+${ACADEMIC_REFERENCE}\\s+from\\s+(["'])${target}\\1;?[ \\t]*$`, flags);
}

const esmNodes = (document) => document.body.children.filter((node) => node.type === "mdxjsEsm" && node.position);

/** Every name a binding pattern declares: `x`, `{ a, b: c }`, `[d, ...e]`, `{ f = 1 }`, nested. */
function patternNames(pattern) {
	switch (pattern?.type) {
		case "Identifier": return [pattern.name];
		case "ObjectPattern":
			return pattern.properties.flatMap((item) => patternNames(item.type === "RestElement" ? item : item.value));
		case "ArrayPattern": return pattern.elements.flatMap(patternNames);
		case "AssignmentPattern": return patternNames(pattern.left);
		case "RestElement": return patternNames(pattern.argument);
		default: return [];
	}
}

function declaredNames(statement) {
	const node = statement.type.startsWith("Export") && statement.declaration ? statement.declaration : statement;
	if (node.type === "ImportDeclaration") return node.specifiers.map((item) => item.local.name);
	if (node.type === "VariableDeclaration") return node.declarations.flatMap((item) => patternNames(item.id));
	return node.id?.name ? [node.id.name] : [];
}

/**
 * Whether the document's ESM declares AcademicReference, read from the parsed
 * declarations so comments and formatting don't hide it. Any binding of the
 * name counts (an import, a destructured const, a function), so the editor
 * never adds a second declaration beside one the author wrote. With a specifier,
 * only a default import from exactly that path counts.
 */
export function hasAcademicImport(document, specifier = null) {
	return esmNodes(document).some((node) => {
		const statements = node.data?.estree?.body;
		if (!Array.isArray(statements)) return importLinePattern(specifier).test(node.value);
		return statements.some((statement) => {
			if (!specifier) return declaredNames(statement).includes(ACADEMIC_REFERENCE);
			return statement.type === "ImportDeclaration" && statement.source?.value === specifier
				&& statement.specifiers.some((item) => item.type === "ImportDefaultSpecifier"
					&& item.local.name === ACADEMIC_REFERENCE);
		});
	});
}

export function containsAcademicReference(node) {
	if (node?.type === "mdxJsxTextElement" || node?.type === "mdxJsxFlowElement") {
		if (node.name === ACADEMIC_REFERENCE) return true;
	}
	return (node?.children ?? []).some(containsAcademicReference);
}

function inferredSpecifier(esmSources) {
	for (const value of esmSources) {
		const prefix = value.match(/from\s+["']((?:\.\.\/)+)components\//u)?.[1];
		if (prefix) return `${prefix}${COMPONENT_PATH}`;
	}
	return `../../${COMPONENT_PATH}`;
}

/**
 * Add the component import a newly cited document needs. It goes after the
 * last authored import, or after the frontmatter (followed by a blank line)
 * when there is none. `document` is a parsed source document of `source`;
 * `specifier` is the exact path from academicImportSpecifier.
 */
export function withAcademicImport(source, document, { original = null, specifier = null } = {}) {
	// Authored citations without an import are the author's arrangement; only a
	// document gaining its first citation needs one added.
	if (!containsAcademicReference(document.body) || hasAcademicImport(document)
		|| (original && containsAcademicReference(original))) return { source, statement: null, specifier: null };
	const esm = esmNodes(document);
	const target = specifier ?? inferredSpecifier(esm.map((node) => node.value));
	const statement = academicImportStatement(target);
	const lineBreak = source.includes("\r\n") ? "\r\n" : "\n";
	if (esm.length) {
		const end = esm.at(-1).position.end.offset;
		return { source: source.slice(0, end) + lineBreak + statement + source.slice(end), statement, specifier: target };
	}
	const end = document.frontmatter.region.closingStart + 3;
	// An import needs a blank line before the prose, or MDX reads the prose as ESM.
	const rest = source.slice(end).replace(/^(?:\r?\n)*/u, "");
	return { source: source.slice(0, end) + lineBreak + lineBreak + statement + lineBreak + lineBreak + rest,
		statement, specifier: target };
}

/** Remove the import line for this exact specifier, for comparing the rest of the authored ESM. */
export function withoutAcademicImport(esmValue, specifier) {
	const pattern = importLinePattern(specifier);
	const match = pattern.exec(esmValue);
	if (!match) return esmValue;
	let start = match.index;
	let end = match.index + match[0].length;
	// Take one line break with the line: the one before it, or after it when it is first.
	const before = esmValue.slice(0, start).match(/\r?\n$/u)?.[0];
	if (before) start -= before.length;
	else end += esmValue.slice(end).match(/^\r?\n/u)?.[0].length ?? 0;
	return esmValue.slice(0, start) + esmValue.slice(end);
}
