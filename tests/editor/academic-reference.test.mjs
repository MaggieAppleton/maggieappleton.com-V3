import assert from "node:assert/strict";
import test from "node:test";
import { $createParagraphNode, $createRangeSelection, $createTextNode, $getRoot, $setSelection, createEditor } from "lexical";

import { createSourceDocument, serializeSourceDocument } from "../../src/editor/source/document.mjs";
import { isProtected } from "../../src/editor/source/source-ledger.mjs";
import {
	academicImportSpecifier,
	hasAcademicImport,
	academicReferenceFields,
	contentPathOf,
	academicReferenceMdast,
	attributeSource,
	displayFields,
	formatAuthorList,
	isEditableAcademicReference,
	mergeAcademicEdit,
	normalizeAcademicInput,
	serializeAcademicReference,
	suggestAcademicLabel,
	validateAcademicFields,
} from "../../src/editor/source/academic-reference.mjs";
import {
	$citationAtCaret,
	$createAcademicReferenceNode,
	$deleteAcademicReference,
	$isAcademicReferenceNode,
	$unwrapAcademicReference,
	AcademicReferenceNode,
} from "../../src/editor/client/mdx-adapter/academic-reference-node.mjs";
import { assertPermittedSourceChange } from "../../src/editor/server/validate-document.mjs";

const IMPORT = 'import AcademicReference from "../../components/mdx/AcademicReference.astro";';
const NOTE_RECORD = { collection: "notes", path: "/garden/src/content/notes/example.mdx" };
const frontmatter = ["---", 'title: "Example"', "type: note", 'startDate: "2026-12-01"', 'updated: "2026-12-01"',
	"growthStage: seedling", "---", ""].join("\n");
const esterman = '<AcademicReference title="Models of sustained attention" href="https://doi.org/10.1016/j.copsyc.2019.03.005" year="2019" authors="Michael Esterman and David Rothlein">Esterman and Rothlein, 2019</AcademicReference>';
// Maggie's older citations put the label on a continuation line.
const flaxman = '<AcademicReference title="Morning sickness: a mechanism for protecting mother and embryo" href="https://pubmed.ncbi.nlm.nih.gov/10858967/" year="2000" authors="S M Flaxman, P W Sherman" abstract="Approximately two-thirds of women experience nausea.">Flaxman & Sherman,\n2000</AcademicReference>';
const cited = `${frontmatter}\n${IMPORT}\nimport Spacer from "../../components/mdx/Spacer.astro";\n\nAttention ebbs and flows (${esterman}).\n\nAversions to some foods have a sensible basis\n(${flaxman}). The same goes for caffeine.\n`;

function nodesMatching(node, predicate, result = []) {
	if (predicate(node)) result.push(node);
	for (const child of node.children ?? []) nodesMatching(child, predicate, result);
	return result;
}
const citations = (body) => nodesMatching(body, (node) => node.name === "AcademicReference");

test("authored string citations are editable; expression props, unknown props and formatted labels stay protected", () => {
	const document = createSourceDocument(cited);
	const [first, second] = citations(document.body);
	assert.equal(isEditableAcademicReference(first), true);
	assert.equal(isProtected(first), false);
	assert.deepEqual(academicReferenceFields(second), {
		label: "Flaxman & Sherman,\n2000", title: "Morning sickness: a mechanism for protecting mother and embryo",
		href: "https://pubmed.ncbi.nlm.nih.gov/10858967/", year: "2000", authors: "S M Flaxman, P W Sherman",
		abstract: "Approximately two-thirds of women experience nausea.",
	});
	for (const source of [
		`<AcademicReference title="T" href="https://a.example" year={2020} authors="A">A, 2020</AcademicReference>`,
		`<AcademicReference title="T" href="https://a.example" year="2020" authors="A" note="x">A, 2020</AcademicReference>`,
		`<AcademicReference title="T" href="https://a.example" year="2020" authors="A">*A*, 2020</AcademicReference>`,
		`<AcademicReference title="T" href="https://a.example" year="2020" authors="A" />`,
		`<AcademicReference title="T" year="2020" authors="A">A, 2020</AcademicReference>`,
	]) {
		const [node] = citations(createSourceDocument(`${frontmatter}\nText ${source} here.\n`).body);
		assert.equal(isEditableAcademicReference(node), false, source);
		assert.equal(isProtected(node), true, source);
	}
});

test("every authored citation in the garden is editable and re-serializes byte-for-byte", async () => {
	const { readFile } = await import("node:fs/promises");
	const files = ["notes/agent-time-human-time.mdx", "essays/lodestone.mdx", "essays/ai-enlightenment.mdx",
		"essays/growing-a-human.mdx", "notes/birth-probability.mdx"];
	let count = 0;
	for (const file of files) {
		const source = await readFile(new URL(`../../src/content/${file}`, import.meta.url), "utf8");
		const document = createSourceDocument(source);
		for (const node of citations(document.body)) {
			count++;
			assert.equal(isEditableAcademicReference(node), true, file);
			assert.equal(serializeAcademicReference(node),
				source.slice(node.position.start.offset, node.position.end.offset), file);
		}
		assert.equal(serializeSourceDocument(document), source, file);
	}
	assert.ok(count >= 17);
});

test("editing one citation rewrites only that element and keeps others byte-for-byte", () => {
	const document = createSourceDocument(cited);
	const body = structuredClone(document.body);
	const [first, second] = citations(body);
	const fields = mergeAcademicEdit(academicReferenceFields(first), {
		...displayFields(academicReferenceFields(first)), label: "Esterman & Rothlein, 2019", year: "2020" });
	Object.assign(first, academicReferenceMdast(fields, first), { data: first.data });
	const result = serializeSourceDocument(document, { body });
	assert.equal(result, cited.replace(esterman, esterman.replace('year="2019"', 'year="2020"')
		.replace(">Esterman and Rothlein, 2019<", ">Esterman & Rothlein, 2019<")));
	assert.ok(result.includes(flaxman));
	assert.ok(isEditableAcademicReference(second));
});

test("untouched raw fields survive an edit to another field, including a multi-line label", () => {
	const [, second] = citations(createSourceDocument(cited).body);
	const raw = academicReferenceFields(second);
	const shown = displayFields(raw);
	assert.equal(shown.label, "Flaxman & Sherman, 2000");
	const next = mergeAcademicEdit(raw, { ...shown, title: "Morning sickness" });
	assert.equal(next.label, "Flaxman & Sherman,\n2000");
	assert.equal(next.title, "Morning sickness");
	assert.equal(mergeAcademicEdit(raw, { ...shown, label: "Flaxman and Sherman, 2000" }).label, "Flaxman and Sherman, 2000");
});

test("attribute and label escaping round-trips quotes, entities, braces and Markdown", () => {
	assert.equal(attributeSource("title", 'Plain "quoted" title'), `title='Plain "quoted" title'`);
	assert.equal(attributeSource("title", `Both "double" and 'single'`), `title="Both &quot;double&quot; and 'single'"`);
	assert.equal(attributeSource("href", "https://a.example/?a=1&b=2"), 'href="https://a.example/?a=1&b=2"');
	assert.equal(attributeSource("abstract", "Literal &amp; and &#169; stay literal"),
		'abstract="Literal &amp;amp; and &amp;#169; stay literal"');
	const fields = { label: "Lee *et al.*, {2025} <b>", title: `Both "double" and 'single' {braces} <tags> & &amp;`,
		href: "https://a.example/?a=1&b=2", year: "2025", authors: "H Lee, A Sarkar, et al.", abstract: "Line one\nline two" };
	const source = `${frontmatter}\n${IMPORT}\n\nIntro.\n`;
	const document = createSourceDocument(source);
	const body = structuredClone(document.body);
	const paragraph = body.children.at(-1);
	paragraph.children.push({ type: "text", value: " See " }, academicReferenceMdast(fields));
	const result = serializeSourceDocument(document, { body });
	const [node] = citations(createSourceDocument(result).body);
	assert.deepEqual(academicReferenceFields(node), fields);
	assert.match(result, /Intro\. See <AcademicReference title="Both &quot;double&quot; and 'single' \{braces\} <tags> & &amp;amp;"/);
});

test("a document's first citation gains the import after its last import, matching its relative path", () => {
	const source = `${frontmatter}\nimport Spacer from "../../../components/mdx/Spacer.astro";\n\nSustained attention ebbs and flows.\n`;
	const document = createSourceDocument(source);
	const body = structuredClone(document.body);
	const paragraph = body.children.at(-1);
	paragraph.children = [{ type: "text", value: "Sustained attention ebbs and flows " },
		academicReferenceMdast({ label: "Esterman and Rothlein, 2019", title: "Models of sustained attention",
			href: "https://doi.org/10.1016/j.copsyc.2019.03.005", year: "2019", authors: "Michael Esterman and David Rothlein" }),
		{ type: "text", value: "." }];
	assert.equal(serializeSourceDocument(document, { body }), `${frontmatter}\nimport Spacer from "../../../components/mdx/Spacer.astro";\nimport AcademicReference from "../../../components/mdx/AcademicReference.astro";\n\nSustained attention ebbs and flows ${esterman}.\n`);
});

test("without imports, the citation import goes right after the frontmatter; existing imports are not repeated", () => {
	const source = `${frontmatter}\nPlain prose.\n`;
	const document = createSourceDocument(source);
	const body = structuredClone(document.body);
	body.children[0].children.push({ type: "text", value: " " }, academicReferenceMdast({ label: "Lee, 2025", title: "T",
		href: "https://a.example", year: "2025", authors: "H Lee" }));
	const result = serializeSourceDocument(document, { body });
	assert.equal(result, `${frontmatter}\n${IMPORT}\n\nPlain prose. <AcademicReference title="T" href="https://a.example" year="2025" authors="H Lee">Lee, 2025</AcademicReference>\n`);

	const already = createSourceDocument(cited);
	const again = structuredClone(already.body);
	again.children.at(-1).children.push({ type: "text", value: " " }, academicReferenceMdast({ label: "Lee, 2025", title: "T",
		href: "https://a.example", year: "2025", authors: "H Lee" }));
	assert.equal(serializeSourceDocument(already, { body: again }).split(IMPORT).length, 2);
});

test("the save validator accepts the added citation import but no other ESM change", async () => {
	const original = `${frontmatter}\nPlain prose.\n`;
	const candidate = `${frontmatter}\n${IMPORT}\n\nPlain prose. <AcademicReference title="T" href="https://a.example" year="2025" authors="H Lee">Lee, 2025</AcademicReference>\n`;
	await assertPermittedSourceChange({ originalSource: original, candidateSource: candidate, record: NOTE_RECORD });
	await assert.rejects(assertPermittedSourceChange({ originalSource: original,
		candidateSource: candidate.replace(IMPORT, `${IMPORT}\nimport Other from "./Other.astro";`), record: NOTE_RECORD }),
	/Protected MDX source changed/);
	// Editing an authored citation's props is a permitted writing change now.
	await assertPermittedSourceChange({ originalSource: cited,
		candidateSource: cited.replace('year="2019"', 'year="2020"'), record: NOTE_RECORD });
});

test("label suggestions follow Maggie's Author, Year style", () => {
	assert.equal(suggestAcademicLabel({ authors: "Michael Esterman and David Rothlein", year: "2019" }), "Esterman and Rothlein, 2019");
	assert.equal(suggestAcademicLabel({ authorList: ["Hans P A Van Dongen", "Greg Maislin", "Janet Mullington"], year: "2003-03-15" }),
		"Van Dongen et al., 2003");
	assert.equal(suggestAcademicLabel({ authors: "S M Flaxman, P W Sherman", year: "2000" }), "Flaxman and Sherman, 2000");
	assert.equal(suggestAcademicLabel({ authors: "Stephen Tong, Anupinder Kaur, et al.", year: "2008" }), "Tong et al., 2008");
	assert.equal(suggestAcademicLabel({ authors: "M Gerlich", year: "2025" }), "Gerlich, 2025");
	assert.equal(suggestAcademicLabel({ authorList: ["Esterman, Michael"], year: "" }), "Esterman");
	assert.equal(formatAuthorList(["A One", "B Two", "C Three", "D Four", "E Five"]), "A One, B Two, et al.");
});

test("DOI and URL input normalizes, and required fields are validated", () => {
	assert.equal(normalizeAcademicInput("10.1016/j.copsyc.2019.03.005"), "https://doi.org/10.1016/j.copsyc.2019.03.005");
	assert.equal(normalizeAcademicInput("doi: 10.1073/pnas.1102001108"), "https://doi.org/10.1073/pnas.1102001108");
	assert.equal(normalizeAcademicInput("https://arxiv.org/abs/2404.04516"), "https://arxiv.org/abs/2404.04516");
	assert.equal(normalizeAcademicInput("javascript:alert(1)"), null);
	assert.deepEqual(Object.keys(validateAcademicFields({ label: " ", title: "", authors: "", year: "", href: "ftp://x" })).sort(),
		["authors", "href", "label", "title", "year"]);
	assert.deepEqual(validateAcademicFields({ label: "A, 2020", title: "T", authors: "A", year: "2020", href: "https://a.example" }), {});
});

function lexicalEditor() {
	return createEditor({ namespace: "academic-test", nodes: [AcademicReferenceNode], onError: (error) => { throw error; } });
}

const fields = { label: "Esterman and Rothlein, 2019", title: "Models of sustained attention",
	href: "https://doi.org/10.1016/j.copsyc.2019.03.005", year: "2019", authors: "Michael Esterman and David Rothlein", abstract: "" };

function paragraphWith(editor, before, after) {
	let key;
	editor.update(() => {
		const node = $createAcademicReferenceNode(fields);
		key = node.getKey();
		$getRoot().clear().append($createParagraphNode().append($createTextNode(before), node, $createTextNode(after)));
	}, { discrete: true });
	return key;
}

const text = (editor) => editor.getEditorState().read(() => $getRoot().getTextContent());

test("unwrapping keeps the inline citation text in place", () => {
	const editor = lexicalEditor();
	const key = paragraphWith(editor, "Attention ebbs (", ").");
	editor.update(() => assert.equal($unwrapAcademicReference(key), true), { discrete: true });
	assert.equal(text(editor), "Attention ebbs (Esterman and Rothlein, 2019).");
	editor.getEditorState().read(() => assert.equal($getRoot().getAllTextNodes().some($isAcademicReferenceNode), false));
});

test("deleting removes the citation and the parentheses that held only it", () => {
	const editor = lexicalEditor();
	const key = paragraphWith(editor, "Attention ebbs (", ").");
	editor.update(() => assert.equal($deleteAcademicReference(key), true), { discrete: true });
	assert.equal(text(editor), "Attention ebbs.");
	const other = paragraphWith(editor, "As shown by ", " in detail.");
	editor.update(() => $deleteAcademicReference(other), { discrete: true });
	assert.equal(text(editor), "As shown by in detail.");
});

test("an untouched node exports its authored mdast; an edited one exports the new fields in authored order", () => {
	const [, second] = citations(createSourceDocument(cited).body);
	const editor = lexicalEditor();
	let exported;
	let edited;
	editor.update(() => {
		const original = structuredClone(second);
		delete original.position;
		const node = $createAcademicReferenceNode(academicReferenceFields(second), original, "source-9");
		$getRoot().append($createParagraphNode().append(node));
		exported = node.exportMdast();
		node.setFields({ ...node.getFields(), abstract: "" });
		edited = node.exportMdast();
	}, { discrete: true });
	assert.equal(exported.children[0].value, "Flaxman & Sherman,\n2000");
	assert.deepEqual(exported.attributes.map((attribute) => attribute.name), ["title", "href", "year", "authors", "abstract"]);
	assert.deepEqual(edited.attributes.map((attribute) => attribute.name), ["title", "href", "year", "authors"]);
});

test("a citation added at the caret goes in parentheses; selected text becomes the citation", () => {
	const editor = lexicalEditor();
	const insertAt = (before, after, selected = "") => {
		editor.update(() => {
			const textNode = $createTextNode(before + selected + after);
			$getRoot().clear().append($createParagraphNode().append(textNode));
			const selection = $createRangeSelection();
			selection.anchor.set(textNode.getKey(), before.length, "text");
			selection.focus.set(textNode.getKey(), before.length + selected.length, "text");
			$setSelection(selection);
			selection.insertNodes($citationAtCaret(selection, $createAcademicReferenceNode(fields)));
		}, { discrete: true });
		return text(editor);
	};
	assert.equal(insertAt("over a fortnight", "."), "over a fortnight (Esterman and Rothlein, 2019).");
	assert.equal(insertAt("over a fortnight ", "."), "over a fortnight (Esterman and Rothlein, 2019).");
	assert.equal(insertAt("the task (", ")."), "the task (Esterman and Rothlein, 2019).");
	assert.equal(insertAt("shown by ", " here.", "these authors"), "shown by Esterman and Rothlein, 2019 here.");
});

test("the import specifier is the exact relative path from the document to the component", () => {
	assert.equal(contentPathOf("/garden/src/content/essays/foo/bar.mdx"), "essays/foo/bar.mdx");
	assert.equal(contentPathOf("C:\\garden\\src\\content\\notes\\a.mdx"), "notes/a.mdx");
	assert.equal(contentPathOf("/garden/elsewhere/a.mdx"), null);
	assert.equal(academicImportSpecifier("notes/a.mdx"), "../../components/mdx/AcademicReference.astro");
	assert.equal(academicImportSpecifier("essays/foo/bar.mdx"), "../../../components/mdx/AcademicReference.astro");
	assert.equal(academicImportSpecifier("essays/a/b/c.mdx"), "../../../../components/mdx/AcademicReference.astro");
	for (const bad of [null, "", "a.mdx", "notes/../x.mdx", "notes//x.mdx"]) assert.equal(academicImportSpecifier(bad), null, bad);
});

const newCitation = () => academicReferenceMdast({ label: "Lee, 2025", title: "T", href: "https://a.example",
	year: "2025", authors: "H Lee" });
const leeSource = '<AcademicReference title="T" href="https://a.example" year="2025" authors="H Lee">Lee, 2025</AcademicReference>';

test("a nested document's first citation imports from its own depth, even beside imports from elsewhere", () => {
	const source = `${frontmatter}\nimport Local from "./Local.astro";\n\nPlain prose.\n`;
	const document = createSourceDocument(source);
	const body = structuredClone(document.body);
	body.children.at(-1).children.push({ type: "text", value: " " }, newCitation());
	const specifier = academicImportSpecifier("essays/versioned/v2.mdx");
	const result = serializeSourceDocument(document, { body, academicImportSpecifier: specifier });
	assert.equal(result, `${frontmatter}\nimport Local from "./Local.astro";\nimport AcademicReference from "../../../components/mdx/AcademicReference.astro";\n\nPlain prose. ${leeSource}\n`);
});

test("prose right after the frontmatter is kept apart from an added import by a blank line", () => {
	for (const gap of ["", "\n", "\n\n\n"]) {
		const source = `${frontmatter}${gap}Plain prose.\n`;
		const document = createSourceDocument(source);
		const body = structuredClone(document.body);
		body.children[0].children.push({ type: "text", value: " " }, newCitation());
		const result = serializeSourceDocument(document, { body, academicImportSpecifier: academicImportSpecifier("notes/a.mdx") });
		assert.equal(result, `${frontmatter}\n${IMPORT}\n\nPlain prose. ${leeSource}\n`, JSON.stringify(gap));
		const reparsed = createSourceDocument(result);
		assert.deepEqual(reparsed.body.children.map((node) => node.type), ["mdxjsEsm", "paragraph"]);
	}
});

test("the validator allows only the canonical import, and only for a document that now cites", async () => {
	const original = `${frontmatter}\nPlain prose.\n`;
	const cites = `${frontmatter}\n${IMPORT}\n\nPlain prose. ${leeSource}\n`;
	await assertPermittedSourceChange({ originalSource: original, candidateSource: cites, record: NOTE_RECORD });
	const nested = { collection: "notes", path: "/garden/src/content/notes/versioned/v2.mdx" };
	await assert.rejects(assertPermittedSourceChange({ originalSource: original, candidateSource: cites, record: nested }),
		/Protected MDX source changed/, "the wrong depth for this file");
	await assertPermittedSourceChange({ originalSource: original, record: nested,
		candidateSource: cites.replace("../../components", "../../../components") });
	const elsewhere = cites.replace("../../components/mdx/AcademicReference.astro", "../../evil/AcademicReference.astro");
	await assert.rejects(assertPermittedSourceChange({ originalSource: original, candidateSource: elsewhere, record: NOTE_RECORD }),
		/Protected MDX source changed/, "another file named AcademicReference.astro");
	const importOnly = `${frontmatter}\n${IMPORT}\n\nPlain prose.\n`;
	await assert.rejects(assertPermittedSourceChange({ originalSource: original, candidateSource: importOnly, record: NOTE_RECORD }),
		/Protected MDX source changed/, "an import without a citation");
	await assert.rejects(assertPermittedSourceChange({ originalSource: original, candidateSource: cites,
		record: { collection: "notes" } }), /Protected MDX source changed/, "no known file path, no import change");
});

test("undoing the first citation after it autosaved drops the unused import, and saves", async () => {
	// The editor loaded the file without citations; autosave then wrote the citation and its import.
	const loaded = `${frontmatter}\nPlain prose.\n`;
	const saved = `${frontmatter}\n${IMPORT}\n\nPlain prose. ${leeSource}\n`;
	await assertPermittedSourceChange({ originalSource: loaded, candidateSource: saved, record: NOTE_RECORD });
	const document = createSourceDocument(loaded);
	const undone = serializeSourceDocument(document, { body: structuredClone(document.body),
		academicImportSpecifier: academicImportSpecifier("notes/example.mdx") });
	assert.equal(undone, loaded);
	await assertPermittedSourceChange({ originalSource: saved, candidateSource: undone, record: NOTE_RECORD });
	// Removing the import while a citation remains would break the page.
	await assert.rejects(assertPermittedSourceChange({ originalSource: saved,
		candidateSource: saved.replace(`${IMPORT}\n\n`, ""), record: NOTE_RECORD }), /Protected MDX source changed/);
	// An authored import that is not this file's canonical path is never dropped.
	const authored = saved.replace("../../components", "../../../src/components");
	await assert.rejects(assertPermittedSourceChange({ originalSource: authored,
		candidateSource: loaded, record: NOTE_RECORD }), /Protected MDX source changed/);
});

test("deleting a citation inside padded parentheses leaves none behind", () => {
	const editor = lexicalEditor();
	const key = paragraphWith(editor, "Attention ebbs ( ", " ).");
	editor.update(() => $deleteAcademicReference(key), { discrete: true });
	assert.equal(text(editor), "Attention ebbs.");
	const second = paragraphWith(editor, "Attention ebbs (  ", ") and flows.");
	editor.update(() => $deleteAcademicReference(second), { discrete: true });
	assert.equal(text(editor), "Attention ebbs and flows.");
});

test("the editor chip wraps long labels like AcademicReference.astro", async () => {
	const { readFile } = await import("node:fs/promises");
	const css = await readFile(new URL("../../src/editor/client/academic-reference.css", import.meta.url), "utf8");
	const site = await readFile(new URL("../../src/components/mdx/AcademicReference.astro", import.meta.url), "utf8");
	const rule = (source, selector) => source.slice(source.indexOf(selector)).split("}")[0];
	assert.match(rule(site, ".styled-link {"), /word-break: break-all/);
	assert.match(rule(site, ".styled-link span {"), /word-break: break-all/);
	assert.match(rule(css, ".editor-academic-ref {"), /word-break: break-all/);
	assert.match(rule(css, ".editor-academic-ref span {"), /word-break: break-all/);
});

test("an existing import is found from the parsed declarations, comments and all", () => {
	for (const declaration of [
		`${IMPORT} // the citation card`,
		`import AcademicReference /* card */ from "../../components/mdx/AcademicReference.astro"`,
		`import {\n\tdefault as AcademicReference,\n} from "../../components/mdx/AcademicReference.astro";`,
	]) {
		const source = `${frontmatter}\nimport Spacer from "../../components/mdx/Spacer.astro";\n${declaration}\n\nPlain prose.\n`;
		const document = createSourceDocument(source);
		const body = structuredClone(document.body);
		body.children.at(-1).children.push({ type: "text", value: " " }, newCitation());
		const result = serializeSourceDocument(document, { body, academicImportSpecifier: academicImportSpecifier("notes/a.mdx") });
		assert.equal(result, source.replace("Plain prose.", `Plain prose. ${leeSource}`), declaration);
		createSourceDocument(result);
	}
	assert.equal(hasAcademicImport(createSourceDocument(`${frontmatter}\n${IMPORT} // note\n\nText.\n`),
		"../../components/mdx/AcademicReference.astro"), true);
	assert.equal(hasAcademicImport(createSourceDocument(`${frontmatter}\nimport Other from "../../components/mdx/AcademicReference.astro";\n\nText.\n`),
		"../../components/mdx/AcademicReference.astro"), false, "only the AcademicReference binding counts");
});

test("a destructured or declared AcademicReference binding is never declared a second time", () => {
	const addCitation = (source) => {
		const document = createSourceDocument(source);
		const body = structuredClone(document.body);
		body.children.at(-1).children.push({ type: "text", value: " " }, newCitation());
		return serializeSourceDocument(document, { body, academicImportSpecifier: academicImportSpecifier("notes/a.mdx") });
	};
	const registry = 'import registry from "../../components/mdx/registry.js";';
	for (const declaration of [
		"export const { AcademicReference } = registry;",
		"export const { AcademicReference } = registry;",
		"export const { Card: AcademicReference } = registry;",
		"export const { AcademicReference = registry.Fallback } = registry;",
		"export const { nested: { deeper: [AcademicReference] } } = registry;",
		"export const [AcademicReference] = registry.list;",
		"export const [, AcademicReference = registry.Fallback] = registry.list;",
		"export const { Spacer, ...AcademicReference } = registry;",
		"export const [first, ...AcademicReference] = registry.list;",
		"export let Other = 1, { AcademicReference } = registry;",
		"export function AcademicReference() { return null; }",
		"export class AcademicReference {}",
	]) {
		const source = `${frontmatter}\n${registry}\n${declaration}\n\nPlain prose.\n`;
		assert.equal(hasAcademicImport(createSourceDocument(source)), true, declaration);
		const result = addCitation(source);
		assert.equal(result, source.replace("Plain prose.", `Plain prose. ${leeSource}`), declaration);
		createSourceDocument(result);
	}
	// A key or default value named AcademicReference binds nothing by that name, so the import is still added.
	for (const declaration of [
		"export const { AcademicReference: Card } = registry;",
		"export const { Card = AcademicReference } = registry;",
	]) {
		const source = `${frontmatter}\n${registry}\n${declaration}\n\nPlain prose.\n`;
		assert.equal(hasAcademicImport(createSourceDocument(source)), false, declaration);
		const result = addCitation(source);
		assert.equal(result, source.replace(`${declaration}\n`, `${declaration}\n${IMPORT}\n`)
			.replace("Plain prose.", `Plain prose. ${leeSource}`), declaration);
		createSourceDocument(result);
	}
});

test("an unused authored import can't be dropped from a document that never cited", async () => {
	const unused = `${frontmatter}\n${IMPORT}\n\nPlain prose.\n`;
	await assert.rejects(assertPermittedSourceChange({ originalSource: unused,
		candidateSource: `${frontmatter}\nPlain prose.\n`, record: NOTE_RECORD }), /Protected MDX source changed/);
	// Going from one citation to none still may drop it.
	await assertPermittedSourceChange({ originalSource: `${frontmatter}\n${IMPORT}\n\nPlain prose. ${leeSource}\n`,
		candidateSource: `${frontmatter}\nPlain prose.\n`, record: NOTE_RECORD });
});
